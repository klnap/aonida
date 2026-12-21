import { bindIndexes } from './portable-indexes.js'
import { moveHistory, rebind } from './shared-storage.js'
import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from 'pg'
import { Migration, Migrator } from '@mikro-orm/migrations'
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql'
import { createOrm, databaseOf, ormContextName, sql } from './orm/index.js'
import type { Database } from './types.js'
import type { MigrationStatus } from 'aonida/database'

const historyTable = 'mikro_orm_migrations'
const migrationLock = 94071331
const defaultLockWaitMs = 60_000

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MigrationClass = new (...args: any[]) => Migration
interface OwnerMigration { readonly name: string; readonly migration: MigrationClass }

export class OwnerMigrationError extends Error {}

export function legacyOwnerSchema(owner: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner)) throw new OwnerMigrationError('Migration owner must be a stable, non-empty identifier of at most 128 characters.')
  return `aonida_owner_${createHash('sha256').update(owner).digest('hex').slice(0, 48)}`
}

export function migrationOwnerSchema(owner: string): string {
  legacyOwnerSchema(owner)
  return 'public'
}

export function ownerHistory(owner: string) {
  legacyOwnerSchema(owner)
  const readable = owner.replace(/^module:/, '').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 17)
  return historyTable + '_' + readable + '_' + createHash('sha256').update(owner).digest('hex').slice(0, 16)
}

export const claimsTable = `CREATE TABLE IF NOT EXISTS public.aonida_storage_owners (
  kind text NOT NULL, identity text NOT NULL, owner text NOT NULL, PRIMARY KEY(kind,identity))`

// Names survive dump/restore. Use OIDs only inside one locked migration.
export const inventorySql = `SELECT 'relation' AS kind, c.relname::text AS identity, c.oid
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','S','f')
  UNION ALL SELECT 'routine', p.proname || '(' || oidvectortypes(p.proargtypes) || ')', p.oid
    FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p','w')
  UNION ALL SELECT 'type', t.typname, t.oid FROM pg_type t
    WHERE t.typnamespace='public'::regnamespace AND t.typrelid=0 AND t.typtype IN ('e','d')`

// A retained application table cannot become a different public model just
// because both declarations use the application's migration ledger.
export async function recordModelIdentities(db: Database, migration: MigrationClass, owner: string) {
  const identities = (migration as { storageIdentities?: Record<string, string> }).storageIdentities
  for (const [table, model] of Object.entries(identities ?? {})) {
    const [claim] = await db.execute(sql`SELECT r.owner, m.owner AS model FROM public.aonida_storage_owners r
      LEFT JOIN public.aonida_storage_owners m ON m.kind='model' AND m.identity=r.identity
      WHERE r.kind='relation' AND r.identity=${table}`)
    if (claim?.owner !== owner || claim.model && claim.model !== model)
      throw new OwnerMigrationError('Review model identity for ' + table)
    if (!claim.model) await db.execute(sql`INSERT INTO public.aonida_storage_owners VALUES ('model',${table},${model})`)
  }
}

function owned(owner: string) {
  return `managed AS (SELECT i.* FROM (${inventorySql}) i JOIN public.aonida_storage_owners o USING(kind,identity)
    WHERE o.owner='${owner}')`
}

export async function loadOwnerMigrations(folder: string): Promise<OwnerMigration[]> {
  const folderInfo = await stat(folder).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new OwnerMigrationError(`Owner migration directory "${folder}" does not exist.`)
    throw error
  })
  if (!folderInfo.isDirectory()) throw new OwnerMigrationError(`Owner migration path "${folder}" is not a directory.`)
  try {
    await import('node:fs/promises').then(({ access }) => access(join(folder, 'meta/_journal.json')))
    throw new OwnerMigrationError('Owner migrations cannot reuse an application-wide legacy journal. Create a separate owner migration directory.')
  } catch (error) {
    if (error instanceof OwnerMigrationError) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const files = await readdir(join(folder, 'orm')).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  })
  const result: OwnerMigration[] = []
  for (const file of files.filter(name => /\.(ts|js)$/.test(name) && !name.endsWith('.d.ts')).sort()) {
    const name = basename(file, extname(file))
    if (result.some(entry => entry.name === name)) throw new OwnerMigrationError(`Duplicate owner migration "${name}".`)
    const loaded = await import(pathToFileURL(resolve(folder, 'orm', file)).href) as Record<string, unknown>
    const migration = Object.values(loaded).find((value): value is MigrationClass =>
      typeof value === 'function' && value.prototype instanceof Migration)
    if (!migration) throw new OwnerMigrationError(`Owner migration ${file} does not export a MikroORM Migration class.`)
    result.push({ name, migration })
  }
  return result
}

export function ownerBoundarySql(schema: string, selection?: string): string {
  const owner = schema.replaceAll("'", "''")
  const external = `left(n.nspname,3) <> 'pg_' AND n.nspname <> 'information_schema'`
  const filter = selection ? 'EXISTS' : 'NOT EXISTS'
  const source = selection ?? owned(owner)
  return `
    WITH ${source}, objects(kind, identity, definition) AS (
      -- Start the UNION with text. PostgreSQL's name type truncates qualified identities to 63 bytes.
      SELECT 'schema', n.nspname::text, n.nspowner::regrole::text || ':' || coalesce(n.nspacl::text,'') FROM pg_namespace n WHERE ${external}
      UNION ALL SELECT 'relation', n.nspname || '.' || c.relname,
        ${selection ? "''" : 'c.oid::text'} || ':' || c.relrowsecurity::text || ':' || c.relkind::text || ':' || c.relowner::regrole::text || ':' || coalesce(c.relacl::text,'')
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid) AND c.relkind IN ('r','p','v','m','f','S')
      UNION ALL SELECT 'column', n.nspname || '.' || c.relname || '.' || a.attname,
        a.attnum::text || ':' || a.attidentity::text || ':' || a.attgenerated::text || ':' || a.attcollation::regcollation::text || ':' || format_type(a.atttypid,a.atttypmod) || ':' || a.attnotnull::text || ':' || coalesce(pg_get_expr(d.adbin,d.adrelid),'') || ':' || coalesce(a.attacl::text,'')
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid) AND a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m','f')
      UNION ALL SELECT 'constraint', n.nspname || '.' || c.relname || '.' || co.conname, pg_get_constraintdef(co.oid)
        FROM pg_constraint co JOIN pg_class c ON c.oid=co.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid)
      UNION ALL SELECT 'domain_constraint', n.nspname || '.' || t.typname || '.' || co.conname, pg_get_constraintdef(co.oid)
        FROM pg_constraint co JOIN pg_type t ON t.oid=co.contypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='type' AND oid=t.oid)
      UNION ALL SELECT 'index', n.nspname || '.' || c.relname || '.' || i.relname, pg_get_indexdef(i.oid)
        FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid)
      UNION ALL SELECT 'sequence', n.nspname || '.' || c.relname, (to_jsonb(seq)-'seqrelid')::text
        FROM pg_sequence seq JOIN pg_class c ON c.oid=seq.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid)
      UNION ALL SELECT 'view', n.nspname || '.' || c.relname, pg_get_viewdef(c.oid,true)
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid) AND c.relkind IN ('v','m')
      UNION ALL SELECT 'trigger', n.nspname || '.' || c.relname || '.' || t.tgname, t.tgenabled::text || pg_get_triggerdef(t.oid,true)
        FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid) AND NOT t.tgisinternal
      UNION ALL SELECT 'routine', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid) || ':' || coalesce(p.proacl::text,'')
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='routine' AND oid=p.oid) AND p.prokind IN ('f','p','w')
      UNION ALL SELECT 'type', n.nspname || '.' || t.typname,
        t.typtype::text || ':' || coalesce(labels.enum_labels,'') || ':' || coalesce(t.typacl::text,'')
        FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
        LEFT JOIN LATERAL (SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder)::text AS enum_labels FROM pg_enum e WHERE e.enumtypid=t.oid) labels ON true
        WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='type' AND oid=t.oid) AND t.typrelid=0 AND t.typtype IN ('e','d')
      UNION ALL SELECT 'policy', n.nspname || '.' || c.relname || '.' || p.polname,
        p.polcmd::text || ':' || p.polpermissive::text || ':' || coalesce(pg_get_expr(p.polqual,p.polrelid),'') || ':' || coalesce(pg_get_expr(p.polwithcheck,p.polrelid),'')
        FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND ${filter} (SELECT FROM managed WHERE kind='relation' AND oid=c.oid)
      UNION ALL SELECT 'event_trigger', e.evtname, e.evtevent || ':' || e.evtenabled::text || ':' || e.evtowner::regrole::text || ':' || coalesce(e.evttags::text,'')
        FROM pg_event_trigger e
      UNION ALL SELECT 'extension', e.extname, e.extversion || ':' || n.nspname || ':' || e.extowner::regrole::text
        FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
      UNION ALL SELECT 'role', r.rolname, r.rolsuper::text || ':' || r.rolinherit::text || ':' || r.rolcreaterole::text || ':' || r.rolcreatedb::text || ':' || r.rolcanlogin::text || ':' || r.rolreplication::text || ':' || r.rolbypassrls::text || ':' || r.rolconnlimit::text || ':' || coalesce(r.rolvaliduntil::text,'')
        FROM pg_roles r
      UNION ALL SELECT 'role_membership', parent.rolname || ':' || member.rolname, grantor.rolname || ':' || m.admin_option::text
        FROM pg_auth_members m JOIN pg_roles parent ON parent.oid=m.roleid JOIN pg_roles member ON member.oid=m.member JOIN pg_roles grantor ON grantor.oid=m.grantor
      UNION ALL SELECT 'default_privilege', coalesce(n.nspname || '.','') || r.rolname || ':' || d.defaclobjtype::text, coalesce(d.defaclacl::text,'')
        FROM pg_default_acl d JOIN pg_roles r ON r.oid=d.defaclrole LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
    )
    SELECT coalesce(jsonb_agg(jsonb_build_array(kind,identity,definition) ORDER BY kind COLLATE "C", identity COLLATE "C", definition COLLATE "C"),'[]'::jsonb)::text AS snapshot FROM objects
    ${selection ? "WHERE kind NOT IN ('schema','role','role_membership','default_privilege','extension','event_trigger')" : ''}
  `
}

/** Catalog dependencies in either direction are prohibited across an owner boundary. */
export function ownerDependencySql(schema: string, selection?: string): string {
  const owner = schema.replaceAll("'", "''")
  const source = selection ?? owned(owner)
  return `
    WITH ${source}, objects(classid,objid) AS (
      SELECT 'pg_class'::regclass,oid FROM managed WHERE kind='relation'
      UNION ALL SELECT 'pg_proc'::regclass,oid FROM managed WHERE kind='routine'
      UNION ALL SELECT 'pg_type'::regclass,oid FROM managed WHERE kind='type'
      UNION ALL SELECT 'pg_class'::regclass,indexrelid FROM pg_index JOIN managed ON indrelid=managed.oid AND kind='relation'
      UNION ALL SELECT 'pg_type'::regclass,t.oid FROM pg_type t JOIN managed m ON t.typrelid=m.oid AND m.kind='relation'
      UNION ALL SELECT 'pg_rewrite'::regclass,r.oid FROM pg_rewrite r JOIN managed m ON r.ev_class=m.oid AND kind='relation'
      UNION ALL SELECT 'pg_trigger'::regclass,t.oid FROM pg_trigger t JOIN managed m ON t.tgrelid=m.oid AND kind='relation'
      UNION ALL SELECT 'pg_constraint'::regclass,c.oid FROM pg_constraint c JOIN managed m ON c.conrelid=m.oid AND kind='relation'
      UNION ALL SELECT 'pg_attrdef'::regclass,d.oid FROM pg_attrdef d JOIN managed m ON d.adrelid=m.oid AND kind='relation'
      UNION ALL SELECT 'pg_policy'::regclass,p.oid FROM pg_policy p JOIN managed m ON p.polrelid=m.oid AND kind='relation'
    )
    SELECT pg_describe_object(d.classid,d.objid,d.objsubid) AS object,
      pg_describe_object(d.refclassid,d.refobjid,d.refobjsubid) AS dependency
    FROM pg_depend d LEFT JOIN objects a ON (a.classid,a.objid)=(d.classid,d.objid)
      LEFT JOIN objects b ON (b.classid,b.objid)=(d.refclassid,d.refobjid)
    WHERE (a.objid IS NULL) <> (b.objid IS NULL) AND d.deptype='n'
      AND d.refclassid IN ('pg_class'::regclass,'pg_proc'::regclass,'pg_type'::regclass)
      AND d.classid IN ('pg_class'::regclass,'pg_proc'::regclass,'pg_type'::regclass,'pg_rewrite'::regclass,
        'pg_trigger'::regclass,'pg_constraint'::regclass,'pg_attrdef'::regclass,'pg_policy'::regclass)
      AND NOT EXISTS (SELECT FROM pg_depend ext WHERE ext.classid=d.refclassid AND ext.objid=d.refobjid AND ext.deptype='e')
      AND NOT EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
        WHERE d.classid='pg_trigger'::regclass AND t.oid=d.objid AND
          (t.tgname,p.proname) IN (('tbd_search_sync','aonida_search_on_change'),('aonida_cache_version','aonida_cache_advance')))
    LIMIT 1
  `
}

type Adoption = (db: Database) => Promise<void>
function guardedMigration(entry: OwnerMigration, schema: string, adopt?: Adoption, indexKeyId?: string): MigrationClass {
  return class OwnerGuardedMigration extends Migration {
    override async up(): Promise<void> { await this.runGuarded(entry.migration, 'up', schema) }
    override async down(): Promise<void> { await this.runGuarded(entry.migration, 'down', schema) }

    private async runGuarded(MigrationType: MigrationClass, direction: 'up' | 'down', ownerSchema: string): Promise<void> {
      const path = 'SET LOCAL search_path TO public, pg_temp'
      await this.execute(path)
      if (adopt) await adopt(databaseOf(this.getEntityManager() as EntityManager))
      const snapshot = async () => (await this.execute(ownerBoundarySql(ownerSchema)))[0]?.snapshot
      const before = await snapshot()
      const inventory = await this.execute(inventorySql)
      const rows = async () => JSON.stringify(await this.execute('SELECT * FROM public.aonida_storage_owners ORDER BY kind, identity'))
      const claims = await rows()
      const histories = async () => {
        const result = []
        for (const row of inventory) {
          if (row.kind !== 'relation' || !/^mikro_orm_migrations(?:_[a-z0-9_]+)?$/.test(row.identity) ||
              row.identity.endsWith('_seq')) continue
          result.push(await this.execute('SELECT id,name,executed_at FROM public."' + row.identity + '" ORDER BY id'))
        }
        return JSON.stringify(result)
      }
      const history = await histories()
      const source = new MigrationType(this.driver, this.config)
      if (this.ctx) source.setTransactionContext(this.ctx)
      if (!source.isTransactional()) throw new OwnerMigrationError('Owner migrations must be transactional.')
      if (adopt) {
        const migration = source as Migration & { adopt?: () => Promise<void> }
        if (!migration.adopt) throw new OwnerMigrationError('A reviewed adopt() implementation is required.')
        await migration.adopt()
      } else await source[direction]()
      const bindings = (MigrationType as { exactIdentifiers?: Parameters<typeof bindIndexes>[1] }).exactIdentifiers
      const queries = source.getQueries().map(query => bindings && !adopt && typeof query === 'string'
        ? bindIndexes(query, bindings, indexKeyId) : query)
      if (queries.some(query => typeof query === 'string' && /\bDROP\b[^;]*\bCASCADE\b/i.test(query))) {
        throw new OwnerMigrationError('DROP ... CASCADE is prohibited in owner migrations.')
      }
      for (const query of queries) {
        const legacy = legacyOwnerSchema(ownerSchema)
        await this.execute(typeof query === 'string' ? query.replaceAll('"' + legacy + '".', '"public".')
          .replaceAll('aonida_media.media_reference', 'public.media_reference') : query)
      }
      await this.execute(path)
      const violation = (reason: string) => new OwnerMigrationError('OWNER_SCHEMA_BOUNDARY_VIOLATION: ' + reason)
      if (claims !== await rows()) throw violation('ownership records changed')
      if (history !== await histories()) throw violation('migration history changed')
      const previous = new Set(inventory.map(row => JSON.stringify([row.kind, row.identity])))
      const current = await this.execute(inventorySql)
      for (const { kind, identity } of current) {
        if (previous.has(JSON.stringify([kind, identity]))) continue
        if (/^(aonida_|mikro_orm_migrations|pg_)/i.test(identity) ||
            /^cms_/i.test(identity) && !(ownerSchema === 'module:redirects' && /^cms_redirect_/.test(identity))) throw violation('reserved name ' + identity)
        await this.execute('INSERT INTO public.aonida_storage_owners(kind,identity,owner) VALUES (?,?,?)',
          [kind, identity, ownerSchema])
      }
      if (before !== await snapshot()) throw violation('migration changed database structure outside owner ' + ownerSchema)
      await this.execute(`DELETE FROM public.aonida_storage_owners o WHERE owner=? AND kind IN ('relation','type','routine') AND NOT EXISTS
        (SELECT FROM (${inventorySql}) i WHERE (o.kind,o.identity)=(i.kind,i.identity))`, [ownerSchema])
      if (direction === 'up')
        await recordModelIdentities(databaseOf(this.getEntityManager() as EntityManager), MigrationType, ownerSchema)
      if ((await this.execute(ownerDependencySql(ownerSchema))).length)
        throw violation('cross-owner PostgreSQL dependency detected for ' + ownerSchema)
    }
  }
}

export interface OwnerMigrationOptions {
  readonly url: string
  /** Stable module or model identifier. It selects an independent public history. */
  readonly owner: string
  /** Owner's independent `orm/*.ts` migration directory. */
  readonly folder: string
  readonly lockWaitMs?: number
}

export interface OwnerMigrationResult { readonly owner: string; readonly schema: string; readonly applied: readonly string[] }

async function acquireLock(client: Client, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs
  for (;;) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [migrationLock])
    if (rows[0]?.locked === true) return
    if (Date.now() >= deadline) throw new OwnerMigrationError(`Another migration holds the application migration lock. Waited ${waitMs / 1000} s; nothing was changed.`)
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

// Recheck under the migration lock, including direct API calls without registeredStatus.
async function checkedHistory(client: Client, owner: string, entries: readonly OwnerMigration[]) {
  const table = `public."${ownerHistory(owner)}"`
  const exists = (await client.query('SELECT to_regclass($1) AS history', [table])).rows[0].history
  const executed: string[] = exists
    ? (await client.query(`SELECT name FROM ${table} ORDER BY id`)).rows.map(row => row.name)
    : []
  const status = compareHistory(entries.map(entry => entry.name), executed)
  if (status.state === 'incompatible') throw new OwnerMigrationError(status.detail)
  return executed
}

async function ownerOrm(options: OwnerMigrationOptions, schema: string, entries: readonly OwnerMigration[], adopt?: Adoption, indexKeyId?: string): Promise<MikroORM> {
  return MikroORM.init({
    contextName: ormContextName(),
    driverOptions: { options: '-c search_path=public,pg_temp' },
    clientUrl: options.url, entities: [], discovery: { warnWhenNoEntities: false }, pool: { min: 0, max: 2 },
    extensions: [Migrator], migrations: {
      schema, tableName: ownerHistory(options.owner),
      migrationsList: entries.map((entry, index) => ({ name: entry.name, class: guardedMigration(entry, options.owner, index === 0 ? adopt : undefined, indexKeyId) })),
      transactional: true, allOrNothing: true, snapshot: false, silent: true,
      // MikroORM 7 eagerly creates its migration table in the default schema
      // during extension initialization unless schema fan-out is enabled. The
      // owner history must only be created after the run schema is selected.
      includeWildcardSchema: true,
    },
  })
}

/** Apply one owner's migration history. DDL and ownership changes share the history transaction. */
export function migrateOwner(options: OwnerMigrationOptions): Promise<OwnerMigrationResult> {
  return runOwner(options)
}

export async function runOwner(options: OwnerMigrationOptions, adopt?: Adoption, indexKeyId?: string): Promise<OwnerMigrationResult> {
  const schema = migrationOwnerSchema(options.owner)
  const entries = await loadOwnerMigrations(options.folder)
  const lock = new Client({ connectionString: options.url, connectionTimeoutMillis: 10_000 })
  await lock.connect()
  let locked = false
  let orm: MikroORM | undefined
  try {
    await acquireLock(lock, options.lockWaitMs ?? defaultLockWaitMs)
    locked = true
    const executed = await checkedHistory(lock, options.owner, entries)
    if (adopt && executed.length) return { owner: options.owner, schema, applied: [] }
    if (!(await lock.query("SELECT to_regclass('public.aonida_storage_owners') AS installed")).rows[0].installed)
      await lock.query(claimsTable)
    const [existingDependency] = (await lock.query(ownerDependencySql(options.owner))).rows
    if (existingDependency) throw new OwnerMigrationError(`Owner schema ${schema} already has a cross-owner dependency (${existingDependency.object} -> ${existingDependency.dependency}). Resolve it before applying owner migrations.`)
    orm = await ownerOrm(options, schema, entries, adopt, indexKeyId)
    const migrator = orm.migrator as Migrator
    const applied = (await migrator.up(adopt ? { migrations: [entries[0]!.name] } : {})).map(migration => migration.name)
    return { owner: options.owner, schema, applied }
  } finally {
    let failure: unknown
    await orm?.close().catch(error => { failure = error })
    if (locked) await lock.query('SELECT pg_advisory_unlock($1)', [migrationLock]).catch(error => { failure ??= error })
    await lock.end().catch(error => { failure ??= error })
    if (failure) throw failure
  }
}

export function compareHistory(names: string[], executed: string[]): MigrationStatus {
  if (new Set(executed).size !== executed.length) return { state: 'incompatible', applied: executed.length, pending: Math.max(0, names.length - executed.length), detail: 'Owner migration history contains duplicate migration names.' }
  const unknown = executed.find(name => !names.includes(name))
  if (unknown) return { state: 'incompatible', applied: executed.length, pending: names.length, detail: `Owner history contains migration "${unknown}" that is absent from the current owner manifest.` }
  if (executed.some((name, index) => names[index] !== name)) return { state: 'incompatible', applied: executed.length, pending: Math.max(0, names.length - executed.length), detail: 'Owner migration history is not a prefix of its immutable manifest.' }
  const pending = names.length - executed.length
  return pending ? { state: 'pending', applied: executed.length, pending } : { state: 'up-to-date', applied: executed.length, pending: 0 }
}

function unavailableHistory(error: unknown): MigrationStatus {
  return { state: 'unavailable', detail: error instanceof Error ? `Owner migration history could not be read: ${error.message}` : 'Owner migration history could not be read.' }
}

/** Read fresh manifests and histories on the caller's pool. Bound the number of UNION branches per query. */
export async function readOwnerStatuses(db: Database, owners: readonly OwnerMigrationOptions[]) {
  const statuses = new Map<string, MigrationStatus>()
  for (let offset = 0; offset < owners.length; offset += 64) {
    const batch = owners.slice(offset, offset + 64)
    const manifests = new Map<string, string[]>()
    for (const entry of batch) {
      try { manifests.set(entry.owner, (await loadOwnerMigrations(entry.folder)).map(item => item.name)) }
      catch (error) { statuses.set(entry.owner, { state: 'unavailable', detail: error instanceof Error ? error.message : 'The owner migration manifest is unavailable.' }) }
    }
    const schemas = [...manifests.keys()].map(owner => ({ owner, schema: ownerHistory(owner) }))
    if (!schemas.length) continue
    try {
      const tables = await db.execute(sql`SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname IN (${sql.join(schemas.map(item => item.schema))})`)
      if (tables.some(row => row.relkind !== 'r')) throw new OwnerMigrationError('Invalid owner history object.')
      const existing = new Set(tables.map(row => row.relname))
      const reads = schemas.filter(item => existing.has(item.schema)).map(({ owner, schema }) =>
        sql`SELECT ${owner}::text AS owner, ARRAY(SELECT name::text FROM ${sql.identifier('public', schema)} ORDER BY id) AS names`)
      const rows = reads.length ? await db.execute(sql.join(reads, sql` UNION ALL `)) : []
      const histories = new Map<string, string[]>(rows.map(row => [row.owner, row.names]))
      for (const [owner, names] of manifests) statuses.set(owner, compareHistory(names, histories.get(owner) ?? []))
    } catch (error) {
      for (const owner of manifests.keys()) statuses.set(owner, unavailableHistory(error))
    }
  }
  return statuses
}

/** Read an owner's manifest and history without creating a schema or migration table. */
export async function ownerMigrationStatus(options: OwnerMigrationOptions): Promise<MigrationStatus> {
  const orm = await createOrm({ url: options.url, maxConnections: 1 }).catch(() => undefined)
  if (!orm) return unavailableHistory(undefined)
  try { return (await readOwnerStatuses(databaseOf(orm.em), [options])).get(options.owner)! }
  finally { await orm.close() }
}

/** Revert exactly the latest applied migration for one owner; irreversible or non-latest changes fail closed. */
export async function rollbackOwnerMigration(options: OwnerMigrationOptions & { readonly migration: string }): Promise<OwnerMigrationResult> {
  const schema = migrationOwnerSchema(options.owner)
  const entries = await loadOwnerMigrations(options.folder)
  const entry = entries.find(candidate => candidate.name === options.migration)
  if (!entry) throw new OwnerMigrationError(`Migration "${options.migration}" is not in owner "${options.owner}"'s manifest.`)
  if (entry.migration.prototype.down === Migration.prototype.down) throw new OwnerMigrationError(`Migration "${options.migration}" has no explicit down() implementation and is irreversible.`)
  const lock = new Client({ connectionString: options.url, connectionTimeoutMillis: 10_000 })
  await lock.connect()
  let locked = false
  let orm: MikroORM | undefined
  try {
    await acquireLock(lock, options.lockWaitMs ?? defaultLockWaitMs)
    locked = true
    const latest = (await checkedHistory(lock, options.owner, entries)).at(-1)
    if (!latest) throw new OwnerMigrationError(`Owner "${options.owner}" has no applied migration to roll back.`)
    if (latest !== options.migration) throw new OwnerMigrationError(`Only the latest owner migration can be rolled back; latest is "${latest}".`)
    if ((await lock.query("SELECT 1 FROM public.aonida_storage_owners WHERE kind='adoption' AND identity=$1", [latest + ':' + options.owner])).rowCount) throw new OwnerMigrationError('Adopted baselines are forward-only.')
    orm = await ownerOrm(options, schema, entries)
    const reverted = (await (orm.migrator as Migrator).down({ migrations: [options.migration] })).map(migration => migration.name)
    if (reverted.length !== 1 || reverted[0] !== options.migration) throw new OwnerMigrationError(`MikroORM did not revert the requested owner migration "${options.migration}".`)
    return { owner: options.owner, schema, applied: reverted }
  } finally {
    let failure: unknown
    await orm?.close().catch(error => { failure = error })
    if (locked) await lock.query('SELECT pg_advisory_unlock($1)', [migrationLock]).catch(error => { failure ??= error })
    await lock.end().catch(error => { failure ??= error })
    if (failure) throw failure
  }
}

// Recognize literal CREATE statements emitted by historical generators. Fail
// closed on computed DDL. Never execute historical migration code for discovery.
export function declaredStorage(sources: string[], schema: string) {
  const declarations = new Set<string>()
  for (const source of sources.flatMap(text => text.split(/\baddSql\s*\(/))) {
    for (const match of source.replaceAll('\\"', '"').matchAll(
      /\bcreate\s+(?:or\s+replace\s+)?(table|(?:materialized\s+)?view|function|sequence|type|domain)\s+(?:"?([\w]+)"?\.)?"?([\w]+)"?(?=\s|\()/gi)) {
      if (match[2] && match[2] !== schema || match[3]!.toLowerCase() === 'if') continue
      const type = match[1]!.toLowerCase()
      const kind = type === 'function' ? 'routine' : ['type', 'domain'].includes(type) ? 'type' : 'relation'
      declarations.add(kind + ':' + match[3])
    }
    for (const match of source.replaceAll('\\"', '"').matchAll(
      /\balter\s+(?:table|view)\s+(?:"?([\w]+)"?\.)?"?([\w]+)"?\s+rename\s+to\s+"?([\w]+)"?/gi)) {
      if ((!match[1] || match[1] === schema) && declarations.delete('relation:' + match[2]))
        declarations.add('relation:' + match[3])
    }
  }
  return declarations
}

// A hash alone is never authority to move storage. Require both the registered
// manifest and its non-empty immutable ledger. Stop on unsupported objects.
export async function transitionRegistered(db: Database, entries: readonly OwnerMigrationOptions[]) {
  if (!entries.length) return
  const namespaces = entries.map(entry => legacyOwnerSchema(entry.owner))
  const existing = await db.execute(sql`SELECT nspname FROM pg_namespace WHERE nspname IN (${sql.join(namespaces)})`)
  if (!existing.length) return
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(94071331)`)
    for (const entry of entries) {
      const schema = legacyOwnerSchema(entry.owner)
      if (!existing.some(row => row.nspname === schema)) continue
      const [old] = await tx.execute(sql`SELECT to_regclass(${schema + '.mikro_orm_migrations'}) AS history,
        to_regclass(${'public.' + ownerHistory(entry.owner)}) AS current`)
      if (!old.history) continue
      const executed = await tx.execute(sql`SELECT name FROM ${sql.identifier(schema, historyTable)} ORDER BY id`)
      const manifest = await loadOwnerMigrations(entry.folder)
      const status = compareHistory(manifest.map(item => item.name), executed.map(row => row.name))
      if (old.current || !executed.length || status.state === 'incompatible')
        throw new OwnerMigrationError('Review conflicting historical migration owner ' + entry.owner)
      const objects = await tx.execute(sql`SELECT c.relname, c.relkind,
        EXISTS(SELECT FROM pg_depend WHERE classid='pg_class'::regclass AND objid=c.oid AND deptype='e') AS extension
        FROM pg_class c WHERE relnamespace=to_regnamespace(${schema}) AND relkind NOT IN ('i','I','S')
        AND relname <> 'mikro_orm_migrations'`)
      const routines = await tx.execute(sql`SELECT oid, proname, pg_get_function_identity_arguments(oid) AS args,
        prosecdef, prokind, EXISTS(SELECT FROM pg_depend WHERE classid='pg_proc'::regclass
          AND objid=p.oid AND deptype='e') AS extension FROM pg_proc p WHERE pronamespace=to_regnamespace(${schema})`)
      const declared = declaredStorage(manifest.slice(0, executed.length).map(item => item.migration.prototype.up.toString()), schema)
      if (objects.some(row => !declared.has('relation:' + row.relname)) ||
          routines.some(row => !declared.has('routine:' + row.proname)))
        throw new OwnerMigrationError('Review undeclared objects or dynamic DDL in ' + schema)
      if (objects.some(row => row.extension || !['r','v','m'].includes(row.relkind)) ||
          routines.some(row => row.extension || row.prosecdef || row.prokind !== 'f'))
        throw new OwnerMigrationError('Review unsupported objects in ' + schema)
      await tx.execute(sql.raw(claimsTable))
      await moveHistory(tx, schema, ownerHistory(entry.owner))
      const previous = await tx.execute(sql.raw(inventorySql))
      for (const { relkind, relname } of objects) {
        const kind = relkind === 'r' ? 'TABLE' : relkind === 'v' ? 'VIEW' : 'MATERIALIZED VIEW'
        await tx.execute(sql`ALTER ${sql.raw(kind)} ${sql.identifier(schema, relname)} SET SCHEMA public`)
      }
      for (const { proname, args } of routines)
        await tx.execute(sql`ALTER FUNCTION ${sql.identifier(schema, proname)}(${sql.raw(args)}) SET SCHEMA public`)
      for (const { oid } of routines) await rebind(tx, oid, schema)
      const remaining = await tx.execute(sql`SELECT relname FROM pg_class WHERE relnamespace=to_regnamespace(${schema})
        UNION ALL SELECT typname FROM pg_type WHERE typnamespace=to_regnamespace(${schema})`)
      if (remaining.length) throw new OwnerMigrationError('Review remaining objects in ' + schema)
      const after = await tx.execute(sql.raw(inventorySql))
      for (const item of after) if (!previous.some(row => row.kind === item.kind && row.oid === item.oid))
        await tx.execute(sql`INSERT INTO public.aonida_storage_owners VALUES (${item.kind}, ${item.identity}, ${entry.owner})`)
      if ((await tx.execute(sql.raw(ownerDependencySql(entry.owner)))).length)
        throw new OwnerMigrationError('Review cross-owner dependencies for ' + entry.owner)
    }
  })
}

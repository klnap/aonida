import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from 'pg'
import { Migration, Migrator } from '@mikro-orm/migrations'
import { MikroORM } from '@mikro-orm/postgresql'
import { createOrm, databaseOf, ormContextName, sql, type Database } from './orm/index.js'
import type { MigrationStatus } from 'aonida/database'

const historyTable = 'mikro_orm_migrations'
const migrationLock = 94071331
const defaultLockWaitMs = 60_000

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MigrationClass = new (...args: any[]) => Migration
interface OwnerMigration { readonly name: string; readonly migration: MigrationClass }

export class OwnerMigrationError extends Error {}

/** Stable schema owner identity. Migration history and unqualified DDL are isolated in this schema. */
export function migrationOwnerSchema(owner: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner)) throw new OwnerMigrationError('Migration owner must be a stable, non-empty identifier of at most 128 characters.')
  return `aonida_owner_${createHash('sha256').update(owner).digest('hex').slice(0, 48)}`
}

async function loadOwnerMigrations(folder: string): Promise<OwnerMigration[]> {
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

function ownerBoundarySql(schema: string): string {
  const owner = schema.replaceAll("'", "''")
  const external = `left(n.nspname,3) <> 'pg_' AND n.nspname <> 'information_schema' AND n.nspname <> '${owner}'`
  return `
    WITH objects(kind, identity, definition) AS (
      -- Start the UNION with text. PostgreSQL's name type truncates qualified identities to 63 bytes.
      SELECT 'schema', n.nspname::text, n.nspowner::regrole::text || ':' || coalesce(n.nspacl::text,'') FROM pg_namespace n WHERE ${external}
      UNION ALL SELECT 'relation', n.nspname || '.' || c.relname,
        c.relkind::text || ':' || c.relowner::regrole::text || ':' || coalesce(c.relacl::text,'')
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND c.relkind IN ('r','p','v','m','f','S')
      UNION ALL SELECT 'column', n.nspname || '.' || c.relname || '.' || a.attname,
        format_type(a.atttypid,a.atttypmod) || ':' || a.attnotnull::text || ':' || coalesce(pg_get_expr(d.adbin,d.adrelid),'') || ':' || coalesce(a.attacl::text,'')
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE ${external} AND a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m','f')
      UNION ALL SELECT 'constraint', n.nspname || '.' || c.relname || '.' || co.conname, pg_get_constraintdef(co.oid)
        FROM pg_constraint co JOIN pg_class c ON c.oid=co.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external}
      UNION ALL SELECT 'domain_constraint', n.nspname || '.' || t.typname || '.' || co.conname, pg_get_constraintdef(co.oid)
        FROM pg_constraint co JOIN pg_type t ON t.oid=co.contypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${external}
      UNION ALL SELECT 'index', n.nspname || '.' || c.relname || '.' || i.relname, pg_get_indexdef(i.oid)
        FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external}
      UNION ALL SELECT 'view', n.nspname || '.' || c.relname, pg_get_viewdef(c.oid,true)
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND c.relkind IN ('v','m')
      UNION ALL SELECT 'trigger', n.nspname || '.' || c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid,true)
        FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external} AND NOT t.tgisinternal
      UNION ALL SELECT 'routine', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid) || ':' || coalesce(p.proacl::text,'')
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${external} AND p.prokind IN ('f','p','w')
      UNION ALL SELECT 'type', n.nspname || '.' || t.typname,
        t.typtype::text || ':' || coalesce(labels.enum_labels,'') || ':' || coalesce(t.typacl::text,'')
        FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
        LEFT JOIN LATERAL (SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder)::text AS enum_labels FROM pg_enum e WHERE e.enumtypid=t.oid) labels ON true
        WHERE ${external} AND t.typrelid=0 AND t.typtype IN ('e','d')
      UNION ALL SELECT 'policy', n.nspname || '.' || c.relname || '.' || p.polname,
        p.polcmd::text || ':' || p.polpermissive::text || ':' || coalesce(pg_get_expr(p.polqual,p.polrelid),'') || ':' || coalesce(pg_get_expr(p.polwithcheck,p.polrelid),'')
        FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${external}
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
  `
}

/** Catalog dependencies in either direction are prohibited across an owner boundary. */
function ownerDependencySql(schema: string): string {
  const owner = schema.replaceAll("'", "''")
  return `
    WITH namespaces(classid,objid,nspid) AS (
      SELECT 'pg_class'::regclass,c.oid,c.relnamespace FROM pg_class c
      UNION ALL SELECT 'pg_proc'::regclass,p.oid,p.pronamespace FROM pg_proc p
      UNION ALL SELECT 'pg_type'::regclass,t.oid,t.typnamespace FROM pg_type t
      UNION ALL SELECT 'pg_rewrite'::regclass,r.oid,c.relnamespace FROM pg_rewrite r JOIN pg_class c ON c.oid=r.ev_class
      UNION ALL SELECT 'pg_trigger'::regclass,t.oid,c.relnamespace FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      UNION ALL SELECT 'pg_constraint'::regclass,c.oid,r.relnamespace FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      UNION ALL SELECT 'pg_attrdef'::regclass,d.oid,c.relnamespace FROM pg_attrdef d JOIN pg_class c ON c.oid=d.adrelid
      UNION ALL SELECT 'pg_policy'::regclass,p.oid,c.relnamespace FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
    ), edges AS (
      SELECT dn.nspname AS dependent, rn.nspname AS referenced, d.deptype,
        pg_describe_object(d.classid,d.objid,d.objsubid) AS object,
        pg_describe_object(d.refclassid,d.refobjid,d.refobjsubid) AS dependency
      FROM pg_depend d
      JOIN namespaces ds ON ds.classid=d.classid AND ds.objid=d.objid
      JOIN pg_namespace dn ON dn.oid=ds.nspid
      JOIN namespaces rs ON rs.classid=d.refclassid AND rs.objid=d.refobjid
      JOIN pg_namespace rn ON rn.oid=rs.nspid
      WHERE d.deptype NOT IN ('i','e')
    )
    SELECT dependent,referenced,object,dependency FROM edges
    WHERE (dependent='${owner}' AND referenced NOT IN ('${owner}','pg_catalog','information_schema'))
       OR (referenced='${owner}' AND dependent NOT IN ('${owner}','pg_catalog','information_schema'))
    LIMIT 1
  `
}

function guardedMigration(entry: OwnerMigration, schema: string): MigrationClass {
  return class OwnerGuardedMigration extends Migration {
    override async up(): Promise<void> { await this.runGuarded(entry.migration, 'up', schema) }
    override async down(): Promise<void> { await this.runGuarded(entry.migration, 'down', schema) }

    private async runGuarded(MigrationType: MigrationClass, direction: 'up' | 'down', ownerSchema: string): Promise<void> {
      await this.execute(`SET LOCAL search_path TO "${ownerSchema}", pg_catalog`)
      const before = String((await this.execute(ownerBoundarySql(ownerSchema)))[0]?.snapshot ?? '[]')
      const source = new MigrationType(this.driver, this.config)
      if (this.ctx) source.setTransactionContext(this.ctx)
      await source[direction]()
      const queries = source.getQueries()
      if (queries.some(query => typeof query === 'string' && /\bDROP\b[^;]*\bCASCADE\b/i.test(query))) {
        throw new OwnerMigrationError('DROP ... CASCADE is prohibited in owner migrations.')
      }
      // MikroORM's migrations.schema scopes its own history table; it does not
      // change PostgreSQL's search_path for consumer migration statements. Keep
      // unqualified DDL inside the owner schema for the full migration transaction.
      this.addSql(`SET LOCAL search_path TO "${ownerSchema}", pg_catalog`)
      for (const query of queries) this.addSql(query)
      const safeSnapshot = before.replaceAll("'", "''")
      this.addSql(`DO $aonida_owner$
      DECLARE actual jsonb := (${ownerBoundarySql(ownerSchema)})::jsonb;
        baseline jsonb := '${safeSnapshot}'::jsonb;
        changed jsonb;
      BEGIN
        IF actual IS DISTINCT FROM baseline THEN
          SELECT jsonb_agg(jsonb_build_object('change', change, 'kind', item->>0, 'object', item->>1)) INTO changed
          FROM (
            SELECT 'added' AS change, current_item.value AS item
            FROM jsonb_array_elements(actual) current_item(value)
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(baseline) previous_item(value) WHERE previous_item.value = current_item.value)
            UNION ALL
            SELECT 'removed' AS change, previous_item.value AS item
            FROM jsonb_array_elements(baseline) previous_item(value)
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(actual) current_item(value) WHERE current_item.value = previous_item.value)
            LIMIT 10
          ) differences;
          RAISE EXCEPTION 'OWNER_SCHEMA_BOUNDARY_VIOLATION: migration changed database structure outside owner ${ownerSchema}'
            USING DETAIL = coalesce(changed, '[]'::jsonb)::text;
        END IF;
        IF EXISTS (${ownerDependencySql(ownerSchema)}) THEN
          RAISE EXCEPTION 'OWNER_SCHEMA_BOUNDARY_VIOLATION: cross-owner PostgreSQL dependency detected for ${ownerSchema}';
        END IF;
      END; $aonida_owner$`)
    }
  }
}

export interface OwnerMigrationOptions {
  readonly url: string
  /** Stable module or model identifier. It maps to a private PostgreSQL schema. */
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
async function checkedHistory(client: Client, schema: string, entries: readonly OwnerMigration[]) {
  const table = `"${schema}"."${historyTable}"`
  const exists = (await client.query('SELECT to_regclass($1) AS history', [table])).rows[0].history
  const executed: string[] = exists
    ? (await client.query(`SELECT name FROM ${table} ORDER BY id`)).rows.map(row => row.name)
    : []
  const status = compareHistory(entries.map(entry => entry.name), executed)
  if (status.state === 'incompatible') throw new OwnerMigrationError(status.detail)
  return executed
}

async function ownerOrm(options: OwnerMigrationOptions, schema: string, entries: readonly OwnerMigration[]): Promise<MikroORM> {
  return MikroORM.init({
    contextName: ormContextName(),
    clientUrl: options.url, entities: [], discovery: { warnWhenNoEntities: false }, pool: { min: 0, max: 2 },
    extensions: [Migrator], migrations: {
      schema, tableName: historyTable,
      migrationsList: entries.map(entry => ({ name: entry.name, class: guardedMigration(entry, schema) })),
      transactional: true, allOrNothing: true, snapshot: false, silent: true,
      // MikroORM 7 eagerly creates its migration table in the default schema
      // during extension initialization unless schema fan-out is enabled. The
      // owner history must only be created after the run schema is selected.
      includeWildcardSchema: true,
    },
  })
}

/** Apply one owner's migration history. DDL runs with the owner's schema as search_path. */
export async function migrateOwner(options: OwnerMigrationOptions): Promise<OwnerMigrationResult> {
  const schema = migrationOwnerSchema(options.owner)
  const entries = await loadOwnerMigrations(options.folder)
  const lock = new Client({ connectionString: options.url, connectionTimeoutMillis: 10_000 })
  await lock.connect()
  let locked = false
  let orm: MikroORM | undefined
  try {
    await acquireLock(lock, options.lockWaitMs ?? defaultLockWaitMs)
    locked = true
    await checkedHistory(lock, schema, entries)
    await lock.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
    const [existingDependency] = (await lock.query(ownerDependencySql(schema))).rows
    if (existingDependency) throw new OwnerMigrationError(`Owner schema ${schema} already has a cross-owner dependency (${existingDependency.object} -> ${existingDependency.dependency}). Resolve it before applying owner migrations.`)
    orm = await ownerOrm(options, schema, entries)
    const migrator = orm.migrator as Migrator
    const applied = (await migrator.up()).map(migration => migration.name)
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
    const schemas = [...manifests.keys()].map(owner => ({ owner, schema: migrationOwnerSchema(owner) }))
    if (!schemas.length) continue
    try {
      const tables = await db.execute(sql`SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relname=${historyTable} AND n.nspname IN (${sql.join(schemas.map(item => item.schema))})`)
      const existing = new Set(tables.map(row => row.nspname))
      const reads = schemas.filter(item => existing.has(item.schema)).map(({ owner, schema }) =>
        sql`SELECT ${owner}::text AS owner, ARRAY(SELECT name::text FROM ${sql.identifier(schema, historyTable)} ORDER BY id) AS names`)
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
    const latest = (await checkedHistory(lock, schema, entries)).at(-1)
    if (!latest) throw new OwnerMigrationError(`Owner "${options.owner}" has no applied migration to roll back.`)
    if (latest !== options.migration) throw new OwnerMigrationError(`Only the latest owner migration can be rolled back; latest is "${latest}".`)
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

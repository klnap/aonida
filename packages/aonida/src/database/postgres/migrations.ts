import { portableIndexes } from './portable-indexes.js'
import { claimsTable, declaredStorage, recordModelIdentities, inventorySql, ownerBoundarySql } from './owner-migrations.js'
import { physicalIdentifier } from './schema.js'
import { consolidate, sharedStorage, nativeStatuses, migrateNative, nativeBaseline, nativeMigrations } from './native-owners.js'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename, extname, join, resolve } from 'node:path'
import { Migration, Migrator } from '@mikro-orm/migrations'
import { MikroORM } from '@mikro-orm/postgresql'
import { Client } from 'pg'
import type { MigrationStatus } from 'aonida/database'
import { planReferencePairs, recordTable } from './reference-pairs.js'
import { buildEntitySchemas } from './entities.js'
import type { PostgresSchema } from './schema.js'
import { sql } from './orm/index.js'
import type { Database } from './types.js'
import { databaseOf, ormContextName } from './orm/index.js'
import { hierarchyRootStatements } from "../../../../modules/taxonomy/postgres/hierarchy-schema.js"
import { orderableRootStatements } from "../../../../modules/ordering/postgres/orderable-schema.js"
import { redirectsSchemaStatements, redirectsScopeUpgradeStatements } from "../../../../modules/redirects/postgres/redirects-schema.js"

/**
 * Migration history. Every application owns a folder of immutable history:
 *   - `meta/_journal.json` plus `<tag>.sql`: the frozen history written before MikroORM (kept byte for byte as evidence).
 *   - `orm/*.ts`: MikroORM migrations created from now on with `migration:create`.
 * Both run through one MikroORM Migrator and one history table, in that order. A database created before the switch is
 * adopted once: its Drizzle ledger is verified against the journal and the SQL files, then recorded, never replayed.
 */
export const historyTable = 'mikro_orm_migrations'
const legacyLedger = 'drizzle.__drizzle_migrations'
const migrationLock = 94071331
const defaultLockWaitMs = 60_000

interface LegacyEntry { readonly name: string; readonly when: number; readonly hash: string; readonly statements: readonly string[] }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MigrationClass = new (...args: any[]) => Migration
interface Manifest { readonly legacy: readonly LegacyEntry[]; readonly future: readonly { readonly name: string; readonly class: MigrationClass }[] }

export class MigrationHistoryError extends Error {}

const frameworkBaseline = 'FrameworkSchema0001'

class FrameworkSchema0001 extends Migration {
  override async up(): Promise<void> {
    this.addSql(await readFile(new URL('./framework-schema.sql', import.meta.url), 'utf8'))
  }
}

async function ifPresent<T>(promise: Promise<T>): Promise<T | undefined> {
  try {
    return await promise
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function loadManifest(folder: string): Promise<Manifest> {
  const text = await ifPresent(readFile(join(folder, 'meta/_journal.json'), 'utf8'))
  const journal = text === undefined ? undefined : JSON.parse(text) as { entries: { idx: number; when: number; tag: string }[] }
  const entries = [...(journal?.entries ?? [])].sort((a, b) => a.idx - b.idx)
  entries.forEach((entry, index) => { if (entry.idx !== index) throw new MigrationHistoryError(`The migration journal is not contiguous at entry ${entry.tag}.`) })
  const legacy = await Promise.all(entries.map(async entry => {
    const text = await readFile(join(folder, `${entry.tag}.sql`), 'utf8')
    return { name: entry.tag, when: entry.when, hash: createHash('sha256').update(text).digest('hex'), statements: text.split('--> statement-breakpoint') }
  }))
  const future: Manifest['future'][number][] = journal ? [] : [{ name: frameworkBaseline, class: FrameworkSchema0001 }]
  const directory = join(folder, 'orm')
  const files = await ifPresent(readdir(directory)) ?? []
  // Bare framework installations use the same reviewed starter history. Never fill
  // gaps in a supplied native history or append it to a frozen SQL journal.
  const baselineDirectory = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
    ? '../../../../create-aonida/starter/migrations/orm/' : './starter/', import.meta.url))
  const available = journal ? [] : await readdir(baselineDirectory)
  const supplied = new Set(files.map(file => basename(file, extname(file))))
  const baselineFiles = available.some(file => supplied.has(basename(file, extname(file)))) ? [] : available
  for (const file of [...baselineFiles, ...files].filter(name => /\.(ts|js)$/.test(name) && !name.endsWith('.d.ts')).sort()) {
    const name = basename(file, extname(file))
    if (nativeMigrations.some(entry => entry.name === name) || name === frameworkBaseline || future.some(entry => entry.name === name)) throw new MigrationHistoryError(`Duplicate migration name "${name}".`)
    const loaded = await import(resolve(baselineFiles.includes(file) ? baselineDirectory : directory, file)) as Record<string, unknown>
    const migration = Object.values(loaded).find((value): value is MigrationClass => typeof value === 'function')
    if (!migration) throw new MigrationHistoryError(`Migration file ${file} exports no migration class.`)
    future.push({ name, class: migration })
  }
  return { legacy, future }
}

/** Runs one frozen SQL file. Statements are split exactly as the previous tool split them. */
function legacyMigration(entry: LegacyEntry) {
  return class extends Migration {
    override async up() { for (const statement of entry.statements) if (statement.trim()) this.addSql(statement) }
  }
}

interface History {
  /** Names recorded as executed, in order. For an unadopted database these are implied by the legacy ledger. */
  readonly executed: readonly string[]
  /** Legacy entries recorded in the old ledger but not yet in the new history table. */
  readonly toAdopt: readonly LegacyEntry[]
}

/** Reads history without changing anything and refuses any history that diverges from the manifest. */
async function inspectHistory(db: Database, manifest: Manifest): Promise<History> {
  const known = new Set([...manifest.legacy.map(entry => entry.name), ...manifest.future.map(entry => entry.name)])
  const tables = (await db.execute(sql`SELECT to_regclass(${historyTable}) AS history, to_regclass(${legacyLedger}) AS ledger`))[0]
  const recorded: string[] = tables.history ? (await db.execute(sql`SELECT name FROM ${sql.identifier(historyTable)} ORDER BY id`)).map(row => String(row.name)) : []
  if (new Set(recorded).size !== recorded.length) throw new MigrationHistoryError('Duplicate application migration history.')
  const unknown = recorded.find(name => !known.has(name))
  if (unknown) throw new MigrationHistoryError(`The database records migration "${unknown}", which is not in the application manifest.`)
  const legacyRecorded = recorded.filter(name => manifest.legacy.some(entry => entry.name === name))
  legacyRecorded.forEach((name, index) => { if (manifest.legacy[index]?.name !== name) throw new MigrationHistoryError(`Recorded migrations are not a prefix of the journal at "${name}".`) })
  let toAdopt: LegacyEntry[] = []
  if (tables.ledger) {
    const ledger = await db.execute(sql`SELECT hash, created_at FROM ${sql.raw(legacyLedger)} ORDER BY id`)
    if (ledger.length > manifest.legacy.length) throw new MigrationHistoryError('The legacy ledger records more migrations than the journal contains.')
    ledger.forEach((row, index) => {
      const entry = manifest.legacy[index]!
      if (Number(row.created_at) !== entry.when || row.hash !== entry.hash) {
        throw new MigrationHistoryError(`Legacy migration ${index} does not match "${entry.name}". The history diverges from the journal or its SQL changed after it was applied.`)
      }
    })
    toAdopt = manifest.legacy.slice(legacyRecorded.length, ledger.length)
  }
  const executed = [...recorded, ...toAdopt.map(entry => entry.name)]
  return { executed, toAdopt }
}

/** Tables created by the frozen SQL that no later entry drops or renames must exist before their migrations are adopted. */
async function verifyAdoptedTables(db: Database, manifest: Manifest, adopt: readonly LegacyEntry[]): Promise<void> {
  const all = manifest.legacy.flatMap(entry => entry.statements).join('\n')
  const unstable = /(?:DROP TABLE|ALTER TABLE)\s+(?:IF EXISTS\s+)?"?([a-z0-9_]+)"?\s+(?:RENAME|DROP)?/gi
  const moved = new Set([...all.matchAll(unstable)].filter(match => /RENAME|DROP TABLE/i.test(match[0])).map(match => match[1]!))
  for (const entry of adopt) {
    for (const statement of entry.statements) {
      const created = /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"?([a-z0-9_]+)"?\.)?"([a-z0-9_]+)"/i.exec(statement)
      if (!created || moved.has(created[2]!)) continue
      const qualified = created[1] ? `"${created[1]}"."${created[2]}"` : `"${created[2]}"`
      const found = (await db.execute(sql`SELECT to_regclass(${qualified}) AS present`))[0]
      if (!found.present) throw new MigrationHistoryError(`Migration "${entry.name}" is recorded as applied, but table ${qualified} is missing. The database diverges from its history.`)
    }
  }
}

export async function readMigrationStatus(db: Database, folder: string | undefined): Promise<MigrationStatus> {
  if (!folder) return { state: 'unavailable', detail: 'No migration manifest was provided to the adapter.' }
  let manifest: Manifest
  try { manifest = await loadManifest(folder) } catch { return { state: 'unavailable', detail: 'The migration manifest could not be read.' } }
  try {
    const { executed, toAdopt } = await inspectHistory(db, manifest)
    const done = new Set(executed)
    const names = [...manifest.legacy.map(entry => entry.name), ...manifest.future.map(entry => entry.name)]
    const pending = names.filter(name => !done.has(name))
    const older = pending.some(name => names.indexOf(name) < Math.max(-1, ...executed.map(item => names.indexOf(item))))
    if (older) return { state: 'incompatible', applied: executed.length, pending: pending.length, detail: 'A migration older than the latest applied one is missing from the history.' }
    if (toAdopt.length) return { state: 'pending', applied: executed.length - toAdopt.length, pending: pending.length + toAdopt.length, detail: 'The legacy migration history has not been adopted yet. Run the migration command once.' }
    return pending.length ? { state: 'pending', applied: executed.length, pending: pending.length } : { state: 'up-to-date', applied: executed.length, pending: 0 }
  } catch (error) {
    if (error instanceof MigrationHistoryError) return { state: 'incompatible', detail: error.message }
    return { state: 'unavailable', detail: 'The migration history could not be read.' }
  }
}

export interface MigrateOptions {
  readonly url: string
  /** The application's migration folder. */
  readonly folder: string
  readonly hierarchy?: boolean
  readonly lockWaitMs?: number
  readonly onProgress?: (message: string) => void
  /** Exact immutable migration names to apply when the manifest proves they are older than applied entries. */
  readonly recoverOutOfOrder?: readonly string[]
}

export interface MigrateResult { readonly native?: { owner: string; schema: string; applied: string[] }[]; readonly adopted: readonly string[]; readonly applied: readonly string[] }

/**
 * Explicit, application-run migration. Nothing in the application services calls this.
 *
 * Mutual exclusion is a session-level advisory lock held on one dedicated connection for the whole run. Migrations run on
 * the ORM's own pool, so the lock connection is never shared; losing it is detected and reported, and the final unlock
 * must succeed to prove the lock was held throughout. All pending migrations run in one transaction, so a failing
 * migration leaves the schema and the history unchanged. Adoption is its own transaction and safe to repeat.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const manifest = await loadManifest(options.folder)
  const lock = new Client({ connectionString: options.url, connectionTimeoutMillis: 10_000 })
  let lost: Error | undefined
  lock.on('error', error => { lost = error })
  await lock.connect()
  let locked = false
  let orm: MikroORM | undefined
  let migrator: Migrator | undefined
  try {
    const deadline = Date.now() + (options.lockWaitMs ?? defaultLockWaitMs)
    for (;;) {
      const { rows } = await lock.query('SELECT pg_try_advisory_lock($1) AS locked', [migrationLock])
      if (rows[0]?.locked === true) { locked = true; break }
      if (Date.now() >= deadline) throw new MigrationHistoryError(`Another migration holds the lock. Waited ${(options.lockWaitMs ?? defaultLockWaitMs) / 1000} s; nothing was changed.`)
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    orm = await MikroORM.init({
      contextName: ormContextName(),
      clientUrl: options.url,
      driverOptions: { options: '-c search_path=public,pg_temp' },
      entities: [],
      discovery: { warnWhenNoEntities: false },
      pool: { min: 0, max: 2 },
      extensions: [Migrator],
      migrations: {
        tableName: historyTable,
        migrationsList: [...manifest.legacy.map(entry => ({ name: entry.name, class: legacyMigration(entry) })), ...manifest.future, ...nativeMigrations],
        transactional: true,
        allOrNothing: true,
        snapshot: false,
        silent: true,
      },
    })
    const db = databaseOf(orm.em)
    migrator = orm.migrator as Migrator
    await migrator.getStorage().ensureTable()
    const adopted = await db.transaction(async tx => {
      const { toAdopt } = await inspectHistory(tx, manifest)
      if (!toAdopt.length) return []
      await verifyAdoptedTables(tx, manifest, toAdopt)
      for (const entry of toAdopt) await tx.execute(sql`INSERT INTO ${sql.identifier(historyTable)} (name) VALUES (${entry.name})`)
      return toAdopt.map(entry => entry.name)
    })
    if (adopted.length) options.onProgress?.(`Adopted ${adopted.length} legacy migrations into the new history.`)
    const history = await inspectHistory(db, manifest)
    const names = [...manifest.legacy.map(entry => entry.name), ...manifest.future.map(entry => entry.name)]
    const done = new Set(history.executed)
    const pending = names.filter(name => !done.has(name))
    const latestApplied = Math.max(-1, ...history.executed.map(name => names.indexOf(name)))
    const outOfOrder = pending.filter(name => names.indexOf(name) < latestApplied)
    const requestedRecovery = options.recoverOutOfOrder ?? []
    if (new Set(requestedRecovery).size !== requestedRecovery.length) throw new MigrationHistoryError('An out-of-order recovery migration was specified more than once.')
    if (outOfOrder.length && (requestedRecovery.length === 0 || requestedRecovery.some(name => !outOfOrder.includes(name)))) {
      throw new MigrationHistoryError(`Out-of-order migrations require explicit recovery by exact name: ${outOfOrder.join(', ')}. No migrations were applied.`)
    }
    if (!outOfOrder.length && requestedRecovery.length) throw new MigrationHistoryError('The requested migration is not an out-of-order pending migration. No migrations were applied.')
    // Applying an old migration can be safe only after its immutable artifact and SQL have
    // been reviewed against an isolated copy. Apply only those named entries; do not also
    // advance newer schema changes in the same recovery command.
    const { applied, native } = await orm.em.fork().transactional(async em => {
      await databaseOf(em).execute(sql`SET LOCAL search_path TO public, pg_temp`)
      const transaction = em.getTransactionContext()
      const run = async (migrations: string[]) => migrations.length
        ? (await migrator!.up({ migrations, transaction })).map(migration => migration.name) : []
      if (outOfOrder.length) return { applied: await run([...requestedRecovery]), native: [] }
      const baseline = names.indexOf(nativeBaseline)
      if (baseline < 0) return { applied: await run(pending), native: [] }
      const applied = await run(pending.filter(name => names.indexOf(name) <= baseline))
      const db = databaseOf(em)
      const shared = await sharedStorage(db)
      const native = await migrateNative(em, migrator!, options.hierarchy === true)
      const rest = pending.filter(name => names.indexOf(name) > baseline)
      if (!shared) {
        // Replay the immutable Playground projections while their native dependencies exist.
        const projections = ['Migration20261218170338_reference_storage', 'Migration20261218192719_page_order', 'Migration20261220130000_parent_versions']
        const historical = rest.filter(name => projections.includes(name))
        applied.push(...await run(historical))
        // The last repair verifies exact historical function bodies before rebinding.
        if (names.includes(projections[0]!) && !names.includes(projections[2]!)) return { applied, native }
        const installed = await nativeStatuses(db, options.hierarchy === true, true)
        // Inventory application objects before native tables return to public.
        // Match only the immutable, already executed part of the application ledger.
        const sources = [...manifest.legacy.flatMap(entry => entry.statements),
          ...manifest.future.filter(entry => done.has(entry.name) || applied.includes(entry.name))
            .map(entry => entry.class.prototype.up.toString())]
        const declared = declaredStorage(sources, 'public')
        const previous = await db.execute(sql.raw(inventorySql))
        await db.execute(sql.raw(claimsTable))
        for (const item of previous) {
          const key = item.kind + ':' + (item.kind === 'routine' ? item.identity.split('(')[0] : item.identity)
          if (declared.has(key)) await db.execute(sql`INSERT INTO public.aonida_storage_owners VALUES
            (${item.kind}, ${item.identity}, 'application') ON CONFLICT DO NOTHING`)
        }
        await consolidate(db, installed.map(item => item.owner.slice(7)), true)
      }
      const changes = rest.filter(name => !applied.includes(name))
      if (changes.length) {
        // A public object without a verified claim is outside the application
        // boundary too. Add only the new objects before comparing snapshots.
        const snapshot = async () => (await db.execute(sql.raw(ownerBoundarySql('application'))))[0].snapshot
        const claims = async () => JSON.stringify(await db.execute(sql`SELECT * FROM public.aonida_storage_owners ORDER BY kind, identity`))
        const ledger = await claims()
        const before = await snapshot()
        const inventory = await db.execute(sql.raw(inventorySql))
        applied.push(...await run(changes))
        if (ledger !== await claims()) throw new MigrationHistoryError('Application migration changed ownership records.')
        const objects = await db.execute(sql.raw(inventorySql))
        for (const item of objects) if (!inventory.some(row => row.kind === item.kind && row.identity === item.identity))
          await db.execute(sql`INSERT INTO public.aonida_storage_owners VALUES (${item.kind}, ${item.identity}, 'application')`)
        if (before !== await snapshot()) throw new MigrationHistoryError('Application migration changed structure outside its ownership.')
        for (const entry of manifest.future) if (changes.includes(entry.name))
          await recordModelIdentities(db, entry.class, 'application')
      }
      const invalid = (await nativeStatuses(db, options.hierarchy === true)).find(item => item.state !== 'up-to-date')
      if (invalid) throw new MigrationHistoryError('Invalid shared storage for ' + invalid.owner)
      return { applied, native }
    })
    if (lost) throw new MigrationHistoryError(`The migration lock connection failed during the run: ${lost.message}`)
    return { adopted, applied, ...(native.length && { native }) }
  } finally {
    let failure: unknown
    try { await orm?.close() } catch (error) { failure = error }
    try {
      if (locked) {
        const { rows } = await lock.query('SELECT pg_advisory_unlock($1) AS released', [migrationLock])
        if (rows[0]?.released !== true && !failure) failure = new MigrationHistoryError('The migration lock was not held throughout the run. Verify the schema and history before running again.')
      }
    } catch (error) { failure ??= error }
    try { await lock.end() } catch (error) { failure ??= error }
    if (failure) throw failure
  }
}

export interface SchemaDiffOptions {
  readonly url: string
  readonly schema: PostgresSchema
}

export interface ModelForeignKey {
  readonly sourceTable: string
  readonly sourceColumn: string
  readonly columnCount: number
  readonly targetSchema: string
  readonly targetTable: string
  readonly targetColumn: string
  readonly name: string
}

/** Remove reference FKs while retaining only the physical edges required by an owner's internal storage lifecycle. */
export function crossOwnerReferenceDropStatements(schema: PostgresSchema, constraints: readonly ModelForeignKey[]): string[] {
  const internallyOwnedEdges = new Set<string>()
  for (const entry of schema.models) {
    if (entry.localized) internallyOwnedEdges.add(`${entry.localized.name}.parent_id->${entry.document.name}`)
    if (entry.revisionTable) internallyOwnedEdges.add(`${entry.revisionTable}.document_id->${entry.document.name}`)
    for (const relation of entry.relations) internallyOwnedEdges.add(`${relation.name}.source_id->${relation.sourceTable}`)
  }
  const ownedTables = new Set(schema.models.flatMap(entry => [entry.document.name, entry.localized?.name, entry.revisionTable, ...entry.relations.map(relation => relation.name)].filter((name): name is string => Boolean(name))))
  if (!ownedTables.size) return []
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
  return constraints.flatMap(constraint => {
    // Every approved lifecycle edge is a single-column reference to the owner's stable document id.
    // Composite constraints are not generated by aonida and must not accidentally inherit this exception.
    const internal = constraint.columnCount === 1 && constraint.targetSchema === 'public' && constraint.targetColumn === 'id'
      && internallyOwnedEdges.has(`${constraint.sourceTable}.${constraint.sourceColumn}->${constraint.targetTable}`)
    if (!ownedTables.has(constraint.sourceTable) || internal) return []
    return [`ALTER TABLE ${quote('public')}.${quote(constraint.sourceTable)} DROP CONSTRAINT ${quote(constraint.name)}`]
  }).sort()
}

async function crossOwnerReferenceDrops(db: Database, schema: PostgresSchema): Promise<string[]> {
  if (!schema.models.length) return []
  const rows = await db.execute(sql`SELECT source.relname AS source_table,
      source_column.attname AS source_column, cardinality(constraint_row.conkey) AS column_count,
      target_schema.nspname AS target_schema, target.relname AS target_table, target_column.attname AS target_column,
      constraint_row.conname AS name
    FROM pg_constraint constraint_row
    JOIN pg_class source ON source.oid = constraint_row.conrelid
    JOIN pg_namespace source_schema ON source_schema.oid = source.relnamespace
    JOIN pg_class target ON target.oid = constraint_row.confrelid
    JOIN pg_namespace target_schema ON target_schema.oid = target.relnamespace
    JOIN pg_attribute source_column ON source_column.attrelid = source.oid AND source_column.attnum = constraint_row.conkey[1]
    JOIN pg_attribute target_column ON target_column.attrelid = target.oid AND target_column.attnum = constraint_row.confkey[1]
    WHERE constraint_row.contype = 'f' AND source_schema.nspname = 'public'
  `)
  const constraints = rows.map(row => ({
    sourceTable: String(row.source_table), sourceColumn: String(row.source_column), columnCount: Number(row.column_count),
    targetSchema: String(row.target_schema), targetTable: String(row.target_table), targetColumn: String(row.target_column), name: String(row.name),
  }))
  const statements = crossOwnerReferenceDropStatements(schema, constraints)
  if (!statements.length) return statements
  // Owning a table does not establish ownership of an omitted extension column.
  const references = new Set<string>()
  for (const entry of schema.models) {
    for (const table of [entry.document, entry.localized]) {
      if (!table) continue
      for (const column of table.columns) {
        if (column.fieldPath && column.relationTo) references.add(table.name + '.' + column.name)
      }
    }
    for (const relation of entry.relations) references.add(relation.name + '.target_id')
  }
  const verified = crossOwnerReferenceDropStatements(schema, constraints.filter(key =>
    key.columnCount === 1 && key.targetColumn === 'id' && references.has(key.sourceTable + '.' + key.sourceColumn)))
  if (verified.length !== statements.length)
    throw new MigrationHistoryError('Cannot establish ownership for a foreign key outside declared references. Restore missing module declarations or review the migration.')
  return verified
}

/**
 * Statements that would bring the model-owned tables in line with the compiled schema. The database is only read
 * (introspected). Automatic drops are disabled. The reference cutover explicitly replaces verified legacy storage.
 */
export async function diffSchema(options: SchemaDiffOptions): Promise<readonly string[]> {
  const plan = await planSchema(options)
  // Direct DDL consumers bypass the migrator's inventory delta. Record only
  // relations explicitly created by this plan, never pre-existing tables.
  const created = [...declaredStorage([...plan], 'public')].filter(item => item.startsWith('relation:'))
  if (!created.length) return plan
  const values = created.map(key => "('relation','" + key.slice(9) + "','application')")
  return [...plan, `DO $$ BEGIN
    IF to_regclass('public.aonida_storage_owners') IS NOT NULL THEN
      INSERT INTO public.aonida_storage_owners VALUES ${values.join(',')};
    END IF;
  END $$`]
}

export function lifecycleMismatch(entry: PostgresSchema['models'][number], has: (table: string, field: string) => boolean) {
  const current = entry.document.name
  const revisions = physicalIdentifier(current + '_revisions')
  return has(current, 'published_at') !== entry.model.publishing ||
    (has(revisions, 'base_version') &&
      (!entry.revisionTable || has(revisions, 'base_snapshot') === Boolean(entry.model.lifecycle.revisions)))
}

export async function planSchema(options: SchemaDiffOptions, namespace = 'public', targets?: PostgresSchema,
  namespaces?: ReadonlyMap<string, string>, independent = false): Promise<readonly string[]> {
  const client = new Client({ connectionString: options.url })
  await client.connect()
  const catalog = new Map<string, string | null>()
  try {
    const result = await client.query(`SELECT relname, obj_description(oid, 'pg_class') AS tag FROM pg_class
      WHERE relnamespace=to_regnamespace($1) AND relkind IN ('r','p','v','m','f')`, [namespace])
    for (const row of result.rows) catalog.set(row.relname, row.tag)
    // A structural change cannot decide whether pending editorial work should go live.
    // Require an explicit owner migration before generating a new baseline.
    const columns = await client.query(`SELECT c.relname, a.attname, a.atttypid = 'bytea'::regtype AS binary FROM pg_class c
      JOIN pg_attribute a ON a.attrelid=c.oid WHERE c.relnamespace=to_regnamespace($1)
      AND a.attnum>0 AND NOT a.attisdropped AND (a.attname IN ('published_at','base_snapshot','base_version') OR a.atttypid = 'bytea'::regtype OR c.relname = ANY($2::text[]))`, [namespace, options.schema.models.filter(entry => entry.model.encryptedPaths).flatMap(entry => [entry.document.name, entry.localized?.name])])
    const has = (table: string, field: string) => columns.rows.some(row => row.relname === table && row.attname === field)
    for (const entry of options.schema.models) {
      for (const table of [entry.document, entry.localized]) if (table) {
        for (const column of table.columns) {
          if (!column.fieldPath || column.lookup) continue
          const plain = physicalIdentifier(column.fieldPath.map(physicalIdentifier).join('_'))
          if (column.encrypted && has(table.name, plain))
            throw new MigrationHistoryError('Use reviewed owner migrations and encryption:convert before changing field protection.')
          if (column.encrypted && column.indexed && has(table.name, column.name) &&
            !table.columns.some(c => c.lookup && c.fieldPath?.join('.') === column.fieldPath!.join('.') && has(table.name, c.name)))
            throw new MigrationHistoryError('Rewrap existing values and build exact tokens in a reviewed owner migration.')
        }
        if (columns.rows.some(row => row.relname === table.name && row.binary &&
          !table.columns.some(c => (c.encrypted || c.lookup) && c.name === row.attname)))
          throw new MigrationHistoryError('Check encryption.indexKey and review protected column removal in an owner migration.')
      }
      const current = entry.document.name
      if (catalog.has(current) && lifecycleMismatch(entry, has)) {
        throw new MigrationHistoryError(`Review lifecycle transition for ${current} in an explicit owner migration. Resolve pending drafts, release references and protected revisions before changing storage.`)
      }
    }
    const tables = options.schema.models.flatMap(entry => [entry.document.name, entry.localized?.name,
      entry.revisionTable,
      ...entry.relations.map(link => link.name)]).filter(Boolean)
    if (options.schema.redirects) tables.push('cms_redirect_scope', 'cms_redirect_rule')
    if (tables.length) {
      const conflict = await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname <> $1 AND (n.nspname='public' OR n.nspname ~ '^aonida_owner_[a-f0-9]{48}$')
          AND c.relname = ANY($2::text[]) AND c.relkind IN ('r','p','v','m','f') LIMIT 1`, [namespace, tables])
      if (conflict.rows.length) throw new MigrationHistoryError('Reconcile conflicting owner storage before planning migrations: ' + conflict.rows[0].relname)
    }
  } finally { await client.end() }
  const pairs = planReferencePairs(options.schema, catalog, namespace, targets, namespaces, independent)
  const native: string[] = []
  if ((independent || namespace !== 'public') && options.schema.redirects) {
    if (catalog.has('cms_redirect_scope') !== catalog.has('cms_redirect_rule')) throw new MigrationHistoryError('Incomplete Redirects owner tables.')
    if (!catalog.has('cms_redirect_rule')) native.push(...redirectsSchemaStatements.map(statement => statement.replaceAll('public.', '')))
  }
  if ((independent || namespace !== 'public') && !options.schema.models.length) return native
  const orm = await MikroORM.init({
    contextName: ormContextName(),
    clientUrl: options.url, schema: namespace, discovery: { warnWhenNoEntities: false },
    entities: buildEntitySchemas(options.schema, pairs.views), pool: { min: 0, max: 1 }, allowGlobalContext: false })
  try {
    const diff = await orm.schema.getUpdateSchemaMigrationSQL({ wrap: false, safe: true, dropTables: false })
    const split = (text: string) => text.split(/;\s*\n/).map(statement => statement.trim().replace(/;$/, '')).filter(Boolean)
    // MikroORM safe mode still proposes DROP CONSTRAINT for an omitted unique
    // extension field. A missing declaration is not proof of permission to
    // remove storage. Only the catalog-verified legacy FK cutover below may drop.
    const automatic = split(diff.up)
    const guard = (statements: readonly string[]) => {
      if (statements.some(statement => /\bdrop\s+(?:constraint|index|table|column|schema|type)\b|\brename\s+(?:column|constraint|to)\b/i.test(statement)))
        throw new MigrationHistoryError(`Cannot establish ownership for destructive changes in "${namespace}". Restore missing module declarations or reconcile the affected structures with a reviewed migration.`)
    }
    if (namespace !== 'public') {
      guard(automatic)
      // The guarded owner migrator creates its namespace and sets the search path.
      const modelDdl = automatic.filter(statement => !/^create schema /i.test(statement))
      return [...native, ...modelDdl, ...pairs.statements]
    }
    // The application seeds model registrations after the native installations.
    const allModels = options.schema.models
    const hierarchical = allModels.filter(entry => entry.model.hierarchy)
    const orderable = allModels.filter(entry => entry.model.orderable)
    let redirectStatements: readonly string[] = []
    if (!independent && options.schema.redirects) {
      const [redirectTables] = await databaseOf(orm.em).execute(sql`SELECT
        to_regclass('public.cms_redirect_rule') IS NOT NULL AS rules,
        to_regclass('public.cms_redirect_scope') IS NOT NULL AS scopes`)
      if (!redirectTables?.rules && !redirectTables?.scopes) redirectStatements = redirectsSchemaStatements
      else if (redirectTables?.rules && !redirectTables?.scopes) {
        const columns = await databaseOf(orm.em).execute(sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cms_redirect_rule'`)
        if (columns.some(row => row.column_name === 'scope_id')) throw new MigrationHistoryError('Redirect rules have a scope_id column but the scope registry is missing. Review the migration history before continuing.')
        redirectStatements = redirectsScopeUpgradeStatements
      }
      else if (redirectTables?.rules && redirectTables?.scopes) {
        const [scopeColumn] = await databaseOf(orm.em).execute(sql`SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cms_redirect_rule' AND column_name = 'scope_id'`)
        const constraints = await databaseOf(orm.em).execute(sql`SELECT conname FROM pg_constraint WHERE conrelid = 'public.cms_redirect_rule'::regclass`)
        const indexes = await databaseOf(orm.em).execute(sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'cms_redirect_rule'`)
        const constraintNames = new Set(constraints.map(row => String(row.conname)))
        const indexNames = new Set(indexes.map(row => String(row.indexname)))
        if (scopeColumn?.is_nullable !== 'NO' || !constraintNames.has('cms_redirect_scope_source_unique') || !constraintNames.has('cms_redirect_scope_fk') ||
            !indexNames.has('cms_redirect_scope_updated_idx') || !indexNames.has('cms_redirect_scope_status_idx') ||
            !indexNames.has('cms_redirect_scope_origin_idx') || !indexNames.has('cms_redirect_scope_enabled_idx')) {
          throw new MigrationHistoryError('Redirect scope storage is partially installed. Review the migration history before continuing.')
        }
      } else throw new MigrationHistoryError('Redirect scope storage exists without its rule table. Review the migration history before continuing.')
    }
    const db = databaseOf(orm.em)
    // Lifecycle foreign keys point at the backing records, never at the SQL projection.
    const stored = <T extends { name: string }>(entry: T) => pairs.views.has(entry.name) ? { ...entry, name: recordTable(entry.name) } : entry
    const referenceDrops = await crossOwnerReferenceDrops(db, {
      ...options.schema, models: options.schema.models.map(entry => ({
        ...entry, document: stored(entry.document),
        ...(entry.localized && { localized: stored(entry.localized) }),
        relations: entry.relations.filter(link => !pairs.views.has(link.name)).map(link => ({
          ...link, sourceTable: stored({ name: link.sourceTable }).name,
        })),
      })),
    })
    const legacy = new Set(referenceDrops.map(statement => statement.replace('"public".', '').toLowerCase()))
    const statements = automatic.filter(statement => !legacy.has(statement.replace('"public".', '').toLowerCase()))
    guard(statements)
    const configured = hierarchical.length
      ? new Set((await db.execute(sql`SELECT model FROM public.cms_hierarchy_settings`)).map(row => String(row.model)))
      : new Set<string>()
    const orderingConfigured = orderable.length
      ? new Set((await db.execute(sql`SELECT model FROM public.cms_ordering_rankings WHERE source = 'global' AND context_id = ''`)).map(row => String(row.model)))
      : new Set<string>()
    const roots = [
      ...hierarchical.filter(entry => !configured.has(entry.model.id)).flatMap(entry => hierarchyRootStatements(entry, namespaces?.get(entry.document.name))),
      ...orderable.filter(entry => !orderingConfigured.has(entry.model.id)).flatMap(entry => orderableRootStatements(entry, namespaces?.get(entry.document.name))),
    ]
    return [...native, ...referenceDrops, ...statements, ...roots, ...redirectStatements, ...pairs.statements]
  } finally { await orm.close() }
}

export interface CreateMigrationOptions extends SchemaDiffOptions {
  readonly folder: string
  readonly name?: string
  readonly portable?: boolean
  readonly publicEntrypoint?: boolean
}

/** Writes the schema difference as a reviewable migration file in `<folder>/orm`. Returns undefined when there is nothing to change. */
export async function createMigration(options: CreateMigrationOptions): Promise<string | undefined> {
  return writeMigration(options, await planSchema(options))
}

export async function writeMigration(options: CreateMigrationOptions, up: readonly string[]): Promise<string | undefined> {
  if (!up.length) return undefined
  const created = declaredStorage([...up], 'public')
  const identities = Object.fromEntries(options.schema.models.filter(entry => created.has('relation:' + entry.document.name))
    .map(entry => [entry.document.name, entry.model.id]))
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const name = `Migration${stamp}${options.name ? `_${options.name.replace(/[^A-Za-z0-9]+/g, '_')}` : ''}`
  const plan = options.portable ? portableIndexes(options.schema, up) : undefined
  const bindings = plan?.bindings.length ? '\n  static readonly exactIdentifiers = ' + JSON.stringify(plan.bindings) : ''
  const lines = (statements: readonly string[]) => statements.map(statement => `    this.addSql(${JSON.stringify(`${statement};`)})`).join('\n')
  const file = join(options.folder, 'orm', `${name}.ts`)
  await mkdir(join(options.folder, 'orm'), { recursive: true })
  await writeFile(file, `import { Migration } from '${options.publicEntrypoint ? 'aonida/migrations' : 'aonida/database/postgres'}'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class ${name} extends Migration {
  static readonly storageIdentities = ${JSON.stringify(identities)}${bindings}
  override up(): void {
${lines(plan?.sql ?? up)}
  }
}
`, { flag: 'wx' })
  return file
}

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { Migration, Migrator } from '@mikro-orm/migrations'
import { MikroORM } from '@mikro-orm/postgresql'
import { Client } from 'pg'
import type { MigrationStatus } from '@aonida/runtime/database'
import { buildEntitySchemas } from './entities.js'
import type { PostgresSchema } from './schema.js'
import { sql } from './orm/index.js'
import type { Database } from './orm/index.js'
import { databaseOf } from './orm/index.js'
import { jobsSchemaStatements } from '../../../modules/native/jobs/postgres/jobs-schema.js'
import { publicationSchedulesSchemaStatements } from '../../../modules/native/content/publication/postgres/publication-schedules-schema.js'
import { hierarchyRootStatements, hierarchySchemaStatements } from '../../../modules/native/taxonomy/postgres/hierarchy-schema.js'
import { orderableRootStatements, orderableSchemaStatements, orderingGlobalEnabledStatement, orderingOrderIndexStatement, orderingScopeVersionSeedsStatement, orderingScopeVersionsStatement, orderingSourcesStatement } from '../../../modules/native/ordering/postgres/orderable-schema.js'
import { redirectsSchemaStatements, redirectsScopeUpgradeStatements } from '../../../modules/native/redirects/postgres/redirects-schema.js'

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
  for (const file of files.filter(name => /\.(ts|js)$/.test(name) && !name.endsWith('.d.ts')).sort()) {
    const name = basename(file, extname(file))
    if (name === frameworkBaseline || future.some(entry => entry.name === name)) throw new MigrationHistoryError(`Duplicate migration name "${name}".`)
    const loaded = await import(resolve(directory, file)) as Record<string, unknown>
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
  readonly lockWaitMs?: number
  readonly onProgress?: (message: string) => void
}

export interface MigrateResult { readonly adopted: readonly string[]; readonly applied: readonly string[] }

/**
 * Explicit, application-run migration. Nothing in the CMS runtime calls this.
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
      clientUrl: options.url,
      entities: [],
      discovery: { warnWhenNoEntities: false },
      pool: { min: 0, max: 2 },
      extensions: [Migrator],
      migrations: {
        tableName: historyTable,
        migrationsList: [...manifest.legacy.map(entry => ({ name: entry.name, class: legacyMigration(entry) })), ...manifest.future],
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
    await inspectHistory(db, manifest)
    const applied = (await migrator.up()).map(migration => migration.name)
    if (lost) throw new MigrationHistoryError(`The migration lock connection failed during the run: ${lost.message}`)
    return { adopted, applied }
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

/**
 * Statements that would bring the model-owned tables in line with the compiled schema. The database is only read
 * (introspected). Safe mode: nothing is ever dropped, so removed models and fields need a deliberate hand-written migration.
 */
export async function diffSchema(options: SchemaDiffOptions): Promise<readonly string[]> {
  const orm = await MikroORM.init({ clientUrl: options.url, entities: buildEntitySchemas(options.schema), pool: { min: 0, max: 1 }, allowGlobalContext: false })
  try {
    const diff = await orm.schema.getUpdateSchemaMigrationSQL({ wrap: false, safe: true, dropTables: false })
    const split = (text: string) => text.split(/;\s*\n/).map(statement => statement.trim().replace(/;$/, '')).filter(Boolean)
    const hierarchical = options.schema.models.filter(entry => entry.model.hierarchy)
    const orderable = options.schema.models.filter(entry => entry.model.orderable)
    const [jobTables] = await databaseOf(orm.em).execute(sql`SELECT
      to_regclass('public.cms_job_execution') IS NOT NULL AS executions,
      to_regclass('public.cms_job_attempt') IS NOT NULL AS attempts,
      to_regclass('public.cms_job_schedule') IS NOT NULL AS schedules`)
    const jobPresence = [jobTables?.executions, jobTables?.attempts, jobTables?.schedules].filter(Boolean).length
    if (jobPresence !== 0 && jobPresence !== 3) throw new MigrationHistoryError('Jobs storage is incomplete. Repair its migration before generating another migration.')
    const jobStatements = jobPresence === 0 ? jobsSchemaStatements : []
    let jobUpgradeStatements: string[] = []
    if (jobPresence === 3) {
      const columns = await databaseOf(orm.em).execute(sql`SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'cms_job_schedule'`)
      const names = new Set(columns.map(row => String(row.column_name)))
      if (!names.has('cron_expression')) jobUpgradeStatements = [
        `ALTER TABLE cms_job_schedule ALTER COLUMN every_ms DROP NOT NULL`,
        `ALTER TABLE cms_job_schedule DROP CONSTRAINT IF EXISTS cms_job_schedule_every_ms_check`,
        `ALTER TABLE cms_job_schedule ADD COLUMN cron_expression text CHECK (cron_expression IS NULL OR length(cron_expression) BETWEEN 1 AND 120)`,
        `ALTER TABLE cms_job_schedule ADD CONSTRAINT cms_job_schedule_recurrence_check CHECK ((every_ms IS NOT NULL AND cron_expression IS NULL) OR (every_ms IS NULL AND cron_expression IS NOT NULL))`,
      ]
    }
    const [publicationTables] = await databaseOf(orm.em).execute(sql`SELECT to_regclass('public.cms_publication_schedule') IS NOT NULL AS schedules`)
    const publicationStatements = publicationTables?.schedules ? [] : publicationSchedulesSchemaStatements
    let redirectStatements: readonly string[] = []
    if (options.schema.redirects) {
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
    if (!hierarchical.length && !orderable.length) return [...split(diff.up), ...jobStatements, ...jobUpgradeStatements, ...publicationStatements, ...redirectStatements]
    const db = databaseOf(orm.em)
    const [existing] = await db.execute(sql`SELECT
      to_regclass('public.cms_hierarchy_settings') IS NOT NULL AS hierarchy_settings,
      to_regclass('public.cms_hierarchy_nodes') IS NOT NULL AS hierarchy_nodes,
      to_regclass('public.cms_ordering_rankings') IS NOT NULL AS ordering_rankings,
      to_regclass('public.cms_ordering_positions') IS NOT NULL AS ordering_positions,
      to_regclass('public.cms_ordering_scope_versions') IS NOT NULL AS ordering_scope_versions,
      to_regclass('public.cms_ordering_sources') IS NOT NULL AS ordering_sources,
      to_regclass('public.cms_ordering_positions_order_c') IS NOT NULL AS ordering_order_index`)
    if (!existing || existing.hierarchy_settings !== existing.hierarchy_nodes || existing.ordering_rankings !== existing.ordering_positions ||
        existing.ordering_scope_versions && !existing.ordering_rankings || existing.ordering_sources && !existing.ordering_rankings) {
      throw new MigrationHistoryError('Hierarchy or ordering storage is incomplete. Resolve the existing adapter migration before generating another migration.')
    }
    const configured = existing.hierarchy_settings
      ? new Set((await db.execute(sql`SELECT model FROM cms_hierarchy_settings`)).map(row => String(row.model)))
      : new Set<string>()
    const orderingConfigured = existing.ordering_rankings
      ? new Set((await db.execute(sql`SELECT model FROM cms_ordering_rankings WHERE source = 'global' AND context_id = ''`)).map(row => String(row.model)))
      : new Set<string>()
    const roots = [
      ...hierarchical.filter(entry => !configured.has(entry.model.id)).flatMap(hierarchyRootStatements),
      ...orderable.filter(entry => !orderingConfigured.has(entry.model.id)).flatMap(orderableRootStatements),
    ]
    const orderingSchema = !existing.ordering_rankings && orderable.length
      ? orderableSchemaStatements
      : existing.ordering_rankings && !existing.ordering_scope_versions
        ? [orderingGlobalEnabledStatement, orderingScopeVersionsStatement, orderingScopeVersionSeedsStatement, ...(existing.ordering_sources ? [] : [orderingSourcesStatement]), ...(existing.ordering_order_index ? [] : [orderingOrderIndexStatement])]
        : existing.ordering_rankings && !existing.ordering_sources
          ? [orderingGlobalEnabledStatement, orderingSourcesStatement, ...(existing.ordering_order_index ? [] : [orderingOrderIndexStatement])]
        : existing.ordering_rankings ? [orderingGlobalEnabledStatement, ...(existing.ordering_order_index ? [] : [orderingOrderIndexStatement])]
        : []
    return [...(!existing.hierarchy_settings && hierarchical.length ? hierarchySchemaStatements : []),
      ...orderingSchema, ...split(diff.up), ...roots, ...jobStatements, ...jobUpgradeStatements, ...publicationStatements, ...redirectStatements]
  } finally { await orm.close() }
}

export interface CreateMigrationOptions extends SchemaDiffOptions {
  readonly folder: string
  readonly name?: string
  readonly publicEntrypoint?: boolean
}

/** Writes the schema difference as a reviewable migration file in `<folder>/orm`. Returns undefined when there is nothing to change. */
export async function createMigration(options: CreateMigrationOptions): Promise<string | undefined> {
  const up = await diffSchema(options)
  if (!up.length) return undefined
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const name = `Migration${stamp}${options.name ? `_${options.name.replace(/[^A-Za-z0-9]+/g, '_')}` : ''}`
  const lines = (statements: readonly string[]) => statements.map(statement => `    this.addSql(${JSON.stringify(`${statement};`)})`).join('\n')
  const file = join(options.folder, 'orm', `${name}.ts`)
  await mkdir(join(options.folder, 'orm'), { recursive: true })
  await writeFile(file, `import { Migration } from '${options.publicEntrypoint ? 'aonida/migrations' : '@aonida/runtime/postgres'}'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class ${name} extends Migration {
  override up(): void {
${lines(up)}
  }
}
`, { flag: 'wx' })
  return file
}

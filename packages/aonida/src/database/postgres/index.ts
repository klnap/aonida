import { bindOwnerStores } from './owner-stores.js'
import { postgresReceipts } from './receipts.js'
import { bindPool } from './owned-pool.js'
import { readSnapshot } from './snapshot.js'
import { versionReader } from './content-cache.js'
import { postgresWorkflows } from '../../../../modules/workflows/postgres/store.js'
import { registeredStatus } from './registered-owners.js'
import { postgresOutbox } from "../../../../modules/content/postgres/outbox.js"
import type { PostgresOutboxOptions } from "../../../../modules/content/postgres/outbox.js"
export type { PostgresOutboxOptions } from "../../../../modules/content/postgres/outbox.js"
import type { PresetLibrary } from '../../../../modules/content/public/query-presets.js'
import { postgresComments, commentCounts, purgeComments } from "../../../../modules/comments/postgres/comments.js"
import { postgresNotifications } from "../../../../modules/notifications/postgres/notifications.js"
import { postgresImportExportArtifacts } from "../../../../modules/content-transfer/postgres/transfer-artifacts.js"
import { postgresAccessControl, activeUser } from "../../../../modules/auth/postgres/access-control.js"
import { postgresSearch } from "../../../../modules/content/postgres/search.js"
import { postgresJobs, terminalExecution, inactiveDelivery } from "../../../../modules/jobs/postgres/jobs.js"
import { postgresPublicationSchedules } from "../../../../modules/content/publication/postgres/publication-schedules.js"
import { activeReleasePins, postgresContentReleases, releaseUsesRevision } from "../../../../modules/content/publication/postgres/content-releases.js"
import { postgresRedirects } from "../../../../modules/redirects/postgres/redirects.js"
export { postgresPublicSearchMatches, postgresAdministrativeMatches } from "../../../../modules/content/postgres/search.js"
export type { PublicSearchMatchesInput, AdministrativeSearchMatchesInput } from "../../../../modules/content/postgres/search.js"
export { preparePostgresSearch, backfillPostgresSearch } from './search-provisioning.js'
export type { PostgresSearchProvisioning, SearchBackfillProgress } from './search-provisioning.js'
import { createOrm, databaseOf, sql } from './orm/index.js'
import { readMigrationStatus } from './migrations.js'
/** Base class for application migrations created with `db:generate` or written by hand. */
export { Migration } from '@mikro-orm/migrations'
export { migrate, diffSchema, createMigration, MigrationHistoryError } from './migrations.js'
export type { MigrateOptions, MigrateResult, SchemaDiffOptions, CreateMigrationOptions } from './migrations.js'
export { migrationOwnerSchema, migrateOwner, ownerMigrationStatus, rollbackOwnerMigration, OwnerMigrationError } from './owner-migrations.js'
export type { OwnerMigrationOptions, OwnerMigrationResult } from './owner-migrations.js'
import type { Database, Executor } from './orm/index.js'
import { ContentError } from "../../../../modules/content/public/types.js"
import { OperationError } from "../../errors.js"
import { postgresContentSession } from "../../../../modules/content/postgres/content.js"
import { postgresMedia } from "../../../../modules/media/postgres/media.js"
import { postgresHierarchy, lockAssignments, validateAssignmentsAfterMove, validatePostgresPaths } from "../../../../modules/taxonomy/postgres/hierarchy.js"
import { postgresOrderable, removeRankings, removeLocaleRanking } from "../../../../modules/ordering/postgres/orderable.js"
import type { CompiledSchema, DatabaseAdapter, DatabaseAdapterConfig, DatabaseCapabilities, DatabaseConnectionContext, DatabaseTransaction, OutboxEvent } from '../index.js'
import { physicalIdentifier, compilePostgresSchema } from './schema.js'
import type { PostgresModelSchema } from './schema.js'
import { postgresTags, tagPredicate } from '../../../../modules/content/postgres/tags.js'
import { postgresDocuments, readEditorialFeed } from "../../../../modules/content/postgres/documents.js"
import { postgresLocalization } from "../../../../modules/localization/postgres/localization.js"
import { databaseError, firstRow, safeOperation } from './result.js'

export interface PostgresOptions {
  readonly maintenance?: boolean
  readonly url: string
  readonly outbox?: PostgresOutboxOptions
  readonly deliverEvent?: Parameters<typeof postgresOutbox>[2]
  /** The application's migration folder (frozen `meta/_journal.json` history plus `orm/` migrations). Only used to report migration status; the adapter never applies migrations. */
  readonly migrations?: { readonly folder: string }
  readonly maxConnections?: number
  readonly connectTimeoutSeconds?: number
  /** Stable private scope for tracked tag-assignment receipts. Required only for requestId/undo. */
  readonly receiptScope?: string
  /** Optional query-count hook. Receives no SQL text or parameters. */
  readonly onQuery?: () => void
}

export function postgresDatabase(options: PostgresOptions): DatabaseAdapterConfig {
  if (!options.url.trim()) throw new OperationError('DATABASE_ADAPTER_ERROR', 'PostgreSQL connection URL cannot be empty.')
  if (options.maxConnections !== undefined && (!Number.isInteger(options.maxConnections) || options.maxConnections < 1)) throw new OperationError('DATABASE_ADAPTER_ERROR', 'maxConnections must be a positive integer.')
  if (options.connectTimeoutSeconds !== undefined && (!Number.isFinite(options.connectTimeoutSeconds) || options.connectTimeoutSeconds <= 0)) throw new OperationError('DATABASE_ADAPTER_ERROR', 'connectTimeoutSeconds must be a positive number.')
  if (options.receiptScope !== undefined && (typeof options.receiptScope !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(options.receiptScope)))
    throw new OperationError('DATABASE_ADAPTER_ERROR', 'receiptScope must be a non-empty stable identifier of at most 128 characters.')
  return {
    id: 'postgres',
    async initialize(schema, encryption) {
      const physical = compilePostgresSchema(schema)
      for (const entry of physical.models) if (entry.model.encryptedPaths) {
        if (!encryption) throw new OperationError('INVALID_CONFIG', 'Encrypted models require encryption keys.')
        Object.defineProperty(entry, 'protection', { value: encryption })
      }
      const orm = await createOrm({ url: options.url, ...(options.maxConnections !== undefined ? { maxConnections: options.maxConnections } : {}), ...(options.connectTimeoutSeconds !== undefined ? { connectTimeoutSeconds: options.connectTimeoutSeconds } : {}) })
      try {
        if (encryption && physical.models.some(m => m.model.encryptedPaths) && !options.maintenance) {
          const db = databaseOf(orm.em)
          const tables = physical.models.filter(m => m.model.encryptedPaths).flatMap(m => [m.document, ...m.localized ? [m.localized] : []])
          const names = tables.map(t => t.name)
          for (const entry of physical.models) if (entry.revisionTable && entry.model.encryptedPaths) names.push(entry.revisionTable)
          const catalog = await db.execute(sql`SELECT c.relname, a.attname, a.atttypid = 'bytea'::regtype AS binary,
            to_regclass('public.aonida_search_state') IS NOT NULL AS search
            FROM pg_class c JOIN pg_attribute a ON c.oid=a.attrelid AND NOT a.attisdropped AND a.attnum>0
            WHERE c.relnamespace='public'::regnamespace AND c.relname IN (${sql.join(names.map(name => sql`${name}`), sql`, `)})`)
          if (catalog.some(c => c.attname.startsWith('aonida_transition_')))
            throw new OperationError('DATABASE_MIGRATION_ERROR', 'Finish protected data conversion before startup.')
          for (const table of tables) {
            const columns = catalog.filter(c => c.relname === table.name)
            if (columns.some(c => c.binary && !table.columns.some(t => (t.encrypted || t.lookup) && t.name === c.attname)) || table.columns.some(c => c.encrypted || c.lookup
              ? !columns.some(stored => stored.attname === c.name && stored.binary) ||
                columns.some(stored => stored.attname === physicalIdentifier(c.fieldPath!.map(physicalIdentifier).join('_')))
              : false))
              throw new OperationError('DATABASE_MIGRATION_ERROR', 'Finish protected column migrations and verify encryption.indexKey before startup.')
          }
          if (catalog[0]?.search) {
            const { searchFingerprint } = await import('../../../../modules/content/postgres/search-schema.js')
            const [state] = await db.execute(sql`SELECT fingerprint FROM public.aonida_search_state`)
            if (state?.fingerprint !== searchFingerprint(physical))
              throw new OperationError('DATABASE_MIGRATION_ERROR', 'Rebuild search projections with search:reindex before serving protected models.')
          }
        }
        const adapter = createAdapter(options, schema, physical, orm)
        bindPool(adapter, options.url, () => orm.em.getConnection().getNativeClient())
        return adapter
      }
      catch (error) {
        await orm.close().catch(() => undefined)
        throw error
      }
    },
  }
}

export { postgresDatabase as postgres }
export { compilePostgresSchema }
// Pool construction and executor creation stay private. Shared SQL executor types
// remain available to native persistence implementations.
export type { SQL } from './orm/sql.js'
export type { Row, Executor, Database, TransactionOptions } from './types.js'
export { filterConditionSql } from './filter-condition.js'
export { firstRow, isRecord, rowsOf, timestampValue, safeOperation } from './result.js'
export type { PhysicalColumn, PhysicalRelation, PhysicalTable, PostgresModelSchema, PostgresSchema } from './schema.js'

type RunAtomic = <T>(callback: (executor: Executor) => Promise<T>) => Promise<T>

function createAdapter(options: PostgresOptions, logical: CompiledSchema, physical: ReturnType<typeof compilePostgresSchema>, orm: import('./orm/index.js').MikroORM): DatabaseAdapter {
  const schema = physical
  const db = databaseOf(orm.em)
  const outbox = options.outbox && postgresOutbox(query => db.execute(query), options.outbox, options.deliverEvent)
  const readWindow: RunAtomic = callback => db.transaction(tx => callback(observeQueries(tx, options.onQuery)),
    { isolationLevel: 'repeatable read', readOnly: true })
  const jobs = postgresJobs(query => db.execute(query), callback => db.transaction(transaction => callback(query => transaction.execute(query))))
  const models = new Map(schema.models.map(entry => [entry.model.id, entry]))
  const capabilities: DatabaseCapabilities = {
    transactions: true,
    documentIdentity: true,
    localizedDocuments: schema.models.some(entry => entry.localized !== undefined),
    singletonConstraints: true,
  }
  const localization = postgresLocalization(observeQueries(db, options.onQuery), models)
  const documents = makeOperations(observeQueries(db, options.onQuery), models, callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery))), undefined, readWindow)
  const hierarchy = postgresHierarchy(observeQueries(db, options.onQuery), models, callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery))))
  const ordering = postgresOrderable(observeQueries(db, options.onQuery), models,
    callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery), events => outbox
      ? outbox.append(query => transaction.execute(query), events)
      : Promise.resolve())), outbox?.source)
  const redirectNamespace = 'public'
  const redirects = postgresRedirects(observeQueries(db, options.onQuery), redirectNamespace, readWindow)
  const adapter: DatabaseAdapter = {
    id: 'postgres',
    capabilities,
    accessControl: postgresAccessControl(db),
    importExportArtifacts: postgresImportExportArtifacts(db, terminalExecution),
    documents,
    async readDocumentSnapshot(read) {
      // Preserve an ambient unit of work, including any uncommitted changes.
      if (orm.em.isInTransaction()) {
        const scoped = { ...documents, accessControl: postgresAccessControl(db) }
        bindOwnerStores(logical, scoped, db)
        return read(scoped)
      }
      try {
        return await db.transaction(tx => {
          const executor = observeQueries(tx, options.onQuery)
          return readSnapshot(makeOperations(executor, models, operation => operation(executor)), scoped => {
            const snapshot = { ...scoped, accessControl: postgresAccessControl(tx) }
            bindOwnerStores(logical, snapshot, tx)
            return read(snapshot)
          })
        }, { isolationLevel: 'repeatable read', readOnly: true })
      } catch (error) {
        if (error instanceof Error && !('code' in error)) throw error
        throw databaseError(error, 'find documents')
      }
    },
    hierarchy,
    ordering,
    redirects,
    localization,
    ...(outbox ? { outbox: { process: outbox.process, prune: outbox.prune, status: outbox.status, failures: outbox.failures, retry: outbox.retry } } : {}),
    jobs,
    publicationSchedules: postgresPublicationSchedules(query => db.execute(query), readWindow),
    contentReleases: postgresContentReleases(query => db.execute(query), readWindow),
    operations: {
      async searchStatus(required) {
        const { readSearchStatus } = await import('./search-provisioning.js')
        return db.transaction(async tx => {
          await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
          return readSearchStatus(tx, physical, required)
        }, { isolationLevel: 'repeatable read', readOnly: true })
      },
      async ping() {
        await safeOperation('check database availability', () => db.transaction(async tx => {
          await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
          await tx.execute(sql`SELECT 1`)
        }))
      },
      async migrationStatus() {
        try {
          return await db.transaction(async tx => {
            await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
            const base = await readMigrationStatus(tx, options.migrations?.folder)
            if (!options.migrations) return { state: 'unavailable' as const, detail: 'Configure the root migration directory for registered owners.' }
            return registeredStatus(base, logical, { url: options.url, folder: options.migrations.folder }, tx, physical)
          }, { isolationLevel: 'repeatable read', readOnly: true })
        } catch { return { state: 'unavailable', detail: 'The migration history could not be read.' } }
      },
    },
    queryPresets: {
      async installation() {
        const [row] = await db.execute(sql`SELECT id FROM public.query_playground_installation`)
        if (typeof row?.id !== 'string') throw new Error('Query Playground installation is unavailable')
        return row.id
      },
      async read(actor) {
        const [row] = await db.execute(sql`SELECT library FROM public.query_playground_library WHERE actor = ${actor}`)
        return row ? row.library as PresetLibrary : { presets: [], groups: [] }
      },
      update(actor, change) {
        return db.transaction(async tx => {
          await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
          await tx.execute(sql`INSERT INTO public.query_playground_library (actor) VALUES (${actor}) ON CONFLICT DO NOTHING`)
          const [row] = await tx.execute(sql`SELECT library FROM public.query_playground_library WHERE actor = ${actor} FOR UPDATE`)
          const next = change(row!.library as PresetLibrary)
          await tx.execute(sql`UPDATE public.query_playground_library SET library = ${JSON.stringify(next)}::jsonb WHERE actor = ${actor}`)
          return next
        })
      },
    },
    content: {
      version: versionReader(schema, orm, options.onQuery),
      read: (context, execute) => {
        const { observe } = context
        const start = observe ? performance.now() : 0
        let statements = 0, dispatchMs = 0
        const pending = db.transaction(async transaction => {
          observe?.('transaction.enter', 'acquired', performance.now() - start)
          if (context.signal?.aborted || Date.now() >= context.deadline) {
            throw new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.')
          }
          const executor = observeQueries(transaction, options.onQuery)
          const tx: Executor = !observe ? executor : {
            async execute(query) {
              const dispatched = performance.now()
              statements++
              try { return await executor.execute(query) }
              finally { dispatchMs += performance.now() - dispatched }
            },
          }
          const setup = observe ? performance.now() : 0
          await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
          await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`)
          await tx.execute(sql`SET LOCAL pg_trgm.word_similarity_threshold = '0.42'`)
          observe?.('transaction.setup', 'completed', performance.now() - setup)
          const locale = observe ? performance.now() : 0
          const state = await postgresLocalization(tx, models).read()
          observe?.('locale', state.initialized ? 'initialized' : 'unavailable', performance.now() - locale)
          if (!state.initialized) throw new ContentError(503, 'INTERNAL_ERROR', 'The application project has not been initialized.')
          return execute(postgresContentSession(tx, schema, context, state))
        }, { isolationLevel: 'repeatable read', readOnly: true })
        if (!observe) return pending
        const finish = (outcome: string) => {
          observe('driver.dispatch', 'settled', dispatchMs, statements)
          observe('transaction', outcome, performance.now() - start)
        }
        return pending.then(value => { finish('committed'); return value }, error => { finish('failed'); throw error })
      },
    },
    search: postgresSearch(schema, callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery)),
      { isolationLevel: 'repeatable read', readOnly: true })),
    editorialFeed: input => safeOperation('read editorial feed', () => db.transaction(async transaction => {
      input.signal?.throwIfAborted()
      const executor = observeQueries(transaction, options.onQuery)
      await executor.execute(sql`SET LOCAL statement_timeout = '2s'`)
      const state = await postgresLocalization(executor, models).read()
      if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before using the editorial feed.')
      return readEditorialFeed(executor, schema.models, state.locales.map(locale => locale.code), state.defaultLocale, input)
    }, { readOnly: true })),
    async transaction<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T> {
      try {
        return await db.transaction(async transaction => {
          const build = (tx: Database): DatabaseTransaction => {
            const executor = observeQueries(tx, options.onQuery)
            const scoped: DatabaseTransaction = {
              ...makeOperations(executor, models, operation => operation(executor), events => outbox
                ? outbox.append(query => executor.execute(query), events)
                : Promise.resolve()),
              receipts: postgresReceipts(executor),
              workflows: postgresWorkflows(query => executor.execute(query), inactiveDelivery),
              accessControl: postgresAccessControl(tx),
              tags: postgresTags(executor, models, options.receiptScope),
              redirects: postgresRedirects(executor, redirectNamespace),
              ...(jobs ? { jobs: postgresJobs(query => executor.execute(query), callback => callback(query => executor.execute(query))) } : {}),
              importExportArtifacts: postgresImportExportArtifacts(executor, terminalExecution),
              publicationSchedules: postgresPublicationSchedules(query => executor.execute(query)),
              contentReleases: postgresContentReleases(query => executor.execute(query)),
              ...(outbox ? { outbox: {
                source: outbox.source,
                read: async deadline => {
                  const setting = firstRow(await executor.execute(sql`SELECT current_setting('statement_timeout') AS value`))?.value
                  if (typeof setting !== 'string') throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL statement timeout configuration is unavailable.')
                  const bounded: Executor = {
                    async execute(query) {
                      const remaining = Math.max(1, deadline - Date.now())
                      await executor.execute(sql`SELECT set_config('statement_timeout', CASE
                        WHEN ${setting} = '0' THEN ${remaining}::text || 'ms'
                        ELSE LEAST(CEIL(EXTRACT(EPOCH FROM ${setting}::interval) * 1000)::integer, ${remaining})::text || 'ms'
                      END, true)`)
                      const result = await executor.execute(query)
                      await executor.execute(sql`SELECT set_config('statement_timeout', ${setting}, true)`)
                      return result
                    },
                  }
                  const state = await postgresLocalization(bounded, models).read()
                  if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before reading public content.')
                  return postgresContentSession(bounded, schema, { deadline }, state)
                },
                appendCustom: (event, handlers) => outbox.appendCustom(query => executor.execute(query), event, handlers),
                append: events => outbox.append(query => executor.execute(query), events),
              } } : {}),
              savepoint: operation => tx.transaction(savepoint => operation(build(savepoint))),
            }
            bindOwnerStores(logical, scoped, tx)
            return scoped
          }
          return callback(build(transaction))
        }, { isolationLevel: 'read committed' })
      } catch (error) {
        if (error instanceof Error && !('code' in error)) throw error
        throw databaseError(error, 'transaction')
      }
    },
    async close() {
      try { await orm.close() }
      catch (error) { throw databaseError(error, 'close connection') }
    },
  }
  bindOwnerStores(logical, adapter, db)
  return adapter
}

function observeQueries(executor: Executor, onQuery?: () => void): Executor {
  if (!onQuery) return executor
  return { execute(query) { onQuery(); return executor.execute(query) } }
}

function makeOperations(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, atomic: RunAtomic,
  appendOutbox: (events: readonly OutboxEvent[]) => Promise<void> = () => Promise.resolve(),
  readWindow: RunAtomic = operation => operation(executor)): DatabaseConnectionContext {
  const localization = postgresLocalization(executor, models)
  return {
    ...postgresDocuments(executor, models, atomic, localization, {
      localization: tx => postgresLocalization(tx, models),
      media: (tx, readData) => postgresMedia(tx, models, readData, tagPredicate, tx === executor ? readWindow : operation => operation(tx), activeReleasePins),
      lockAssignments, removeRankings, removeLocaleRanking, commentCounts, purgeComments, releaseUsesRevision,
      validateAssignments: validateAssignmentsAfterMove,
      validatePaths: validatePostgresPaths,
    }),
    hierarchy: postgresHierarchy(executor, models, atomic),
    ordering: postgresOrderable(executor, models, callback => atomic(transaction => callback(transaction, appendOutbox))),
    localization,
    notifications: postgresNotifications(executor, activeUser),
    comments: postgresComments(executor),
  }
}

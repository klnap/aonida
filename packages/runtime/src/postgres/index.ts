import { postgresOutbox } from '../../../modules/native/content/postgres/outbox.js'
import type { PostgresOutboxOptions } from '../../../modules/native/content/postgres/outbox.js'
export type { PostgresOutboxOptions } from '../../../modules/native/content/postgres/outbox.js'
import type { PresetLibrary } from '@aonida/runtime'
import { postgresComments } from '../../../modules/native/notifications/postgres/comments.js'
import { postgresNotifications } from '../../../modules/native/notifications/postgres/notifications.js'
import { postgresTransferArtifacts } from '../../../modules/native/transfer/postgres/transfer-artifacts.js'
import { postgresAccessControl } from '../../../modules/native/iam/postgres/access-control.js'
import { postgresSearch } from '../../../modules/native/content/postgres/search.js'
import { postgresJobs } from '../../../modules/native/jobs/postgres/jobs.js'
import { postgresPublicationSchedules } from '../../../modules/native/content/publication/postgres/publication-schedules.js'
import { postgresContentReleases } from '../../../modules/native/content/publication/postgres/content-releases.js'
import { postgresRedirects } from '../../../modules/native/redirects/postgres/redirects.js'
export { postgresPublicSearchMatches } from '../../../modules/native/content/postgres/search.js'
export type { PublicSearchMatchesInput } from '../../../modules/native/content/postgres/search.js'
export { preparePostgresSearch, backfillPostgresSearch } from '../../../modules/native/content/postgres/search-provisioning.js'
export type { PostgresSearchProvisioning, SearchBackfillProgress } from '../../../modules/native/content/postgres/search-provisioning.js'
import { createOrm, databaseOf, sql } from './orm/index.js'
import { readMigrationStatus } from './migrations.js'
/** Base class for application migrations created with `db:generate` or written by hand. */
export { Migration } from '@mikro-orm/migrations'
export { migrate, diffSchema, createMigration, MigrationHistoryError } from './migrations.js'
export type { MigrateOptions, MigrateResult, SchemaDiffOptions, CreateMigrationOptions } from './migrations.js'
import type { Database, Executor } from './orm/index.js'
import { ContentError } from '../../../modules/native/content/public/types.js'
import { OperationError } from '../errors.js'
import { postgresContentSession } from '../../../modules/native/content/postgres/content.js'
import { postgresHierarchy } from '../../../modules/native/taxonomy/postgres/hierarchy.js'
import { postgresOrderable } from '../../../modules/native/ordering/postgres/orderable.js'
import type { CompiledSchema, DatabaseAdapter, DatabaseAdapterConfig, DatabaseCapabilities, DatabaseConnectionContext, DatabaseTransaction, OutboxEvent } from '../database/index.js'
import { compilePostgresSchema } from './schema.js'
import type { PostgresModelSchema } from './schema.js'
import { postgresDocuments, readEditorialFeed } from '../../../modules/native/content/postgres/documents.js'
import { postgresLocalization } from '../../../modules/native/localization/postgres/localization.js'
import { databaseError, firstRow, safeOperation } from './result.js'

export interface PostgresOptions {
  readonly url: string
  readonly outbox?: PostgresOutboxOptions
  /** The application's migration folder (frozen `meta/_journal.json` history plus `orm/` migrations). Only used to report migration status; the adapter never applies migrations. */
  readonly migrations?: { readonly folder: string }
  readonly maxConnections?: number
  readonly connectTimeoutSeconds?: number
  /** Optional query-count hook. Receives no SQL text or parameters. */
  readonly onQuery?: () => void
}

export function postgresDatabase(options: PostgresOptions): DatabaseAdapterConfig {
  if (!options.url.trim()) throw new OperationError('DATABASE_ADAPTER_ERROR', 'PostgreSQL connection URL cannot be empty.')
  if (options.maxConnections !== undefined && (!Number.isInteger(options.maxConnections) || options.maxConnections < 1)) throw new OperationError('DATABASE_ADAPTER_ERROR', 'maxConnections must be a positive integer.')
  if (options.connectTimeoutSeconds !== undefined && (!Number.isFinite(options.connectTimeoutSeconds) || options.connectTimeoutSeconds <= 0)) throw new OperationError('DATABASE_ADAPTER_ERROR', 'connectTimeoutSeconds must be a positive number.')
  return {
    id: 'postgres',
    async initialize(schema) {
      const physical = compilePostgresSchema(schema)
      const orm = await createOrm({ url: options.url, ...(options.maxConnections !== undefined ? { maxConnections: options.maxConnections } : {}), ...(options.connectTimeoutSeconds !== undefined ? { connectTimeoutSeconds: options.connectTimeoutSeconds } : {}) })
      return createAdapter(options, schema, physical, orm)
    },
  }
}

export { postgresDatabase as postgres }
export { compilePostgresSchema }

type RunAtomic = <T>(callback: (executor: Executor) => Promise<T>) => Promise<T>

function createAdapter(options: PostgresOptions, logical: CompiledSchema, schema: ReturnType<typeof compilePostgresSchema>, orm: import('./orm/index.js').MikroORM): DatabaseAdapter {
  const db = databaseOf(orm.em)
  const outbox = options.outbox && postgresOutbox(query => db.execute(query), options.outbox)
  const jobs = postgresJobs(query => db.execute(query), callback => db.transaction(transaction => callback(query => transaction.execute(query))))
  const models = new Map(schema.models.map(entry => [entry.model.id, entry]))
  const capabilities: DatabaseCapabilities = {
    transactions: true,
    documentIdentity: true,
    localizedDocuments: schema.models.some(entry => entry.localized !== undefined),
    singletonConstraints: true,
  }
  const localization = postgresLocalization(observeQueries(db, options.onQuery), models)
  const documents = makeOperations(observeQueries(db, options.onQuery), models, callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery))))
  const hierarchy = postgresHierarchy(observeQueries(db, options.onQuery), models, callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery))))
  const ordering = postgresOrderable(observeQueries(db, options.onQuery), models,
    callback => db.transaction(transaction => callback(observeQueries(transaction, options.onQuery), events => outbox
      ? outbox.append(query => transaction.execute(query), events)
      : Promise.resolve())), outbox?.source)
  const redirects = postgresRedirects(observeQueries(db, options.onQuery))
  return {
    id: 'postgres',
    capabilities,
    accessControl: postgresAccessControl(db),
    transferArtifacts: postgresTransferArtifacts(db),
    documents,
    hierarchy,
    ordering,
    redirects,
    localization,
    ...(outbox ? { outbox: { process: outbox.process, prune: outbox.prune, status: outbox.status, failures: outbox.failures, retry: outbox.retry } } : {}),
    jobs,
    publicationSchedules: postgresPublicationSchedules(query => db.execute(query)),
    contentReleases: postgresContentReleases(query => db.execute(query)),
    operations: {
      async ping() {
        await safeOperation('check database availability', () => db.transaction(async tx => {
          await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
          await tx.execute(sql`SELECT 1`)
        }))
      },
      migrationStatus: () => readMigrationStatus(db, options.migrations?.folder),
    },
    queryPresets: {
      async installation() {
        const [row] = await db.execute(sql`SELECT id FROM query_playground_installation`)
        if (typeof row?.id !== 'string') throw new Error('Query Playground installation is unavailable')
        return row.id
      },
      async read(actor) {
        const [row] = await db.execute(sql`SELECT library FROM query_playground_library WHERE actor = ${actor}`)
        return row ? row.library as PresetLibrary : { presets: [], groups: [] }
      },
      update(actor, change) {
        return db.transaction(async tx => {
          await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
          await tx.execute(sql`INSERT INTO query_playground_library (actor) VALUES (${actor}) ON CONFLICT DO NOTHING`)
          const [row] = await tx.execute(sql`SELECT library FROM query_playground_library WHERE actor = ${actor} FOR UPDATE`)
          const next = change(row!.library as PresetLibrary)
          await tx.execute(sql`UPDATE query_playground_library SET library = ${JSON.stringify(next)}::jsonb WHERE actor = ${actor}`)
          return next
        })
      },
    },
    content: {
      read: (context, execute) => db.transaction(async transaction => {
        if (context.signal?.aborted || Date.now() >= context.deadline) {
          throw new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.')
        }
        const tx = observeQueries(transaction, options.onQuery)
        await tx.execute(sql`SET LOCAL statement_timeout = '2s'`)
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`)
        await tx.execute(sql`SET LOCAL pg_trgm.word_similarity_threshold = '0.42'`)
        const state = await postgresLocalization(tx, models).read()
        if (!state.initialized) throw new ContentError(503, 'INTERNAL_ERROR', 'The CMS project has not been initialized.')
        return execute(postgresContentSession(tx, schema, context, state))
      }, { isolationLevel: 'repeatable read', readOnly: true }),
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
            return {
              ...makeOperations(executor, models, operation => operation(executor), events => outbox
                ? outbox.append(query => executor.execute(query), events)
                : Promise.resolve()),
              accessControl: postgresAccessControl(tx),
              redirects: postgresRedirects(executor),
              ...(jobs ? { jobs: postgresJobs(query => executor.execute(query), callback => callback(query => executor.execute(query))) } : {}),
              transferArtifacts: postgresTransferArtifacts(executor),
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
                append: events => outbox.append(query => executor.execute(query), events),
              } } : {}),
              savepoint: operation => tx.transaction(savepoint => operation(build(savepoint))),
            }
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
}

function observeQueries(executor: Executor, onQuery?: () => void): Executor {
  if (!onQuery) return executor
  return { execute(query) { onQuery(); return executor.execute(query) } }
}

function makeOperations(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, atomic: RunAtomic,
  appendOutbox: (events: readonly OutboxEvent[]) => Promise<void> = () => Promise.resolve()): DatabaseConnectionContext {
  const localization = postgresLocalization(executor, models)
  return {
    ...postgresDocuments(executor, models, atomic, localization),
    hierarchy: postgresHierarchy(executor, models, atomic),
    ordering: postgresOrderable(executor, models, callback => atomic(transaction => callback(transaction, appendOutbox))),
    localization,
    notifications: postgresNotifications(executor),
    comments: postgresComments(executor),
  }
}

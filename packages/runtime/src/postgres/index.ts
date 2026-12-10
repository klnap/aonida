import { includesMissingLocale } from '../operations/query.js'
import { filterConditionSql } from './filter-condition.js'
import { postgresOutbox } from './outbox.js'
import type { PostgresOutboxOptions } from './outbox.js'
export type { PostgresOutboxOptions } from './outbox.js'
import type { PresetLibrary } from '@aonida/runtime'
import { postgresComments } from './comments.js'
import { postgresNotifications } from './notifications.js'
import { postgresTransferArtifacts } from './transfer-artifacts.js'
import { postgresMedia } from './media.js'
import { postgresAccessControl } from './access-control.js'
import { postgresSearch } from './search.js'
import { postgresJobs } from './jobs.js'
import { postgresPublicationSchedules } from './publication-schedules.js'
import { postgresContentReleases } from './content-releases.js'
import { postgresRedirects } from './redirects.js'
export { postgresPublicSearchMatches } from './search.js'
export type { PublicSearchMatchesInput } from './search.js'
export { preparePostgresSearch, backfillPostgresSearch } from './search-provisioning.js'
export type { PostgresSearchProvisioning, SearchBackfillProgress } from './search-provisioning.js'
import { createOrm, databaseOf, sql } from './orm/index.js'
import { readMigrationStatus } from './migrations.js'
/** Base class for application migrations created with `db:generate` or written by hand. */
export { Migration } from '@mikro-orm/migrations'
export { migrate, diffSchema, createMigration, MigrationHistoryError } from './migrations.js'
export type { MigrateOptions, MigrateResult, SchemaDiffOptions, CreateMigrationOptions } from './migrations.js'
import type { Database, Executor, SQL } from './orm/index.js'
import { ContentError } from '../content/types.js'
import { OperationError } from '../errors.js'
import { canonicalLocaleCode, effectiveModelLocales, prepareContentLocale } from '../localization.js'
import { createArrayItemId, createBlockInstanceId, isDocumentId } from '../identity.js'
import { postgresContentSession } from './content.js'
import { postgresHierarchy, validateAssignmentsAfterMove, validatePostgresPaths } from './hierarchy.js'
import { postgresOrderable } from './orderable.js'
import { editorialFeedMaxLimit, editorialFeedModes } from '@aonida/runtime/database'
import type {
  CompiledField,
  CompiledSchema,
  DatabaseAdapter,
  MigrationStatus,
  StoredTrashEntry,
  DatabaseAdapterConfig,
  DatabaseCapabilities,
  DatabaseConnectionContext,
  DatabaseOperations,
  DatabasePredicate,
  DatabasePredicateCondition,
  DatabaseSort,
  DatabaseTransaction,
  DatabaseValue,
  DocumentData,
  DocumentReference,
  JsonValue,
  LocalizedDocumentReference,
  StoredDocument,
  StoredLocalizedDocument,
  StoredDocumentResult,
  StoredOperationRecord,
  OperationRecordQuery,
  EditorialFeedEntry,
  EditorialFeedQuery,
} from '@aonida/runtime/database'
import { compilePostgresSchema } from './schema.js'
import type { PhysicalColumn, PhysicalRelation, PhysicalTable, PostgresModelSchema } from './schema.js'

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
type OrderingAtomic = <T>(callback: (executor: Executor, appendOutbox: (events: readonly import('@aonida/runtime/database').OutboxEvent[]) => Promise<void>) => Promise<T>) => Promise<T>
type Scope = 'document' | 'localized'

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
  const localization = makeLocalization(observeQueries(db, options.onQuery), models)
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
        const state = await makeLocalization(tx, models).read()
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
      const state = await makeLocalization(executor, models).read()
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
                  const state = await makeLocalization(bounded, models).read()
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

const localizationLockKey = 'tbd-cms/project-localization'

function makeLocalization(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>): import('@aonida/runtime/database').LocalizationDatabaseOperations {
  const storedLocaleQueries: SQL[] = []
  const persistedDocumentQueries: SQL[] = []
  const usageQueries: ((locale: string) => SQL)[] = []
  const modelUsageQueries = new Map<string, ((locale: string) => { readonly category: 'working-content' | 'published-content' | 'revision-history' | 'editorial-comments' | 'media-associations'; readonly query: SQL })[]>()
  for (const model of models.values()) {
    const modelQueries = modelUsageQueries.get(model.model.id) ?? []
    persistedDocumentQueries.push(sql`SELECT id FROM ${sql.identifier(model.document.name)} LIMIT 1`)
    if (model.localized) {
      persistedDocumentQueries.push(sql`SELECT id FROM ${sql.identifier(model.localized.name)} LIMIT 1`)
      storedLocaleQueries.push(sql`SELECT locale FROM ${sql.identifier(model.localized.name)}`)
      usageQueries.push(locale => sql`SELECT 1 FROM ${sql.identifier(model.localized!.name)} WHERE locale = ${locale} LIMIT 1`)
      modelQueries.push(locale => ({ category: 'working-content', query: sql`SELECT 1 FROM ${sql.identifier(model.localized!.name)} WHERE locale = ${locale} LIMIT 1` }))
    }
    if (model.publishedLocalized) {
      persistedDocumentQueries.push(sql`SELECT id FROM ${sql.identifier(model.publishedLocalized.name)} LIMIT 1`)
      storedLocaleQueries.push(sql`SELECT locale FROM ${sql.identifier(model.publishedLocalized.name)}`)
      usageQueries.push(locale => sql`SELECT 1 FROM ${sql.identifier(model.publishedLocalized!.name)} WHERE locale = ${locale} LIMIT 1`)
      modelQueries.push(locale => ({ category: 'published-content', query: sql`SELECT 1 FROM ${sql.identifier(model.publishedLocalized!.name)} WHERE locale = ${locale} LIMIT 1` }))
    }
    if (model.publishedDocument) persistedDocumentQueries.push(sql`SELECT id FROM ${sql.identifier(model.publishedDocument.name)} LIMIT 1`)
    if (model.revisionTable) {
      storedLocaleQueries.push(sql`SELECT locale FROM ${sql.identifier(model.revisionTable)} WHERE locale IS NOT NULL`)
      usageQueries.push(locale => sql`SELECT 1 FROM ${sql.identifier(model.revisionTable!)} WHERE locale = ${locale} LIMIT 1`)
      modelQueries.push(locale => ({ category: 'revision-history', query: sql`SELECT 1 FROM ${sql.identifier(model.revisionTable!)} WHERE locale = ${locale} LIMIT 1` }))
    }
    modelQueries.push(locale => ({ category: 'editorial-comments', query: sql`SELECT 1 FROM editorial_comment_threads WHERE model = ${model.model.id} AND anchor ->> 'locale' = ${locale} LIMIT 1` }))
    if ([...models.values()].some(entry => entry.model.upload)) modelQueries.push(locale => ({ category: 'media-associations', query: sql`SELECT 1 FROM media_references WHERE owner_model = ${model.model.id} AND locale = ${locale} LIMIT 1` }))
    modelUsageQueries.set(model.model.id, modelQueries)
  }
  if ([...models.values()].some(model => model.model.upload)) {
    storedLocaleQueries.push(sql`SELECT locale FROM media_references WHERE locale <> ''`)
    usageQueries.push(locale => sql`SELECT 1 FROM media_references WHERE locale = ${locale} LIMIT 1`)
  }
  storedLocaleQueries.push(sql`SELECT anchor ->> 'locale' AS locale FROM editorial_comment_threads WHERE jsonb_typeof(anchor) = 'object' AND anchor ? 'locale'`)
  usageQueries.push(locale => sql`SELECT 1 FROM editorial_comment_threads WHERE anchor ->> 'locale' = ${locale} LIMIT 1`)

  return {
    async read() {
      return localizationOperation('read project localization settings', async () => {
        const row = firstRow(await executor.execute(sql`
          SELECT settings.project_name, settings.default_locale, settings.initialized_at, settings.default_scheduling_time_zone,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'label', label, 'direction', direction, 'flag', flag) ORDER BY code)
              FROM cms_content_locales), '[]'::jsonb) AS locales,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('model', selected.model, 'locales', selected.locales) ORDER BY selected.model)
              FROM (SELECT model, jsonb_agg(locale ORDER BY locale) AS locales FROM cms_model_locale_policies GROUP BY model) selected), '[]'::jsonb) AS model_locale_selections
          FROM (VALUES (1::smallint)) singleton(id)
          LEFT JOIN cms_project_settings settings ON settings.id = singleton.id
        `))
        if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', 'Project localization state could not be read.')
        const locales = parseLocaleRows(row.locales)
        const initialized = typeof row.default_locale === 'string'
        if (!initialized && (row.project_name != null || row.initialized_at != null || locales.length > 0)) {
          throw new OperationError('DATABASE_MIGRATION_ERROR', 'The locale registry contains partial project initialization state. Preserve its locale identities and repair cms_project_settings before opening first-run setup.')
        }
        if (initialized && (!locales.length || typeof row.project_name !== 'string' || !locales.some(locale => locale.code === row.default_locale))) {
          throw new OperationError('DATABASE_MIGRATION_ERROR', 'Project localization state is incomplete. Preserve the existing locale data and repair cms_project_settings before starting the CMS.')
        }
        return {
          initialized,
          ...(typeof row.project_name === 'string' ? { projectName: row.project_name } : {}),
          ...(typeof row.default_locale === 'string' ? { defaultLocale: row.default_locale } : {}),
          ...(row.initialized_at ? { initializedAt: timestampValue(row.initialized_at) } : {}),
          ...(typeof row.default_scheduling_time_zone === 'string' ? { defaultSchedulingTimeZone: row.default_scheduling_time_zone } : {}),
          locales,
          modelLocaleSelections: parseModelLocaleSelections(row.model_locale_selections, new Set(locales.map(locale => locale.code))),
        }
      })
    },
    async lockLocale(code, exclusive) {
      assertCanonicalLocaleIdentity(code)
      await localizationOperation('lock project locale', async () => {
        const key = `${localizationLockKey}/locale/${code}`
        const result = exclusive
          ? await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
          : await executor.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`)
        void result
      })
    },
    async lockConfiguration(exclusive) {
      await localizationOperation('lock project localization configuration', async () => {
        const result = exclusive
          ? await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${localizationLockKey}, 0))`)
          : await executor.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${localizationLockKey}, 0))`)
        void result
      })
    },
    async setDefaultSchedulingTimeZone(timeZone) {
      await localizationOperation('update project scheduling time zone', async () => {
        await executor.execute(sql`UPDATE cms_project_settings SET default_scheduling_time_zone = ${timeZone} WHERE id = 1`)
      })
      const state = await this.read()
      return state
    },
    async lockModelLocalePolicy(model, exclusive) {
      if (!model || model.trim() !== model) throw new OperationError('INVALID_LOCALIZATION', 'Model locale policy requires a stable model identifier.')
      await localizationOperation('lock model locale policy', async () => {
        const key = `${localizationLockKey}/model/${model}`
        const result = exclusive
          ? await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
          : await executor.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`)
        void result
      })
    },
    async findUnregisteredStoredLocale(registeredCodes) {
      return localizationOperation('inspect stored locale identities', async () => {
        if (!storedLocaleQueries.length) return undefined
        const union = sql.join(storedLocaleQueries.map(query => sql`(${query})`), sql` UNION ALL `)
        const allowed = JSON.stringify(registeredCodes)
        const row = firstRow(await executor.execute(sql`SELECT stored.locale FROM (${union}) stored
          WHERE stored.locale IS NOT NULL AND stored.locale <> ''
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${allowed}::jsonb) allowed(code) WHERE allowed.code = stored.locale)
          LIMIT 1`))
        return typeof row?.locale === 'string' ? row.locale : undefined
      })
    },
    async hasPersistedDocuments() {
      return localizationOperation('detect an uninitialized legacy project', async () => {
        if (!persistedDocumentQueries.length) return false
        const union = sql.join(persistedDocumentQueries.map(query => sql`(${query})`), sql` UNION ALL `)
        return rowsOf(await executor.execute(sql`SELECT 1 FROM (${union}) persisted LIMIT 1`)).length > 0
      })
    },
    async isLocaleInUse(code) {
      assertCanonicalLocaleIdentity(code)
      return localizationOperation('check locale usage', async () => {
        for (const query of usageQueries) {
          const rows = rowsOf(await executor.execute(query(code)))
          if (rows.length) return true
        }
        return false
      })
    },
    async findModelLocalePolicyUsing(code) {
      assertCanonicalLocaleIdentity(code)
      return localizationOperation('check model locale policy dependencies', async () => {
        const row = firstRow(await executor.execute(sql`SELECT model FROM cms_model_locale_policies WHERE locale = ${code} ORDER BY model LIMIT 1`))
        return typeof row?.model === 'string' ? row.model : undefined
      })
    },
    async findModelLocaleUsage(model, locale) {
      assertCanonicalLocaleIdentity(locale)
      return localizationOperation('check model locale usage', async () => {
        for (const inspect of modelUsageQueries.get(model) ?? []) {
          const result = inspect(locale)
          if (rowsOf(await executor.execute(result.query)).length) return result.category
        }
        return undefined
      })
    },
    async setModelLocaleSelection(model, locales) {
      await localizationOperation('set model locale policy', async () => {
        if (!model || model.trim() !== model || locales.length === 0) throw new OperationError('INVALID_LOCALIZATION', 'Selected model locale policies require a model identifier and at least one locale.')
        const unique = new Set(locales)
        if (unique.size !== locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Selected model locale policies cannot contain duplicate locales.')
        for (const locale of locales) assertCanonicalLocaleIdentity(locale)
        await executor.execute(sql`DELETE FROM cms_model_locale_policies WHERE model = ${model}`)
        for (const locale of locales) await executor.execute(sql`INSERT INTO cms_model_locale_policies (model, locale) VALUES (${model}, ${locale})`)
      })
    },
    async resetModelLocaleSelection(model) {
      await localizationOperation('reset model locale policy', () => executor.execute(sql`DELETE FROM cms_model_locale_policies WHERE model = ${model}`))
    },
    async initialize(input) {
      await localizationOperation('initialize project localization', async () => {
        const locales = input.locales.map(validatePersistedContentLocale)
        const codes = new Set(locales.map(locale => locale.code))
        assertCanonicalLocaleIdentity(input.defaultLocale)
        if (!locales.length || codes.size !== locales.length || !codes.has(input.defaultLocale)) {
          throw new OperationError('INVALID_LOCALIZATION', 'Project initialization requires unique canonical locales and a registered default locale.')
        }
        for (const locale of locales) {
          await executor.execute(sql`INSERT INTO cms_content_locales (code, label, direction, flag) VALUES (${locale.code}, ${locale.label}, ${locale.direction}, ${locale.flag ?? null})`)
        }
        await executor.execute(sql`INSERT INTO cms_project_settings (id, project_name, default_locale, initialized_at)
          VALUES (1, ${input.projectName}, ${input.defaultLocale}, clock_timestamp())`)
      })
    },
    async register(locale) {
      locale = validatePersistedContentLocale(locale)
      await localizationOperation('register locale', () => executor.execute(sql`INSERT INTO cms_content_locales (code, label, direction, flag)
        VALUES (${locale.code}, ${locale.label}, ${locale.direction}, ${locale.flag ?? null})`))
    },
    async update(locale) {
      locale = validatePersistedContentLocale(locale)
      await localizationOperation('update locale metadata', () => executor.execute(sql`UPDATE cms_content_locales SET label = ${locale.label}, direction = ${locale.direction}, flag = ${locale.flag ?? null}
        WHERE code = ${locale.code}`))
    },
    async setDefault(code) {
      assertCanonicalLocaleIdentity(code)
      await localizationOperation('change default locale', () => executor.execute(sql`UPDATE cms_project_settings SET default_locale = ${code} WHERE id = 1`))
    },
    async delete(code) {
      assertCanonicalLocaleIdentity(code)
      await localizationOperation('delete locale', () => executor.execute(sql`DELETE FROM cms_content_locales WHERE code = ${code}`))
    },
  }
}

function assertCanonicalLocaleIdentity(code: unknown): asserts code is string {
  const canonical = canonicalLocaleCode(code)
  if (canonical !== code) throw new OperationError('INVALID_LOCALIZATION', `Locale identity "${String(code)}" is not canonical; use "${canonical}".`)
}

function validatePersistedContentLocale(locale: import('@aonida/runtime/database').ContentLocale): import('@aonida/runtime/database').ContentLocale {
  assertCanonicalLocaleIdentity(locale.code)
  return prepareContentLocale(locale)
}

function parseLocaleRows(value: unknown): import('@aonida/runtime/database').ContentLocale[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value
  if (!Array.isArray(parsed)) throw new OperationError('DATABASE_MIGRATION_ERROR', 'cms_content_locales returned an invalid locale registry representation.')
  const canonicalCodes = new Set<string>()
  return parsed.map(item => {
    const row = typeof item === 'object' && item !== null ? item as Record<string, unknown> : {}
    if (typeof row.code !== 'string' || typeof row.label !== 'string' || row.direction !== 'ltr' && row.direction !== 'rtl') {
      throw new OperationError('DATABASE_MIGRATION_ERROR', 'A registered locale has invalid persisted metadata.')
    }
    let canonical: string
    try { canonical = canonicalLocaleCode(row.code) }
    catch { throw new OperationError('DATABASE_MIGRATION_ERROR', `Persisted locale identity "${row.code}" is not a supported canonical language tag; preserve it and resolve the compatibility issue before starting the CMS.`) }
    if (canonical !== row.code || canonicalCodes.has(canonical)) {
      throw new OperationError('DATABASE_MIGRATION_ERROR', `Persisted locale identity "${row.code}" is noncanonical or collides with another canonical locale identity; do not rewrite it automatically.`)
    }
    canonicalCodes.add(canonical)
    return { code: row.code, label: row.label, direction: row.direction, ...(typeof row.flag === 'string' ? { flag: row.flag } : {}) }
  })
}

function parseModelLocaleSelections(value: unknown, registered: ReadonlySet<string>): import('@aonida/runtime/database').PersistedModelLocaleSelection[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value
  if (!Array.isArray(parsed)) throw new OperationError('DATABASE_MIGRATION_ERROR', 'cms_model_locale_policies returned an invalid policy representation.')
  const models = new Set<string>()
  return parsed.map(item => {
    const row = isRecord(item) ? item : {}
    if (typeof row.model !== 'string' || !row.model || row.model.trim() !== row.model || models.has(row.model) || !Array.isArray(row.locales) || row.locales.length === 0) {
      throw new OperationError('DATABASE_MIGRATION_ERROR', 'A persisted model locale policy is empty, duplicated or malformed; preserve the policy rows and repair them before starting the CMS.')
    }
    models.add(row.model)
    const locales = row.locales.map(locale => {
      if (typeof locale !== 'string') throw new OperationError('DATABASE_MIGRATION_ERROR', `Model locale policy "${row.model}" contains a non-string locale identity.`)
      try {
        const canonical = canonicalLocaleCode(locale)
        if (canonical !== locale || !registered.has(locale)) throw new RangeError()
      } catch {
        throw new OperationError('DATABASE_MIGRATION_ERROR', `Model locale policy "${row.model}" references unregistered or noncanonical locale "${locale}"; preserve content and configuration and repair the mismatch before starting the CMS.`)
      }
      return locale
    })
    if (new Set(locales).size !== locales.length) throw new OperationError('DATABASE_MIGRATION_ERROR', `Model locale policy "${row.model}" contains duplicate locale identities.`)
    return { model: row.model, locales }
  })
}

async function localizationOperation<T>(action: string, operation: () => PromiseLike<T>): Promise<T> {
  try { return await operation() }
  catch (error) {
    const code = errorCode(error)
    if (code === '23505') throw new OperationError('DUPLICATE_LOCALE', 'A locale with this canonical language code is already registered.', { cause: error })
    if (['42P01', '42703', '42883'].includes(code ?? '')) {
      throw new OperationError('DATABASE_MIGRATION_ERROR', `The PostgreSQL locale registry schema is missing a required structure while attempting to ${action}; apply the application migrations before starting the CMS.`, { cause: error })
    }
    throw error
  }
}

function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  if (typeof error.code === 'string') return error.code
  return isRecord(error.cause) && typeof error.cause.code === 'string' ? error.cause.code : undefined
}

function trashRecordPredicateSql(predicate: DatabasePredicate, model: PostgresModelSchema): SQL {
  const localized = containsLocalizedPredicate(predicate)
  const expression = trashRecordPredicateExpression(predicate, model)
  if (!localized) return expression
  if (!model.localized) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized record conditions require localized storage.')
  return sql`EXISTS (SELECT 1 FROM ${sql.identifier(model.localized.name)} localized_candidate WHERE localized_candidate.parent_id = candidate.id AND ${expression})`
}

function containsLocalizedPredicate(predicate: DatabasePredicate): boolean {
  return 'predicates' in predicate ? predicate.predicates.some(containsLocalizedPredicate) : predicate.localized
}

function trashRecordPredicateExpression(predicate: DatabasePredicate, model: PostgresModelSchema): SQL {
  if ('predicates' in predicate) {
    if (!predicate.predicates.length) throw new OperationError('DATABASE_OPERATION_ERROR', 'Empty record authorization predicate.')
    return sql`(${sql.join(predicate.predicates.map(child => trashRecordPredicateExpression(child, model)), sql.raw(predicate.kind === 'and' ? ' AND ' : ' OR '))})`
  }
  const fieldPath = predicate.path.join('.')
  const table = predicate.localized ? model.localized : model.document
  if (!table) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized record conditions require localized storage.')
  const column = !predicate.localized && predicate.path.length === 1 && predicate.path[0] === 'id'
    ? 'id'
    : !predicate.localized && predicate.path.length === 1 && predicate.path[0] === 'createdAt'
      ? 'created_at'
      : !predicate.localized && predicate.path.length === 1 && predicate.path[0] === 'updatedAt'
        ? 'updated_at'
        : table.columns.find(candidate => candidate.fieldPath?.join('.') === fieldPath)?.name
  if (!column) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization field "${fieldPath}".`)
  return filterConditionSql(sql`${sql.identifier(predicate.localized ? 'localized_candidate' : 'candidate')}.${sql.identifier(column)}`, predicate.operator, predicate.value)
}

function makeOperations(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, atomic: RunAtomic,
  appendOutbox: (events: readonly import('@aonida/runtime/database').OutboxEvent[]) => Promise<void> = () => Promise.resolve()): DatabaseConnectionContext {
  const localization = makeLocalization(executor, models)
  const media = [...models.values()].some(entry => entry.model.upload) ? postgresMedia(executor, models, extractData) : undefined
  return {
    hierarchy: postgresHierarchy(executor, models, atomic),
    ordering: postgresOrderable(executor, models, callback => atomic(transaction => callback(transaction, appendOutbox))),
    localization,
    notifications: postgresNotifications(executor),
    ...(media ? { media: media.operations } : {}),
    comments: postgresComments(executor),
    integrity: {
      async lock(input, exclusive) {
        // Keep the lock namespace consistent with other running versions.
        const key = `tbd-content-integrity/${input.model}/${input.id}`
        const query = exclusive
          ? sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired`
          : sql`SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${key}, 0)) AS acquired`
        if (!firstRow(await executor.execute(query))?.acquired) {
          throw new OperationError('REFERENCE_BUSY', 'A related document operation is in progress. Review the current state and try again.')
        }
      },
      async pageIds(input) {
        const model = getModel(models, input.model)
        const after = input.after ? sql`AND p.id > ${input.after}` : sql``
        const rows = rowsOf(await executor.execute(sql`SELECT p.id FROM ${sql.identifier(model.document.name)} p
          WHERE ${input.includeTrash ? sql`TRUE` : activeContent(input.model, sql`p.id`)} ${after} ORDER BY p.id LIMIT ${input.limit}`))
        return rows.map(row => String(row.id))
      },
      async listTrash(input) {
        const conditions: SQL[] = [sql`TRUE`]
        if (input.model) conditions.push(sql`model = ${input.model}`)
        if (input.id) conditions.push(sql`document_id = ${input.id}`)
        for (const access of input.recordWhereByModel ?? []) {
          if (access.deny) {
            conditions.push(sql`model <> ${access.model}`)
            continue
          }
          if (!access.where) continue
          const source = models.get(access.model)
          if (!source) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization model "${access.model}".`)
          conditions.push(sql`(model <> ${access.model} OR EXISTS (
            SELECT 1 FROM ${sql.identifier(source.document.name)} candidate
            WHERE candidate.id = content_trash.document_id AND ${trashRecordPredicateSql(access.where, source)}))`)
        }
        if (input.query) {
          const term = input.query
          const matches = [sql`strpos(lower(document_id), lower(${term})) > 0`]
          for (const source of models.values()) {
            if (source.model.upload || source.model.singleton || input.model && input.model !== source.model.id) continue
            const field = source.model.fields.find(candidate => ['title', 'name', 'label'].includes(candidate.name) && candidate.dataType === 'string' && candidate.trackChanges)
            const table = field?.localized ? source.localized : source.document
            const column = table?.columns.find(candidate => candidate.fieldPath?.length === 1 && candidate.fieldPath[0] === field?.name)
            if (!table || !column) continue
            matches.push(sql`(content_trash.model = ${source.model.id} AND EXISTS (
              SELECT 1 FROM ${sql.identifier(table.name)} candidate
              WHERE candidate.${sql.identifier(field?.localized ? 'parent_id' : 'id')} = content_trash.document_id
              AND strpos(lower(candidate.${sql.identifier(column.name)}), lower(${term})) > 0))`)
          }
          conditions.push(sql`(${sql.join(matches, sql` OR `)})`)
        }
        const where = sql.join(conditions, sql` AND `)
        const rows = rowsOf(await executor.execute(sql`SELECT model, document_id, trashed_at, actor_id FROM content_trash
          WHERE ${where} ORDER BY trashed_at DESC, model, document_id LIMIT ${input.limit} OFFSET ${input.offset}`))
        const count = firstRow(await executor.execute(sql`SELECT count(*)::int AS total FROM content_trash WHERE ${where}`))
        const entries: StoredTrashEntry[] = rows.map(row => ({
          model: String(row.model), id: String(row.document_id), trashedAt: timestampValue(row.trashed_at),
          ...(typeof row.actor_id === 'string' ? { actorId: row.actor_id } : {}),
        }))
        return { entries, total: Number(count?.total ?? 0) }
      },
      async markTrash(input) {
        await executor.execute(sql`INSERT INTO content_trash (model, document_id, trashed_at, actor_id)
          VALUES (${input.model}, ${input.id}, ${input.trashedAt}, ${input.actorId ?? null})`)
      },
      async clearTrash(input) {
        await executor.execute(sql`DELETE FROM content_trash WHERE model = ${input.model} AND document_id = ${input.id}`)
      },
      permanentDeletion: {
        async wasDeleted(input) {
          return !!firstRow(await executor.execute(sql`SELECT 1 FROM operation_logs
            WHERE resource_type = 'document' AND resource_model = ${input.model} AND resource_id = ${input.id}
              AND action = 'content.purge' LIMIT 1`))
        },
        async ownedHistory(input) {
          const model = getModel(models, input.model)
          const revisions = model.revisionTable ? sql`SELECT count(*)::int FROM ${sql.identifier(model.revisionTable)}
            WHERE document_id = ${input.id}` : sql`SELECT 0`
          const checkpoints = model.revisionTable ? sql`SELECT count(*)::int FROM (
            SELECT DISTINCT ON (log.resource_id) log.changes FROM operation_logs log
            JOIN ${sql.identifier(model.revisionTable)} revision ON revision.id = log.resource_id
            WHERE revision.document_id = ${input.id} AND log.resource_type = 'revision-checkpoint'
              AND log.resource_model = ${input.model} AND log.action = 'revision.checkpoint'
            ORDER BY log.resource_id, log.created_at DESC, log.id DESC
          ) latest WHERE jsonb_typeof(latest.changes -> 0 -> 'name') = 'string'` : sql`SELECT 0`
          const row = firstRow(await executor.execute(sql`SELECT (${revisions}) AS revisions, (${checkpoints}) AS checkpoints,
            (SELECT count(*)::int FROM editorial_comment_threads WHERE model = ${input.model} AND document_id = ${input.id}) AS threads,
            (SELECT count(*)::int FROM editorial_comments c JOIN editorial_comment_threads t ON t.id = c.thread_id
              WHERE t.model = ${input.model} AND t.document_id = ${input.id}) AS comments`))
          if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', 'Could not count document-owned history.')
          return { revisions: Number(row.revisions), checkpoints: Number(row.checkpoints), threads: Number(row.threads), comments: Number(row.comments) }
        },
        async revisionPage(input) {
          const table = getModel(models, input.model).revisionTable
          if (!table) return []
          const after = input.after ? sql`AND id > ${input.after}` : sql``
          const exclude = input.excludeDocument ? sql`AND document_id <> ${input.excludeDocument}` : sql``
          const result = await executor.execute(sql`SELECT * FROM ${sql.identifier(table)} WHERE TRUE ${after} ${exclude}
            ORDER BY id LIMIT ${input.limit}`)
          return rowsOf(result).map(row => revisionRow({ ...row, model: input.model }))
        },
        async removeEditorialData(input) {
          const table = getModel(models, input.model).revisionTable
          // Keep operation evidence. Redact the deleted document's editorial payloads and revision pointers.
          await executor.execute(sql`UPDATE operation_logs SET changes = '[]'::jsonb, revision_references = ARRAY[]::text[]
            WHERE resource_model = ${input.model} AND resource_id = ${input.id}
              AND resource_type IN ('document', 'translation-review')`)
          if (table) {
            const revisionIds = sql`SELECT id FROM ${sql.identifier(table)} WHERE document_id = ${input.id}`
            await executor.execute(sql`UPDATE operation_logs SET changes = '[]'::jsonb, revision_references = ARRAY[]::text[]
              WHERE resource_model = ${input.model} AND resource_type = 'revision-checkpoint' AND resource_id IN (${revisionIds})`)
            // Other activity rows can retain their own payloads, with deleted revision IDs removed.
            await executor.execute(sql`UPDATE operation_logs log SET revision_references = ARRAY(
              SELECT item.id FROM unnest(log.revision_references) WITH ORDINALITY AS item(id, position)
              WHERE item.id NOT IN (${revisionIds}) ORDER BY item.position)
              WHERE log.revision_references && ARRAY(${revisionIds})`)
          }
          await executor.execute(sql`DELETE FROM editorial_comment_threads WHERE model = ${input.model} AND document_id = ${input.id}`)
          if (media) await executor.execute(sql`DELETE FROM media_references WHERE owner_model = ${input.model} AND owner_id = ${input.id}`)
        },
      },
      async readTrashed(input) {
        const model = getModel(models, input.model)
        const [record] = await readLifecycleStage(executor, model, [input.id], 'draft', 'trash')
        return record?.document ? { id: record.id, working: record.document, locales: [...record.locales].map(([locale, working]) => ({ locale, working })) } : null
      },
    },
    async createDocument(input) {
      return safeOperation('create document', () => atomic(async transaction => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const row = await insertDocument(transaction, models, model, model.document, 'document', input.id, undefined, undefined, input.data)
        return storedDocument(transaction, input.model, model, model.document, row)
      }))
    },
    async getDocument(input) {
      return safeOperation('read document', async () => {
        assertTypeId(input.id, 'doc')
        const model = stageModel(getModel(models, input.model), input.stage)
        const row = firstRow(await executor.execute(sql`SELECT p.* FROM ${sql.identifier(model.document.name)} p WHERE p.id = ${input.id} AND ${activeContent(input.model, sql`p.id`)} LIMIT 1`))
        return row ? storedDocument(executor, input.model, model, model.document, row) : null
      })
    },
    async lockDocument(input) {
      await safeOperation('lock document for authorization', async () => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        await executor.execute(sql`SELECT id FROM ${sql.identifier(model.document.name)} WHERE id = ${input.id} FOR UPDATE`)
      })
    },
    async updateDocument(input) {
      return safeOperation('update document', () => atomic(async transaction => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const row = await updateDocument(transaction, models, model, model.document, 'document', input.id, undefined, input.data)
        return storedDocument(transaction, input.model, model, model.document, row)
      }))
    },
    async createLocalizedDocument(input) {
      return safeOperation('create localized document', () => atomic(async transaction => {
        assertTypeId(input.id, 'loc')
        assertTypeId(input.parentId, 'doc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        const registry = makeLocalization(transaction, models)
        await assertLocaleAllowed(registry, model.model, input.locale)
        const row = await insertDocument(transaction, models, model, table, 'localized', input.id, input.parentId, input.locale, input.data)
        return storedLocalized(transaction, input.model, model, table, row)
      }))
    },
    async getLocalizedDocument(input) {
      return safeOperation('read localized document', async () => {
        assertTypeId(input.id, 'loc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        assertModelLocaleAllowed(model.model, await localization.read(), input.locale)
        const row = await selectLocalized(executor, table, input.id, input.locale)
        return row ? storedLocalized(executor, input.model, model, table, row) : null
      })
    },
    async updateLocalizedDocument(input) {
      return safeOperation('update localized document', () => atomic(async transaction => {
        assertTypeId(input.id, 'loc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        const registry = makeLocalization(transaction, models)
        await assertLocaleAllowed(registry, model.model, input.locale)
        const row = await updateDocument(transaction, models, model, table, 'localized', input.id, input.locale, input.data)
        return storedLocalized(transaction, input.model, model, table, row)
      }))
    },
    async getDocumentWithLocale(input) {
      return safeOperation('read localized document', async () => {
        assertTypeId(input.id, 'doc')
        const model = stageModel(getModel(models, input.model), input.stage)
        const table = getLocalizedTable(model)
        assertModelLocaleAllowed(model.model, await localization.read(), input.locale)
        return readDocumentWithLocale(executor, model, input.id, input.locale)
      })
    },
    async getSingleton(input) {
      return safeOperation('read singleton', async () => {
        const model = stageModel(getModel(models, input.model), input.stage)
        if (!model.model.singleton) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" is not a singleton.`)
        if (model.localized) {
          const locale = input.locale
          if (!locale) throw new OperationError('DATABASE_OPERATION_ERROR', `Singleton "${input.model}" requires a locale.`)
          assertModelLocaleAllowed(model.model, await localization.read(), locale)
          const row = firstRow(await executor.execute(singletonSelect(model, true, locale)))
          if (!row) return null
          const parent = asRow(row.parent_row)
          const localized = row.locale_row === null ? undefined : asRow(row.locale_row)
          return await storedResult(executor, input.model, model, parent, localized)
        }
        if (input.locale !== undefined) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" does not use localization.`)
        const row = firstRow(await executor.execute(singletonSelect(model, false)))
        if (!row) return null
        return { document: await storedDocument(executor, input.model, model, model.document, asRow(row.parent_row)) }
      })
    },
    async findDocuments(input) {
      return safeOperation('find documents', async () => {
        const model = getModel(models, input.model)
        const state = await localization.read()
        if (model.localized) {
          if (!input.locale) throw new OperationError('DATABASE_OPERATION_ERROR', `Collection "${input.model}" requires a locale.`)
          assertModelLocaleAllowed(model.model, state, input.locale)
        }
        return findDocuments(executor, models, effectiveModelLocales(model.model, state), input)
      })
    },
    async getTranslationCounts(input) {
      return safeOperation('read translation counts', async () => {
        const model = stageModel(getModel(models, input.model), input.stage)
        const table = getLocalizedTable(model)
        const state = await localization.read()
        const locales = effectiveModelLocales(model.model, state)
        if (input.ids.length === 0 || locales.length === 0) return []
        for (const id of input.ids) assertTypeId(id, 'doc')
        const parentIds = sql.join(input.ids.map(id => sql`${id}`), sql`, `)
        const activeLocales = sql.join(locales.map(locale => sql`${locale}`), sql`, `)
        const result = await executor.execute(sql`SELECT ${sql.identifier('parent_id')}, count(*)::int AS translation_count FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('parent_id')} IN (${parentIds}) AND ${sql.identifier('locale')} IN (${activeLocales}) AND ${activeContent(input.model, sql`parent_id`)} GROUP BY ${sql.identifier('parent_id')}`)
        return rowsOf(result).map(row => ({ id: String(row.parent_id), count: Number(row.translation_count) }))
      })
    },
    async getTranslations(input) {
      return safeOperation('read translations', async () => {
        assertTypeId(input.id, 'doc')
        const model = stageModel(getModel(models, input.model), input.stage)
        const table = getLocalizedTable(model)
        const state = await localization.read()
        const locales = effectiveModelLocales(model.model, state)
        if (locales.length === 0) return { id: input.id, locales: [] }
        const activeLocales = sql.join(locales.map(locale => sql`${locale}`), sql`, `)
        const result = await executor.execute(sql`SELECT ${sql.identifier('locale')}, ${sql.identifier('id')} FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('parent_id')} = ${input.id} AND ${sql.identifier('locale')} IN (${activeLocales}) AND ${activeContent(input.model, sql`parent_id`)} ORDER BY ${sql.identifier('locale')}`)
        return { id: input.id, locales: rowsOf(result).map(row => ({ locale: String(row.locale), localeId: String(row.id) })) }
      })
    },
    async getLifecycleSnapshots(input) {
      return safeOperation('read lifecycle metadata', async () => {
        const model = getModel(models, input.model)
        for (const id of input.ids) assertTypeId(id, 'doc')
        const ids = [...new Set(input.ids)]
        if (ids.length === 0) return []
        const mode = input.includeTrash ? 'all' : 'active'
        const working = await readLifecycleStage(executor, model, ids, 'draft', mode)
        const published = model.publishedDocument ? await readLifecycleStage(executor, model, ids, 'published', mode) : []
        const byId = new Map<string, { working?: LifecycleStageSnapshot; published?: LifecycleStageSnapshot }>()
        for (const item of working) byId.set(item.id, { working: item })
        for (const item of published) {
          const current = byId.get(item.id) ?? {}
          byId.set(item.id, { ...current, published: item })
        }
        return [...byId].map(([id, state]) => ({
          id,
          ...(state.working?.trashed ? { trashed: true } : {}),
          ...(state.working?.document ? { working: state.working.document } : {}),
          ...(state.published?.document ? { published: state.published.document } : {}),
          locales: [...new Set([...(state.working?.locales.keys() ?? []), ...(state.published?.locales.keys() ?? [])])].sort().map(locale => ({
            locale,
            ...(state.working?.locales.get(locale) ? { working: state.working.locales.get(locale)! } : {}),
            ...(state.published?.locales.get(locale) ? { published: state.published.locales.get(locale)! } : {}),
          })),
        }))
      })
    },
    async deleteDocument(input) {
      return safeOperation('delete document', () => atomic(async transaction => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const result = await transaction.execute(sql`DELETE FROM ${sql.identifier(model.document.name)} WHERE ${sql.identifier('id')} = ${input.id} RETURNING ${sql.identifier('id')}`)
        const deleted = rowsOf(result).length > 0
        if (deleted && model.model.orderable) await transaction.execute(sql`WITH removed AS (
            DELETE FROM cms_ordering_positions WHERE model = ${input.model} AND document_id = ${input.id}
            RETURNING model, source, context_id, locale
          ) UPDATE cms_ordering_scope_versions v SET version = v.version + 1
            FROM (SELECT DISTINCT model, source, context_id, locale FROM removed) r
            WHERE v.model = r.model AND v.source = r.source AND v.context_id = r.context_id AND v.locale = r.locale`)
        if (deleted && [...models.values()].some(entry => entry.model.orderable)) {
          await transaction.execute(sql`DELETE FROM cms_ordering_positions p USING cms_ordering_sources s
            WHERE s.context_model = ${input.model} AND p.model = s.model AND p.source = s.source AND p.context_id = ${input.id}`)
          await transaction.execute(sql`DELETE FROM cms_ordering_scope_versions v USING cms_ordering_sources s
            WHERE s.context_model = ${input.model} AND v.model = s.model AND v.source = s.source AND v.context_id = ${input.id}`)
          await transaction.execute(sql`DELETE FROM cms_ordering_rankings r USING cms_ordering_sources s
            WHERE s.context_model = ${input.model} AND r.model = s.model AND r.source = s.source AND r.context_id = ${input.id}`)
        }
        return deleted
      }))
    },
    async deleteLocalizedDocument(input) {
      return safeOperation('delete localized document', () => atomic(async transaction => {
        assertTypeId(input.parentId, 'doc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        const registry = makeLocalization(transaction, models)
        await registry.lockLocale(input.locale, false)
        await assertLocale(registry, input.locale)
        const result = await transaction.execute(sql`DELETE FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('parent_id')} = ${input.parentId} AND ${sql.identifier('locale')} = ${input.locale} RETURNING ${sql.identifier('id')}`)
        const deleted = rowsOf(result).length > 0
        if (deleted && model.model.orderable) await transaction.execute(sql`WITH removed AS (
            DELETE FROM cms_ordering_positions p USING cms_ordering_rankings r
            WHERE p.model = ${input.model} AND p.document_id = ${input.parentId} AND p.locale = ${input.locale}
              AND r.model = p.model AND r.source = p.source AND r.context_id = p.context_id AND r.mode = 'per-locale'
            RETURNING p.model, p.source, p.context_id, p.locale
          ) UPDATE cms_ordering_scope_versions v SET version = v.version + 1
            FROM (SELECT DISTINCT model, source, context_id, locale FROM removed) r
            WHERE v.model = r.model AND v.source = r.source AND v.context_id = r.context_id AND v.locale = r.locale`)
        return deleted
      }))
    },
    async lockLifecycleDocument(input) {
      return safeOperation('lock lifecycle document', async () => {
        const model = getModel(models, input.model)
        if (!model.model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Publishing is not enabled for model "${input.model}".`)
        const row = firstRow(await executor.execute(sql`SELECT ${sql.identifier('version')} FROM ${sql.identifier(model.document.name)} WHERE ${sql.identifier('id')} = ${input.id} AND ${activeContent(input.model, sql`id`)} FOR UPDATE`))
        if (!row) throw new OperationError('OPERATION_NOT_FOUND', `Document "${input.id}" does not exist in model "${input.model}".`)
        return Number(row.version)
      })
    },
    async advanceLifecycleVersion(input) {
      return safeOperation('advance lifecycle version', async () => {
        const model = getModel(models, input.model)
        const row = firstRow(await executor.execute(sql`UPDATE ${sql.identifier(model.document.name)} SET ${sql.identifier('version')} = ${sql.identifier('version')} + 1 WHERE ${sql.identifier('id')} = ${input.id} AND ${sql.identifier('version')} = ${input.expectedVersion} RETURNING ${sql.identifier('version')}`))
        if (!row) throw new OperationError('CONCURRENCY_CONFLICT', `Document "${input.id}" has changed since version ${input.expectedVersion}.`)
        return Number(row.version)
      })
    },
    async writePublishedState(input) {
      return safeOperation('write published state', () => atomic(async transaction => {
        const model = getModel(models, input.model)
        if (!model.publishedDocument) throw new OperationError('PUBLISHING_DISABLED', `Publishing is not enabled for model "${input.model}".`)
        const registry = makeLocalization(transaction, models)
        if (model.localized) {
          await registry.lockConfiguration(false)
          await registry.lockModelLocalePolicy(model.model.id, false)
        }
        assertTypeId(input.id, 'doc')
        const published = stageModel(model, 'published')
        const existing = await selectOne(transaction, published.document, input.id)
        if (!existing || input.includeShared || model.model.localization === 'none') {
          if (existing) await updateDocument(transaction, models, published, published.document, 'document', input.id, undefined, input.shared)
          else await insertDocument(transaction, models, published, published.document, 'document', input.id, undefined, undefined, input.shared)
          await transaction.execute(sql`UPDATE ${sql.identifier(published.document.name)} SET ${sql.identifier('published_at')} = ${input.publishedAt} WHERE ${sql.identifier('id')} = ${input.id}`)
        }
        if (input.locale) {
          const locale = input.locale
          await assertLocaleAllowed(registry, model.model, locale)
          if (!input.localeId || !input.localized) throw new OperationError('DATABASE_OPERATION_ERROR', 'Localized publication requires the working locale ID and values.')
          const current = firstRow(await transaction.execute(sql`SELECT * FROM ${sql.identifier(published.localized!.name)} WHERE ${sql.identifier('parent_id')} = ${input.id} AND ${sql.identifier('locale')} = ${locale} LIMIT 1`))
          if (current) await updateDocument(transaction, models, published, published.localized!, 'localized', String(current.id), locale, input.localized)
          else await insertDocument(transaction, models, published, published.localized!, 'localized', input.localeId, input.id, locale, input.localized)
          await transaction.execute(sql`UPDATE ${sql.identifier(published.localized!.name)} SET ${sql.identifier('published_at')} = ${input.publishedAt} WHERE ${sql.identifier('parent_id')} = ${input.id} AND ${sql.identifier('locale')} = ${locale}`)
        }
      }))
    },
    async deletePublishedLocale(input) {
      return safeOperation('delete published state', () => atomic(async transaction => {
        const model = getModel(models, input.model)
        if (!model.publishedDocument) throw new OperationError('PUBLISHING_DISABLED', `Publishing is not enabled for model "${input.model}".`)
        if (!input.locale || !model.publishedLocalized) {
          const result = await transaction.execute(sql`DELETE FROM ${sql.identifier(model.publishedDocument.name)} WHERE ${sql.identifier('id')} = ${input.id} RETURNING ${sql.identifier('id')}`)
          return rowsOf(result).length > 0
        }
        const registry = makeLocalization(transaction, models)
        await registry.lockLocale(input.locale, false)
        await assertLocale(registry, input.locale)
        const result = await transaction.execute(sql`DELETE FROM ${sql.identifier(model.publishedLocalized.name)} WHERE ${sql.identifier('parent_id')} = ${input.id} AND ${sql.identifier('locale')} = ${input.locale} RETURNING ${sql.identifier('id')}`)
        const hasLocales = firstRow(await transaction.execute(sql`SELECT 1 FROM ${sql.identifier(model.publishedLocalized.name)} WHERE ${sql.identifier('parent_id')} = ${input.id} LIMIT 1`))
        if (!hasLocales) await transaction.execute(sql`DELETE FROM ${sql.identifier(model.publishedDocument.name)} WHERE ${sql.identifier('id')} = ${input.id}`)
        return rowsOf(result).length > 0
      }))
    },
    async listPublishedLocales(input) {
      return safeOperation('list published locales', async () => {
        const model = getModel(models, input.model)
        if (!model.publishedDocument) return []
        if (!model.publishedLocalized) return firstRow(await selectOne(executor, model.publishedDocument, input.id)) ? [''] : []
        const result = await executor.execute(sql`SELECT ${sql.identifier('locale')} FROM ${sql.identifier(model.publishedLocalized.name)} WHERE ${sql.identifier('parent_id')} = ${input.id} ORDER BY ${sql.identifier('locale')}`)
        return rowsOf(result).map(row => String(row.locale))
      })
    },
    async insertRevision(input) {
      return safeOperation('write revision', () => atomic(async transaction => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) throw new OperationError('PUBLISHING_DISABLED', `Revisions are not enabled for model "${input.model}".`)
        if (input.locale) await assertLocaleAllowed(makeLocalization(transaction, models), model.model, input.locale)
        await transaction.execute(sql`INSERT INTO ${sql.identifier(model.revisionTable)} (${sql.identifier('id')}, ${sql.identifier('document_id')}, ${sql.identifier('scope')}, ${sql.identifier('locale')}, ${sql.identifier('operation')}, ${sql.identifier('operation_id')}, ${sql.identifier('version')}, ${sql.identifier('snapshot')}, ${sql.identifier('created_at')}) VALUES (${input.id}, ${input.documentId}, ${input.scope}, ${input.locale ?? null}, ${input.operation}, ${input.operationId ?? null}, ${input.version}, ${JSON.stringify(input.snapshot)}, ${input.createdAt})`)
        const transactionMedia = [...models.values()].some(entry => entry.model.upload) ? postgresMedia(transaction, models, extractData) : undefined
        await transactionMedia?.insertRevision(input)
      }))
    },
    async listRevisions(input) {
      return safeOperation('list revisions', async () => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) throw new OperationError('PUBLISHING_DISABLED', `Revisions are not enabled for model "${input.model}".`)
        const predicates: SQL[] = [sql`${sql.identifier('document_id')} = ${input.id}`]
        if (input.locale !== undefined && input.scope === undefined) predicates.push(sql`(${sql.identifier('locale')} = ${input.locale} OR ${sql.identifier('scope')} = 'shared')`)
        else if (input.locale !== undefined && input.scope !== 'shared') predicates.push(sql`${sql.identifier('locale')} = ${input.locale}`)
        if (input.scope !== undefined) predicates.push(sql`${sql.identifier('scope')} = ${input.scope}`)
        if (input.operationId !== undefined) predicates.push(sql`${sql.identifier('operation_id')} = ${input.operationId}`)
        const where = sql.join(predicates, sql` AND `)
        const count = firstRow(await executor.execute(sql`SELECT count(*)::int AS total FROM ${sql.identifier(model.revisionTable)} WHERE ${where}`))
        const selection = input.includeSnapshot ? sql`*` : sql`id, document_id, scope, locale, operation, operation_id, version, created_at`
        const result = await executor.execute(sql`SELECT ${selection} FROM ${sql.identifier(model.revisionTable)} WHERE ${where} ORDER BY ${sql.identifier('created_at')} DESC, ${sql.identifier('id')} DESC LIMIT ${input.limit} OFFSET ${input.offset}`)
        return { docs: rowsOf(result).map(row => input.includeSnapshot ? revisionRow({ ...row, model: input.model }) : revisionMetadata({ ...row, model: input.model })), totalDocs: Number(count?.total ?? 0) }
      })
    },
    async getRevision(input) {
      return safeOperation('read revision', async () => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) throw new OperationError('PUBLISHING_DISABLED', `Revisions are not enabled for model "${input.model}".`)
        const row = firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(model.revisionTable)} WHERE ${sql.identifier('document_id')} = ${input.id} AND ${sql.identifier('id')} = ${input.revisionId} LIMIT 1`))
        return row ? revisionRow({ ...row, model: input.model }) : null
      })
    },
    async deleteRevisions(input) {
      return safeOperation('delete revisions', async () => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) return
        await executor.execute(sql`DELETE FROM ${sql.identifier(model.revisionTable)} WHERE ${sql.identifier('document_id')} = ${input.id}`)
        await media?.deleteRevisions(input)
      })
    },
    async insertOperationRecord(record: StoredOperationRecord) {
      return safeOperation('write operation history', async () => {
        await executor.execute(sql`INSERT INTO ${sql.identifier('operation_logs')} (
          ${sql.identifier('id')}, ${sql.identifier('operation_id')}, ${sql.identifier('correlation_id')},
          ${sql.identifier('action')}, ${sql.identifier('actor_type')}, ${sql.identifier('actor_id')},
          ${sql.identifier('source')}, ${sql.identifier('resource_type')}, ${sql.identifier('resource_model')},
          ${sql.identifier('resource_id')}, ${sql.identifier('locale')}, ${sql.identifier('scope')},
          ${sql.identifier('version_before')}, ${sql.identifier('version_after')}, ${sql.identifier('changed_fields')},
          ${sql.identifier('changes')}, ${sql.identifier('revision_references')}, ${sql.identifier('created_at')}
        ) VALUES (
          ${record.id}, ${record.operationId}, ${record.correlationId ?? record.operationId},
          ${record.action}, ${record.actorType}, ${record.actorId ?? null}, ${record.source},
          ${record.resourceType}, ${record.resourceModel ?? null}, ${record.resourceId}, ${record.locale ?? null},
          ${record.scope ?? null}, ${record.versionBefore ?? null}, ${record.versionAfter ?? null},
          ${textArray(record.changedFields)}, ${JSON.stringify(record.changes)}::jsonb, ${textArray(record.revisionReferences)}, ${record.createdAt}
        ) ON CONFLICT DO NOTHING`)
      })
    },
    async listOperationRecords(input: OperationRecordQuery) {
      return safeOperation('list operation history', async () => {
        const predicates: SQL[] = [sql`TRUE`]
        if (input.operationId) predicates.push(sql`${sql.identifier('operation_id')} = ${input.operationId}`)
        if (input.operationIds?.length) predicates.push(sql`${sql.identifier('operation_id')} IN (${sql.join(input.operationIds.map(id => sql`${id}`), sql`, `)})`)
        if (input.latestForResourceIds?.length) predicates.push(sql`${sql.identifier('resource_id')} IN (${sql.join(input.latestForResourceIds.map(id => sql`${id}`), sql`, `)})`)
        if (input.resourceType) predicates.push(sql`${sql.identifier('resource_type')} = ${input.resourceType}`)
        if (input.resourceModel) predicates.push(sql`${sql.identifier('resource_model')} = ${input.resourceModel}`)
        if (input.resourceId) predicates.push(sql`${sql.identifier('resource_id')} = ${input.resourceId}`)
        if (input.locale) predicates.push(sql`${sql.identifier('locale')} = ${input.locale}`)
        if (input.shared !== undefined) predicates.push(input.shared ? sql`${sql.identifier('changes')} @> ${JSON.stringify([{ scope: { shared: true } }])}::jsonb` : sql`${sql.identifier('changes')} @> ${JSON.stringify([{ scope: { shared: false } }])}::jsonb`)
        if (input.action) predicates.push(sql`${sql.identifier('action')} = ${input.action}`)
        if (input.changedField) predicates.push(sql`${input.changedField} = ANY(${sql.identifier('changed_fields')})`)
        if (input.fieldIdentity?.length) {
          const segments = input.fieldIdentity.map((segment, index) => {
            const property = segment.startsWith('@') ? 'id' : 'name'
            const value = property === 'id' ? segment.slice(1) : segment
            return sql`change.value -> 'path' -> ${index}::int ->> ${property} = ${value}`
          })
          const scope = input.shared === undefined ? [] : [sql`change.value -> 'scope' -> 'shared' = ${JSON.stringify(input.shared)}::jsonb`]
          predicates.push(sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${sql.identifier('changes')}) AS change(value) WHERE ${sql.join([...segments, ...scope], sql` AND `)})`)
        }
        if (input.from) predicates.push(sql`${sql.identifier('created_at')} >= ${input.from}`)
        if (input.to) predicates.push(sql`${sql.identifier('created_at')} < ${input.to}`)
        const where = sql.join(predicates, sql` AND `)
        if (input.latestForResourceIds?.length) {
          const latest = rowsOf(await executor.execute(sql`
            SELECT DISTINCT ON (resource_id) * FROM ${sql.identifier('operation_logs')} WHERE ${where}
            ORDER BY resource_id, created_at DESC, id DESC
          `))
          return { docs: latest.map(operationRow), totalDocs: latest.length }
        }
        const count = firstRow(await executor.execute(sql`SELECT count(*)::int AS total FROM ${sql.identifier('operation_logs')} WHERE ${where}`))
        const rows = await executor.execute(sql`SELECT * FROM ${sql.identifier('operation_logs')} WHERE ${where} ORDER BY ${sql.identifier('created_at')} DESC, ${sql.identifier('id')} DESC LIMIT ${input.limit} OFFSET ${input.offset}`)
        return { docs: rowsOf(rows).map(operationRow), totalDocs: Number(count?.total ?? 0) }
      })
    },
    async getOperationRecord(input) {
      return safeOperation('read operation history', async () => {
        const predicates: SQL[] = [sql`${sql.identifier('id')} = ${input.id}`, sql`${sql.identifier('resource_type')} = ${input.resourceType}`, sql`${sql.identifier('resource_id')} = ${input.resourceId}`]
        if (input.resourceModel) predicates.push(sql`${sql.identifier('resource_model')} = ${input.resourceModel}`)
        const row = firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier('operation_logs')} WHERE ${sql.join(predicates, sql` AND `)} LIMIT 1`))
        return row ? operationRow(row) : null
      })
    },
  }
}

// A published value stays reserved for its document even after it changes in the draft.
async function assertIdentifiersAvailable(executor: Executor, model: PostgresModelSchema, id: string, data: DocumentData) {
  for (const field of model.model.fields) {
    if (field.type !== 'identifier' || !Object.hasOwn(data, field.name)) continue
    const value = data[field.name]
    if (typeof value !== 'string') continue
    const column = model.document.columns.find(candidate => candidate.fieldPath?.length === 1 && candidate.fieldPath[0] === field.name)
    if (!column) throw new OperationError('DATABASE_OPERATION_ERROR', `Missing storage for identifier "${model.model.id}.${field.name}".`)
    const key = JSON.stringify(['identifier', model.model.id, field.name, value])
    await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
    for (const table of [model.document, model.publishedDocument]) {
      if (!table) continue
      const duplicate = firstRow(await executor.execute(sql`SELECT 1 FROM ${sql.identifier(table.name)}
        WHERE ${sql.identifier(column.name)} = ${value} AND id <> ${id} LIMIT 1`))
      if (duplicate) throw new OperationError('UNIQUE_CONFLICT', `Identifier "${field.name}" is already used by another document in "${model.model.id}".`,
        { validation: { path: `document.${field.name}`, reason: 'duplicateIdentifier' } })
    }
  }
}

async function insertDocument(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, model: PostgresModelSchema, table: PhysicalTable, scope: Scope, id: string, parentId: string | undefined, locale: string | undefined, data: DocumentData): Promise<Record<string, unknown>> {
  if (scope === 'document') await assertIdentifiersAvailable(executor, getModel(models, model.model.id), id, data)
  const flattened = flattenDocumentData(model.model.fields, data, scope)
  const columns = table.columns.filter(column => column.fieldPath && flattened.values.has(pathKey(column.fieldPath)))
  const names = ['id', ...(parentId !== undefined ? ['parent_id'] : []), ...(locale !== undefined ? ['locale'] : []), ...columns.map(column => column.name)]
  const values: SQL[] = [sql`${id}`, ...(parentId !== undefined ? [sql`${parentId}`] : []), ...(locale !== undefined ? [sql`${locale}`] : [])]
  for (const column of columns) values.push(databaseParameter(flattened.values.get(pathKey(column.fieldPath!))!, column))
  const query = sql`INSERT INTO ${sql.identifier(table.name)} (${sql.join(names.map(name => sql.identifier(name)), sql`, `)}) VALUES (${sql.join(values, sql`, `)}) RETURNING *`
  const row = firstRow(await executor.execute(query))
  if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', `Insert into "${table.name}" returned no row.`)
  await writeRelations(executor, models, model, model.relations, table, id, locale, flattened.relations)
  if (model.model.path && flattened.values.has('slug')) await validatePostgresPaths(executor, models, model.model.id, locale, model.publishedDocument?.name === table.name || model.publishedLocalized?.name === table.name ? 'published' : 'draft')
  return row
}

async function updateDocument(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, model: PostgresModelSchema, table: PhysicalTable, scope: Scope, id: string, locale: string | undefined, data: DocumentData): Promise<Record<string, unknown>> {
  if (scope === 'document') await assertIdentifiersAvailable(executor, getModel(models, model.model.id), id, data)
  const flattened = flattenDocumentData(model.model.fields, data, scope)
  const columns = table.columns.filter(column => column.fieldPath && flattened.values.has(pathKey(column.fieldPath)))
  const relationChanges = [...flattened.relations.keys()]
  if (columns.length === 0 && relationChanges.length === 0) {
    const row = locale ? await selectLocalized(executor, table, id, locale) : await selectOne(executor, table, id)
    if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', `No document with id "${id}" exists in "${table.name}".`)
    return row
  }
  const values = columns.map(column => ({
    column: sql.identifier(column.name), value: databaseParameter(flattened.values.get(pathKey(column.fieldPath!))!, column),
  }))
  const assignments = values.map(({ column, value }) => sql`${column} = ${value}`)
  const changes = values.map(({ column, value }) => sql`${column} IS DISTINCT FROM ${value}`)
  for (const relation of model.relations) {
    const targets = relation.sourceTable === table.name ? flattened.relations.get(pathKey(relation.path)) : undefined
    if (targets) changes.push(sql`ARRAY(SELECT target_id FROM ${sql.identifier(relation.name)} WHERE source_id = ${id} ORDER BY position)
      IS DISTINCT FROM ${textArray(targets)}`)
  }
  assignments.push(sql`updated_at = CASE WHEN ${sql.join([sql`FALSE`, ...changes], sql` OR `)} THEN now() ELSE updated_at END`)
  let where = sql`${sql.identifier('id')} = ${id}`
  if (locale !== undefined) where = sql`${where} AND ${sql.identifier('locale')} = ${locale}`
  const query = sql`UPDATE ${sql.identifier(table.name)} SET ${sql.join(assignments, sql`, `)} WHERE ${where} RETURNING *`
  const row = firstRow(await executor.execute(query))
  if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', `No document with id "${id}" exists in "${table.name}".`)
  await writeRelations(executor, models, model, model.relations, table, id, locale, flattened.relations)
  if (model.model.path && flattened.values.has('slug')) await validatePostgresPaths(executor, models, model.model.id, locale, model.publishedDocument?.name === table.name || model.publishedLocalized?.name === table.name ? 'published' : 'draft')
  return row
}

async function writeRelations(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, model: PostgresModelSchema, relations: readonly PhysicalRelation[], sourceTable: PhysicalTable, sourceId: string, locale: string | undefined, values: ReadonlyMap<string, readonly string[]>): Promise<void> {
  for (const relation of relations) {
    if (relation.sourceTable !== sourceTable.name || !values.has(pathKey(relation.path))) continue
    const ids = values.get(pathKey(relation.path))!
    if (new Set(ids).size !== ids.length) throw new OperationError('DATABASE_OPERATION_ERROR', `Relationship "${relation.sourceModel}.${relation.field.path}" contains duplicate targets.`)
    if (relation.field.assignment === 'non-overlapping') {
      await executor.execute(sql`INSERT INTO cms_hierarchy_settings (model) VALUES (${relation.targetModel}) ON CONFLICT DO NOTHING`)
      await executor.execute(sql`SELECT model FROM cms_hierarchy_settings WHERE model = ${relation.targetModel} FOR SHARE`)
    }
    const table = sql.identifier(relation.name)
    await executor.execute(sql`DELETE FROM ${table} WHERE ${sql.identifier('source_id')} = ${sourceId}`)
    for (const [position, targetId] of ids.entries()) {
      await executor.execute(sql`INSERT INTO ${table} (${sql.identifier('source_id')}, ${sql.identifier('target_id')}, ${sql.identifier('position')}) VALUES (${sourceId}, ${targetId}, ${position})`)
    }
    if (relation.field.assignment === 'non-overlapping') {
      const stage = model.publishedDocument?.name === sourceTable.name || model.publishedLocalized?.name === sourceTable.name ? 'published' : 'draft'
      await validateAssignmentsAfterMove(executor, models, relation.targetModel, locale, stage)
    }
  }
}

function activeContent(model: string, id: SQL): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM content_trash AS trashed WHERE trashed.model = ${model} AND trashed.document_id = ${id})`
}

async function readEditorialFeed(executor: Executor, models: readonly PostgresModelSchema[], locales: readonly string[], defaultLocale: string | undefined, input: EditorialFeedQuery): Promise<readonly EditorialFeedEntry[]> {
  if (!editorialFeedModes.includes(input.mode) || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > editorialFeedMaxLimit ||
      input.locale !== undefined && !locales.includes(input.locale)) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid editorial feed scope or limit.')
  }
  const published = input.mode === 'published'
  const drafts = input.mode === 'drafts'
  const edited = input.mode === 'edited'
  const perspective = published ? 'published' : 'draft'
  const grants = new Map<string, EditorialFeedQuery['grants'][number] | null>()
  for (const grant of input.grants) {
    if (grant.perspective === perspective) grants.set(grant.model, grants.has(grant.model) ? null : grant)
  }
  const branches: SQL[] = []
  for (const model of models) {
    const grant = grants.get(model.model.id)
    if (!grant || model.model.upload ||
        grant.ids !== 'all' && (!Array.isArray(grant.ids) || !grant.ids.length || !grant.ids.every(isDocumentId))) continue
    const { document, localized, publishedDocument, publishedLocalized } = model
    if ((published || drafts) && !publishedDocument) continue
    if (drafts && grant.comparePublication !== true) continue
    if (localized ? grant.locales !== 'all' &&
        (!Array.isArray(grant.locales) || !grant.locales.every(locale => locales.includes(locale)))
      : grant.locales !== 'unlocalized') continue
    if (published && localized && !publishedLocalized) continue
    // The all-locales feed needs a deterministic, authorized title scope for a shared edit.
    if (edited && localized && input.locale === undefined && !defaultLocale) continue
    const allowedLocales = locales.filter(locale => (input.locale === undefined || input.locale === locale) &&
      (grant.locales === 'all' || Array.isArray(grant.locales) && grant.locales.includes(locale)))
    if (localized && !allowedLocales.length) continue
    const source = published && publishedDocument ? publishedDocument : document
    const variant = published ? publishedLocalized : localized
    const workingWithPublication = !published && grant.comparePublication === true && publishedDocument
    if (workingWithPublication && localized && !publishedLocalized) continue
    const publishedAlias = localized ? 'pl' : 'pp'
    const sharedChanged = workingWithPublication ? differencesBetweenStages(model, document, 'p', 'pp') : sql`FALSE`
    const localeChanged = workingWithPublication && localized ? differencesBetweenStages(model, localized, 'l', 'pl') : sql`FALSE`
    const status = published ? sql`'published'::text` : workingWithPublication
      ? sql`CASE WHEN ${sql.identifier(publishedAlias)}.id IS NULL THEN 'draft'
          WHEN ${sharedChanged} OR ${localeChanged} THEN 'modified' ELSE 'published' END` : sql`NULL::text`
    const workingTime = variant ? sql`GREATEST(p.updated_at, l.updated_at)` : sql`p.updated_at`
    const timestamp = published
      ? variant ? sql`GREATEST(p.published_at, l.published_at)` : sql`p.published_at`
      : drafts && variant
        ? sql`CASE WHEN pl.id IS NULL THEN ${workingTime}
            ELSE GREATEST(CASE WHEN ${sharedChanged} THEN p.updated_at END, CASE WHEN ${localeChanged} THEN l.updated_at END) END`
        : edited ? sql`activity.created_at`
          : workingTime
    const titleColumn = (variant?.columns.find(column => column.dataType === 'text' && column.fieldPath?.length === 1 && column.fieldPath[0] === grant.titleField)
      ?? source.columns.find(column => column.dataType === 'text' && column.fieldPath?.length === 1 && column.fieldPath[0] === grant.titleField))
    const titleSource = variant?.columns.some(column => column === titleColumn) ? 'l' : 'p'
    const titleValue = titleColumn && !model.model.singleton
      ? titleSource === 'l' && edited && variant && input.locale === undefined && defaultLocale
        ? sql`CASE WHEN activity.has_localized_change THEN l.${sql.identifier(titleColumn.name)} ELSE default_title.${sql.identifier(titleColumn.name)} END`
        : sql`${sql.identifier(titleSource)}.${sql.identifier(titleColumn.name)}`
      : sql`NULL::text`
    const title = titleColumn && !model.model.singleton ? sql`left(${titleValue}, 512)` : sql`NULL::text`
    const rowLocale = edited && variant
      ? input.locale !== undefined ? sql`l.locale` : sql`CASE WHEN activity.has_localized_change THEN activity.locale ELSE NULL::text END`
      : variant ? sql`l.locale` : sql`NULL::text`
    const rows = sql`SELECT ${model.model.id}::text AS model, p.id, ${rowLocale} AS locale,
        ${title} AS title, ${status} AS status, ${timestamp} AS occurred_at,
        ${variant ? sql`l.locale` : sql`NULL::text`} AS variant_locale,
        ${edited ? sql`activity.id::text` : sql`NULL::text`} AS activity_id,
        ${edited ? sql`activity.locale` : sql`NULL::text`} AS activity_locale,
        ${edited ? sql`activity.has_localized_change` : sql`FALSE`} AS activity_has_localized_change
      FROM ${sql.identifier(source.name)} p
      ${variant ? sql`JOIN ${sql.identifier(variant.name)} l ON l.parent_id = p.id AND l.locale = ANY(${textArray(allowedLocales)})` : sql``}
      ${edited && variant && input.locale === undefined && defaultLocale
        ? sql`LEFT JOIN ${sql.identifier(variant.name)} default_title ON default_title.parent_id = p.id AND default_title.locale = ${defaultLocale}` : sql``}
      ${workingWithPublication ? sql`LEFT JOIN ${sql.identifier(workingWithPublication.name)} pp ON pp.id = p.id` : sql``}
      ${workingWithPublication && variant && publishedLocalized
        ? sql`LEFT JOIN ${sql.identifier(publishedLocalized.name)} pl ON pl.parent_id = pp.id AND pl.locale = l.locale` : sql``}
      ${edited ? sql`JOIN LATERAL (
          SELECT log.id, log.locale, log.created_at,
            EXISTS (SELECT 1 FROM jsonb_array_elements(log.changes) AS change(value)
              WHERE change.value -> 'scope' ->> 'shared' = 'false') AS has_localized_change
          FROM operation_logs AS log
          WHERE log.resource_type = 'document' AND log.resource_model = ${model.model.id} AND log.resource_id = p.id
            AND cardinality(log.changed_fields) > 0
            AND log.action NOT IN ('content.publish', 'content.unpublish', 'content.delete', 'content.deleteLocale', 'content.trash', 'content.restoreTrash')
            ${variant ? sql`AND (log.locale IS NULL OR log.locale = l.locale OR (
              EXISTS (SELECT 1 FROM jsonb_array_elements(log.changes) AS change(value)
                WHERE change.value -> 'scope' ->> 'shared' = 'true')
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(log.changes) AS change(value)
                WHERE change.value -> 'scope' ->> 'shared' = 'false')
            ))` : sql`AND log.locale IS NULL`}
          ORDER BY log.created_at DESC, log.id DESC LIMIT 1
        ) activity ON TRUE` : sql``}
      WHERE ${activeContent(model.model.id, sql`p.id`)}
      ${grant.ids === 'all' ? sql`` : sql`AND p.id = ANY(${textArray(grant.ids)})`}`
    // Reduce locale variants before taking the bounded candidates for each model.
    // A model's rows beyond its own top N cannot enter the global top N.
    const eligible = sql`SELECT * FROM (${rows}) eligible WHERE occurred_at IS NOT NULL
      ${drafts ? sql`AND status IN ('draft', 'modified')` : sql``}`
    const unique = variant && input.locale === undefined
      ? sql`SELECT DISTINCT ON (id) * FROM (${eligible}) variants
          ORDER BY id, occurred_at DESC, activity_id DESC,
            ${edited && defaultLocale ? sql`CASE WHEN activity_has_localized_change THEN variant_locale = activity_locale
              ELSE variant_locale = ${defaultLocale} END DESC,` : sql``} locale`
      : eligible
    branches.push(sql`(SELECT * FROM (${unique}) candidates ORDER BY occurred_at DESC, id LIMIT ${input.limit})`)
  }
  if (!branches.length) return []
  const rows = rowsOf(await executor.execute(sql`SELECT * FROM (${sql.join(branches, sql` UNION ALL `)}) feed
    ORDER BY occurred_at DESC, model, id LIMIT ${input.limit}`))
  input.signal?.throwIfAborted()
  return rows.map(row => ({
    model: String(row.model), id: String(row.id), occurredAt: timestampValue(row.occurred_at),
    ...(typeof row.locale === 'string' ? { locale: row.locale } : {}),
    ...(typeof row.title === 'string' && row.title.trim() ? { title: row.title.trim() } : {}),
    ...(row.status === 'draft' || row.status === 'modified' || row.status === 'published' ? { status: row.status } : {}),
  }))
}

async function selectOne(executor: Executor, table: PhysicalTable, id: string): Promise<Record<string, unknown> | null> {
  return firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('id')} = ${id} LIMIT 1`))
}

async function selectLocalized(executor: Executor, table: PhysicalTable, id: string, locale: string): Promise<Record<string, unknown> | null> {
  return firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('id')} = ${id} AND ${sql.identifier('locale')} = ${locale} LIMIT 1`))
}

async function readDocumentWithLocale(executor: Executor, model: PostgresModelSchema, id: string, locale: string): Promise<StoredDocumentResult | null> {
  const localized = model.localized
  if (!localized) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${model.model.id}" has localization disabled.`)
  const query = sql`SELECT ${rowJson(model.document, 'p')} AS parent_row, ${rowJson(localized, 'l')} AS locale_row FROM ${sql.identifier(model.document.name)} AS p INNER JOIN ${sql.identifier(localized.name)} AS l ON l.${sql.identifier('parent_id')} = p.${sql.identifier('id')} WHERE p.${sql.identifier('id')} = ${id} AND l.${sql.identifier('locale')} = ${locale} AND ${activeContent(model.model.id, sql`p.id`)} LIMIT 1`
  const row = firstRow(await executor.execute(query))
  if (!row) return null
  return storedResult(executor, model.model.id, model, asRow(row.parent_row), asRow(row.locale_row))
}

async function findDocuments(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, locales: readonly string[], input: Parameters<DatabaseOperations['findDocuments']>[0]): Promise<{ records: readonly StoredDocumentResult[]; totalDocs: number }> {
  const source = getModel(models, input.model)
  const model = stageModel(source, input.stage)
  const localized = model.localized !== undefined
  const locale = input.locale
  if (localized) {
    if (!locale) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" requires a locale.`)
    if (!locales.includes(locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not selected for model "${input.model}".`, { errorReason: 'localeNotSupported' })
  } else if (locale !== undefined) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" does not use localization.`)

  const includeMissing = localized && (input.allLocales || input.translation === 'missing' || input.translation === 'unpublished' || includesMissingLocale(input.where))
  const join = includeMissing ? sql`LEFT JOIN` : sql`INNER JOIN`
  const from = localized
    ? sql` FROM ${sql.identifier(model.document.name)} AS p ${join} ${sql.identifier(model.localized!.name)} AS l ON l.${sql.identifier('parent_id')} = p.${sql.identifier('id')} AND l.${sql.identifier('locale')} = ${locale}`
    : sql` FROM ${sql.identifier(model.document.name)} AS p`
  const predicates: SQL[] = [activeContent(input.model, sql`p.id`)]
  const statuses = (field: '$translation' | '$publication', value: unknown) => statusPredicate(source, input, field, value)
  if (input.where) predicates.push(predicateSql(input.where, model, statuses))
  if (input.translation) predicates.push(statuses('$translation', input.translation))
  if (input.stage === 'published' && localized && includeMissing && source.publishedLocalized) {
    predicates.push(sql`EXISTS (SELECT 1 FROM ${sql.identifier(source.publishedLocalized.name)} AS published WHERE published.parent_id = p.id AND published.locale IN (${sql.join(locales.map(code => sql`${code}`), sql`, `)}))`)
  }
  if (input.publication) predicates.push(statuses('$publication', input.publication))
  const whereClause = predicates.length ? sql` WHERE ${sql.join(predicates, sql` AND `)}` : sql``
  const countQuery = sql`SELECT count(*)::int AS total_docs${from}${whereClause}`
  const countRow = firstRow(await executor.execute(countQuery))
  const totalDocs = Number(countRow?.total_docs ?? 0)
  const orderBy = input.sort.map(sort => {
    const column = sortColumn(model, sort)
    return sql`${column} ${sql.raw(sort.direction === 'desc' ? 'DESC' : 'ASC')}`
  })
  const orderClause = orderBy.length ? sql` ORDER BY ${sql.join(orderBy, sql`, `)}` : sql``
  const query = localized
    ? sql`SELECT ${rowJson(model.document, 'p')} AS parent_row, ${rowJson(model.localized!, 'l')} AS locale_row${from}${whereClause}${orderClause} LIMIT ${input.limit} OFFSET ${input.offset}`
    : sql`SELECT ${rowJson(model.document, 'p')} AS parent_row${from}${whereClause}${orderClause} LIMIT ${input.limit} OFFSET ${input.offset}`
  const rows = rowsOf(await executor.execute(query))
  const parentRows = rows.map(row => asRow(row.parent_row))
  const localeRows = localized ? rows.flatMap(row => row.locale_row == null ? [] : [asRow(row.locale_row)]) : []
  const relationValues = await loadRelationValues(executor, model, parentRows, localeRows)
  const records = await Promise.all(rows.map(row => storedResult(executor, input.model, model, asRow(row.parent_row),
    localized && row.locale_row != null ? asRow(row.locale_row) : undefined, relationValues)))
  return { records, totalDocs }
}

type RelationValues = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>

interface LifecycleStageSnapshot {
  readonly trashed?: boolean
  readonly id: string
  readonly document?: StoredDocument
  readonly locales: ReadonlyMap<string, StoredLocalizedDocument>
}

async function readLifecycleStage(executor: Executor, source: PostgresModelSchema, ids: readonly string[], stage: 'draft' | 'published', mode: 'active' | 'trash' | 'all' = 'active'): Promise<readonly LifecycleStageSnapshot[]> {
  const model = stageModel(source, stage)
  const idList = sql.join(ids.map(id => sql`${id}`), sql`, `)
  const active = activeContent(source.model.id, sql`p.id`)
  const trashFlag = mode === 'all' ? sql`, NOT ${active} AS integrity_trashed` : sql``
  const state = mode === 'all' ? sql`TRUE` : mode === 'trash' ? sql`NOT ${active}` : active
  const parentRows = rowsOf(await executor.execute(sql`SELECT p.* ${trashFlag} FROM ${sql.identifier(model.document.name)} p WHERE p.id IN (${idList}) AND ${state}`))
  if (parentRows.length === 0) return []
  const parentIds = parentRows.map(row => String(row.id))
  const localeRows = model.localized
    ? rowsOf(await executor.execute(sql`SELECT * FROM ${sql.identifier(model.localized.name)} WHERE ${sql.identifier('parent_id')} IN (${sql.join(parentIds.map(id => sql`${id}`), sql`, `)})`))
    : []
  const relationValues = await loadRelationValues(executor, model, parentRows, localeRows)
  const byParent = new Map<string, Map<string, StoredLocalizedDocument>>()
  for (const row of localeRows) {
    const stored = await storedLocalized(executor, model.model.id, model, model.localized!, row, relationValues)
    const locales = byParent.get(stored.parentId) ?? new Map<string, StoredLocalizedDocument>()
    locales.set(stored.locale, stored)
    byParent.set(stored.parentId, locales)
  }
  return Promise.all(parentRows.map(async row => {
    const document = await storedDocument(executor, model.model.id, model, model.document, row, relationValues)
    return { id: document.id, document, ...(row.integrity_trashed === true ? { trashed: true } : {}), locales: byParent.get(document.id) ?? new Map<string, StoredLocalizedDocument>() }
  }))
}

async function loadRelationValues(executor: Executor, model: PostgresModelSchema, parentRows: readonly Record<string, unknown>[], localeRows: readonly Record<string, unknown>[]): Promise<RelationValues> {
  const values = new Map<string, ReadonlyMap<string, readonly string[]>>()
  for (const relation of model.relations) {
    const sourceRows = relation.sourceTable === model.document.name ? parentRows : relation.sourceTable === model.localized?.name ? localeRows : []
    const sourceIds = [...new Set(sourceRows.map(row => String(row.id))) ]
    if (sourceIds.length === 0) continue
    const sourceIdList = sql.join(sourceIds.map(id => sql`${id}`), sql`, `)
    const result = await executor.execute(sql`SELECT ${sql.identifier('source_id')}, ${sql.identifier('target_id')} FROM ${sql.identifier(relation.name)} WHERE ${sql.identifier('source_id')} IN (${sourceIdList}) ORDER BY ${sql.identifier('source_id')}, ${sql.identifier('position')}`)
    const bySource = new Map<string, string[]>()
    for (const row of rowsOf(result)) {
      const sourceId = String(row.source_id)
      const targetIds = bySource.get(sourceId) ?? []
      targetIds.push(String(row.target_id))
      bySource.set(sourceId, targetIds)
    }
    values.set(relation.name, bySource)
  }
  return values
}

function singletonSelect(model: PostgresModelSchema, localized: boolean, locale?: string): SQL {
  if (localized) {
    return sql`SELECT ${rowJson(model.document, 'p')} AS parent_row, ${rowJson(model.localized!, 'l')} AS locale_row FROM ${sql.identifier(model.document.name)} AS p LEFT JOIN ${sql.identifier(model.localized!.name)} AS l ON l.${sql.identifier('parent_id')} = p.${sql.identifier('id')} AND l.${sql.identifier('locale')} = ${locale!} WHERE p.${sql.identifier('singleton_key')} = 1 AND ${activeContent(model.model.id, sql`p.id`)} LIMIT 1`
  }
  return sql`SELECT ${rowJson(model.document, 'p')} AS parent_row FROM ${sql.identifier(model.document.name)} AS p WHERE p.${sql.identifier('singleton_key')} = 1 AND ${activeContent(model.model.id, sql`p.id`)} LIMIT 1`
}

function rowJson(table: PhysicalTable, alias: string): SQL {
  const exact = table.columns.filter(column => column.dataType === 'numeric')
  const row = sql`to_jsonb(${sql.identifier(alias)})`
  if (!exact.length) return row
  const names = sql`ARRAY[${sql.join(exact.map(column => sql`${column.name}`), sql`, `)}]::text[]`
  const entries = sql.join(exact.flatMap(column => [sql`${column.name}`, sql`${sql.identifier(alias)}.${sql.identifier(column.name)}::text`]), sql`, `)
  return sql`(${row} - ${names}) || jsonb_build_object(${entries})`
}

function differencesBetweenStages(model: PostgresModelSchema, table: PhysicalTable, draftAlias: string, publishedAlias: string): SQL {
  const draft = sql.identifier(draftAlias), published = sql.identifier(publishedAlias)
  const columns = table.columns.flatMap(column => column.fieldPath
    ? [sql`${draft}.${sql.identifier(column.name)} IS DISTINCT FROM ${published}.${sql.identifier(column.name)}`] : [])
  const relations = model.relations.flatMap(relation => relation.sourceTable === table.name && relation.publishedName ? [
    sql`ARRAY(SELECT target_id FROM ${sql.identifier(relation.name)} WHERE source_id = ${draft}.id ORDER BY position)
      IS DISTINCT FROM ARRAY(SELECT target_id FROM ${sql.identifier(relation.publishedName)} WHERE source_id = ${published}.id ORDER BY position)`,
  ] : [])
  return sql`(${sql.join([sql`FALSE`, ...columns, ...relations], sql` OR `)})`
}

function statusPredicate(source: PostgresModelSchema, input: Parameters<DatabaseOperations['findDocuments']>[0],
  field: '$publication' | '$translation', value: unknown): SQL {
  const localized = source.localized !== undefined
  const locale = input.locale
  if (field === '$translation') {
    if (value === 'missing') return sql`l.id IS NULL`
    if (value === 'exists') return sql`l.id IS NOT NULL`
    const table = source.publishedLocalized
    if (!table || value !== 'published' && value !== 'unpublished') throw new OperationError('INVALID_LOCALIZATION', 'This model does not publish localized content.')
    const exists = sql`EXISTS (SELECT 1 FROM ${sql.identifier(table.name)} AS published WHERE published.parent_id = p.id AND published.locale = ${locale})`
    return value === 'published' ? exists : sql`NOT ${exists}`
  }
  const published = localized ? source.publishedLocalized : source.publishedDocument
  if (!published || !source.publishedDocument || input.stage === 'published') throw new OperationError('INVALID_OPERATION', 'Publication filters require the working perspective.')
  const match = localized ? sql`published.parent_id = p.id AND published.locale = ${locale}` : sql`published.id = p.id`
  if (value === 'draft') {
    const exists = sql`EXISTS (SELECT 1 FROM ${sql.identifier(published.name)} AS published WHERE ${match})`
    return localized ? sql`l.id IS NOT NULL AND NOT ${exists}` : sql`NOT ${exists}`
  }
  const sharedChanged = differencesBetweenStages(source, source.document, 'p', localized ? 'published_parent' : 'published')
  const localizedChanged = source.localized ? differencesBetweenStages(source, source.localized, 'l', 'published') : sql`FALSE`
  const sharedJoin = localized
    ? sql`JOIN ${sql.identifier(source.publishedDocument.name)} AS published_parent ON published_parent.id = p.id` : sql``
  const changed = sql`(${sharedChanged} OR ${localizedChanged})`
  return sql`EXISTS (SELECT 1 FROM ${sql.identifier(published.name)} AS published ${sharedJoin} WHERE ${match}
    AND ${value === 'modified' ? changed : sql`NOT ${changed}`})`
}

function predicateSql(predicate: DatabasePredicate, model: PostgresModelSchema,
  status: (field: '$publication' | '$translation', value: unknown) => SQL): SQL {
  if ('predicates' in predicate) {
    const children = predicate.predicates.map(child => predicateSql(child, model, status))
    if (children.length === 0) throw new OperationError('DATABASE_OPERATION_ERROR', `Empty ${predicate.kind.toUpperCase()} query group.`)
    return sql`(${sql.join(children, sql.raw(predicate.kind === 'and' ? ' AND ' : ' OR '))})`
  }
  const key = predicate.path[0]
  if (key === '$publication' || key === '$translation') return sql`(${status(key, predicate.value)})`
  return conditionSql(predicate, model)
}

function conditionSql(condition: DatabasePredicateCondition, model: PostgresModelSchema): SQL {
  return filterConditionSql(queryColumn(model, condition.path, condition.localized), condition.operator, condition.value)
}

function queryColumn(model: PostgresModelSchema, path: readonly string[], localized: boolean): SQL {
  if (path.length === 1 && path[0] === 'updatedAt' && model.localized) {
    return sql`GREATEST(p.${sql.identifier('updated_at')}, l.${sql.identifier('updated_at')})`
  }
  const alias = localized ? 'l' : 'p'
  const physical = path.length === 1 && path[0] === 'id'
    ? 'id'
    : path.length === 1 && path[0] === 'createdAt'
      ? 'created_at'
      : path.length === 1 && path[0] === 'updatedAt'
        ? 'updated_at'
        : (localized ? model.localized : model.document)?.columns.find(column => column.fieldPath?.join('.') === path.join('.'))?.name
  if (!physical) throw new OperationError('DATABASE_OPERATION_ERROR', `No physical field maps to "${model.model.id}.${path.join('.')}".`)
  return sql`${sql.identifier(alias)}.${sql.identifier(physical)}`
}

function sortColumn(model: PostgresModelSchema, sort: DatabaseSort): SQL {
  if (sort.path.length === 1 && sort.path[0] === 'updatedAt' && model.localized) return sql`GREATEST(p.${sql.identifier('updated_at')}, l.${sql.identifier('updated_at')})`
  return queryColumn(model, sort.path, sort.localized)
}



async function storedDocument(executor: Executor, modelName: string, model: PostgresModelSchema, table: PhysicalTable, row: Record<string, unknown>, relationValues?: RelationValues): Promise<StoredDocument> {
  return { model: modelName, id: String(row.id), data: await extractData(executor, model, table, row, relationValues), createdAt: timestampValue(row.created_at), updatedAt: timestampValue(row.updated_at), ...(row.version !== undefined ? { version: Number(row.version) } : {}), ...(row.published_at != null ? { publishedAt: timestampValue(row.published_at) } : {}) }
}

async function storedLocalized(executor: Executor, modelName: string, model: PostgresModelSchema, table: PhysicalTable, row: Record<string, unknown>, relationValues?: RelationValues): Promise<StoredLocalizedDocument> {
  return { model: modelName, id: String(row.id), parentId: String(row.parent_id), locale: String(row.locale), data: await extractData(executor, model, table, row, relationValues), createdAt: timestampValue(row.created_at), updatedAt: timestampValue(row.updated_at), ...(row.version !== undefined ? { version: Number(row.version) } : {}), ...(row.published_at != null ? { publishedAt: timestampValue(row.published_at) } : {}) }
}

async function storedResult(executor: Executor, modelName: string, model: PostgresModelSchema, parent: Record<string, unknown>, localized?: Record<string, unknown>, relationValues?: RelationValues): Promise<StoredDocumentResult> {
  const document = await storedDocument(executor, modelName, model, model.document, parent, relationValues)
  return localized && model.localized
    ? { document, localeDocument: await storedLocalized(executor, modelName, model, model.localized, localized, relationValues) }
    : { document }
}

async function extractData(executor: Executor, model: PostgresModelSchema, table: PhysicalTable, row: Record<string, unknown>, relationValues?: RelationValues): Promise<DocumentData> {
  const output: Record<string, JsonValue> = {}
  for (const column of table.columns) {
    if (!column.fieldPath) continue
    const value = row[column.name]
    if (value !== undefined) setPath(output, column.fieldPath, normalizeReturnedValue(value))
  }
  for (const relation of model.relations) {
    if (relation.sourceTable !== table.name) continue
    const ids = relationValues
      ? [...(relationValues.get(relation.name)?.get(String(row.id)) ?? [])]
      : rowsOf(await executor.execute(sql`SELECT ${sql.identifier('target_id')} FROM ${sql.identifier(relation.name)} WHERE ${sql.identifier('source_id')} = ${String(row.id)} ORDER BY ${sql.identifier('position')}`)).map(target => String(target.target_id))
    setPath(output, relation.path, ids)
  }
  return output
}

function flattenDocumentData(fields: readonly CompiledField[], input: DocumentData, scope: Scope): { values: Map<string, JsonValue>; relations: Map<string, readonly string[]> } {
  if (!isRecord(input)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Document data must be an object.')
  const known = new Set(fields.map(field => field.name))
  for (const key of Object.keys(input)) if (!known.has(key)) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown document field "${key}".`)
  const values = new Map<string, JsonValue>()
  const relations = new Map<string, readonly string[]>()
  for (const field of fields) if (Object.hasOwn(input, field.name)) flattenFieldValue(field, input[field.name]!, scope, values, relations)
  return { values, relations }
}

function flattenFieldValue(field: CompiledField, value: JsonValue, scope: Scope, values: Map<string, JsonValue>, relations: Map<string, readonly string[]>): void {
  if (field.type === 'group') {
    if (!isRecord(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Group field "${field.path}" must be an object.`)
    const children = field.fields ?? []
    const known = new Set(children.map(child => child.name))
    for (const key of Object.keys(value)) if (!known.has(key)) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown nested field "${field.path}.${key}".`)
    for (const child of children) if (Object.hasOwn(value, child.name)) flattenFieldValue(child, value[child.name]!, scope, values, relations)
    return
  }
  if (field.localized !== (scope === 'localized')) throw new OperationError('DATABASE_OPERATION_ERROR', `Field "${field.path}" belongs in the ${field.localized ? 'localized' : 'parent'} document, not this write.`)
  if (field.type === 'relationship' && field.hasMany) {
    if (!Array.isArray(value) || !value.every(target => typeof target === 'string')) throw new OperationError('DATABASE_OPERATION_ERROR', `Relationship "${field.path}" must be an array of document IDs.`)
    for (const target of value) assertTypeId(target, 'doc')
    relations.set(pathKey(field.path.split('.')), value as readonly string[])
    return
  }
  let normalized = value
  if (field.type === 'relationship') {
    if (value !== null) {
      if (typeof value !== 'string') throw new OperationError('DATABASE_OPERATION_ERROR', `Relationship "${field.path}" must be a document ID or null.`)
      assertTypeId(value, 'doc')
    }
  } else if (field.type === 'array') normalized = normalizeArray(field, value)
  else if (field.type === 'blocks') normalized = normalizeBlocks(field, value)
  else validateScalar(field, value)
  values.set(pathKey(field.path.split('.')), normalized)
}

function normalizeArray(field: CompiledField, value: JsonValue): JsonValue {
  if (value === null) return null
  if (!Array.isArray(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array field "${field.path}" must be an array (received ${value === null ? 'null' : typeof value}).`)
  if (value.length < (field.minRows ?? 0) || (field.maxRows !== undefined && value.length > field.maxRows)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array field "${field.path}" is outside its configured row limits.`)
  const ids = new Set<string>()
  return value.map((item, index) => {
    if (!isRecord(item)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array item ${index} at "${field.path}" must be an object.`)
    const id = typeof item.id === 'string' ? item.id : createArrayItemId()
    assertTypeId(id, 'itm')
    if (ids.has(id)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array field "${field.path}" has duplicate item id "${id}".`)
    ids.add(id)
    return { ...normalizeStructuredRecord(field.fields ?? [], item, `${field.path}[${id}]`, new Set(['id'])), id }
  })
}

function normalizeBlocks(field: CompiledField, value: JsonValue): JsonValue {
  if (value === null) return null
  if (!Array.isArray(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Blocks field "${field.path}" must be an array.`)
  if (value.length < (field.minRows ?? 0) || (field.maxRows !== undefined && value.length > field.maxRows)) throw new OperationError('DATABASE_OPERATION_ERROR', `Blocks field "${field.path}" is outside its configured block limits.`)
  const validTypes = new Map((field.blocks ?? []).map(block => [block.id, block]))
  const ids = new Set<string>()
  return value.map((block, index) => {
    if (!isRecord(block) || typeof block.type !== 'string' || !validTypes.has(block.type)) throw new OperationError('DATABASE_OPERATION_ERROR', `Block ${index} at "${field.path}" has an unknown type.`)
    const id = typeof block.id === 'string' ? block.id : createBlockInstanceId()
    assertTypeId(id, 'blk')
    if (ids.has(id)) throw new OperationError('DATABASE_OPERATION_ERROR', `Blocks field "${field.path}" has duplicate instance id "${id}".`)
    ids.add(id)
    const definition = validTypes.get(block.type)!
    return { ...normalizeStructuredRecord(definition.fields, block, `${field.path}{${block.type}}[${id}]`, new Set(['id', 'type'])), id, type: block.type }
  })
}

function normalizeStructuredRecord(fields: readonly CompiledField[], input: Readonly<Record<string, unknown>>, path: string, excluded: ReadonlySet<string> = new Set()): Record<string, JsonValue> {
  const allowed = new Set([...fields.map(field => field.name), ...excluded])
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown nested value "${path}.${key}".`)
  const output: Record<string, JsonValue> = {}
  for (const field of fields) {
    if (!Object.hasOwn(input, field.name)) continue
    output[field.name] = normalizeNestedValue(field, input[field.name], `${path}.${field.name}`)
  }
  return output
}

function normalizeNestedValue(field: CompiledField, value: unknown, path: string): JsonValue {
  // Domain validation happens before the adapter checks the storage shape.
  if (field.dataType === 'json' || field.dataType === 'richText') {
    if (!isJsonDatabaseValue(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${path}" must be JSON.`)
    return value
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || Array.isArray(value)) {
    if (field.type === 'group') {
      if (!isRecord(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Group value "${path}" must be an object.`)
      return normalizeStructuredRecord(field.fields ?? [], value, path)
    }
    if (field.type === 'array') return normalizeArray(field, value as JsonValue)
    if (field.type === 'blocks') return normalizeBlocks(field, value as JsonValue)
    validateScalar(field, value as JsonValue)
    return value as JsonValue
  }
  if (field.type === 'group' && isRecord(value)) return normalizeStructuredRecord(field.fields ?? [], value, path)
  throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${path}" cannot be stored in this structure.`)
}

function validateScalar(field: CompiledField, value: JsonValue): void {
  if (value === null) return
  const valid = field.dataType === 'string' ? typeof value === 'string'
    : field.dataType === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : field.dataType === 'bigInteger' || field.dataType === 'decimal' ? typeof value === 'string'
      : field.dataType === 'boolean' ? typeof value === 'boolean'
        : field.dataType === 'date' ? typeof value === 'string' && isDate(value)
      : field.dataType === 'datetime' ? typeof value === 'string' && isDateTime(value)
            : field.dataType === 'json' || field.dataType === 'richText' ? isJsonDatabaseValue(value)
              : false
  if (!valid) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" does not match logical type "${field.dataType}".`)
  if (field.type === 'select' && typeof value === 'string' && !field.options?.some(option => option.value === value)) {
    throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" is not a configured select option.`)
  }
  if (typeof value === 'string') {
    if (field.minLength !== undefined && value.length < field.minLength) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" is shorter than minLength.`)
    if (field.maxLength !== undefined && value.length > field.maxLength) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" exceeds maxLength.`)
  }
  if (typeof value === 'number') {
    if (field.min !== undefined && value < field.min) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" is below min.`)
    if (field.max !== undefined && value > field.max) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" exceeds max.`)
  }
}

function isJsonDatabaseValue(value: unknown, active = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (active.has(value)) return false
  active.add(value)
  const valid = Array.isArray(value)
    ? value.every(child => isJsonDatabaseValue(child, active))
    : Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
      ? Object.values(value).every(child => isJsonDatabaseValue(child, active))
      : false
  active.delete(value)
  return valid
}

function databaseParameter(value: JsonValue, column: PhysicalColumn): SQL {
  return column.dataType === 'jsonb' ? sql`${JSON.stringify(value)}::jsonb` : sql`${value}`
}

function normalizeReturnedValue(value: unknown): JsonValue {
  if (value instanceof Date) return value.toISOString()
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map(normalizeReturnedValue)
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalizeReturnedValue(child)]))
  throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL returned a value that cannot be represented in the compiled schema.')
}

function setPath(target: Record<string, JsonValue>, path: readonly string[], value: JsonValue): void {
  let current = target
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index]!
    const existing = current[key]
    if (!isRecord(existing)) current[key] = {}
    current = current[key] as Record<string, JsonValue>
  }
  current[path.at(-1)!] = value
}

function getModel(models: ReadonlyMap<string, PostgresModelSchema>, id: string): PostgresModelSchema {
  const model = models.get(id)
  if (!model) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown model "${id}".`)
  return model
}

function stageModel(model: PostgresModelSchema, stage: 'draft' | 'published' = 'draft'): PostgresModelSchema {
  if (stage === 'draft') return model
  if (!model.publishedDocument) throw new OperationError('PUBLISHING_DISABLED', `Published perspective is not enabled for model "${model.model.id}".`)
  const relations = model.relations.map(relation => ({
    ...relation,
    name: relation.publishedName ?? relation.name,
    sourceTable: relation.publishedSourceTable ?? relation.sourceTable,
  }))
  const { localized: _localized, ...base } = model
  return { ...base, document: model.publishedDocument, ...(model.publishedLocalized ? { localized: model.publishedLocalized } : {}), relations }
}

function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::text[]`
  return sql`ARRAY[${sql.join(values.map(value => sql`${value}`), sql`, `)}]::text[]`
}

function revisionMetadata(row: Record<string, unknown>): Omit<import('@aonida/runtime/database').RevisionRecord, 'snapshot'> {
  const scope = String(row.scope)
  if (scope !== 'document' && scope !== 'shared' && scope !== 'locale') throw new OperationError('DATABASE_OPERATION_ERROR', 'Revision has an invalid scope.')
  return {
    id: String(row.id), model: String(row.model ?? ''), documentId: String(row.document_id), scope,
    ...(typeof row.locale === 'string' ? { locale: row.locale } : {}), operation: String(row.operation), ...(typeof row.operation_id === 'string' ? { operationId: row.operation_id } : {}),
    version: Number(row.version), createdAt: timestampValue(row.created_at),
  }
}

function revisionRow(row: Record<string, unknown>): import('@aonida/runtime/database').RevisionRecord {
  const snapshot = normalizeReturnedValue(row.snapshot)
  if (!isRecord(snapshot)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Revision snapshot is not a JSON object.')
  return { ...revisionMetadata(row), snapshot }
}

function operationRow(row: Record<string, unknown>): StoredOperationRecord {
  const changes = normalizeReturnedValue(row.changes)
  if (!Array.isArray(changes)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Operation changes are not a JSON array.')
  const actorType = String(row.actor_type)
  if (!['user', 'system', 'integration', 'unknown'].includes(actorType)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Operation actor type is invalid.')
  const source = String(row.source)
  if (!['studio', 'local-api', 'system'].includes(source)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Operation source is invalid.')
  const changedFields = row.changed_fields
  const revisionReferences = row.revision_references
  return {
    id: String(row.id), operationId: String(row.operation_id), correlationId: String(row.correlation_id), action: String(row.action),
    actorType: actorType as StoredOperationRecord['actorType'], ...(typeof row.actor_id === 'string' ? { actorId: row.actor_id } : { actorId: null }),
    source: source as StoredOperationRecord['source'], resourceType: String(row.resource_type), ...(typeof row.resource_model === 'string' ? { resourceModel: row.resource_model } : {}), resourceId: String(row.resource_id),
    ...(typeof row.locale === 'string' ? { locale: row.locale } : {}), ...(typeof row.scope === 'string' ? { scope: row.scope as NonNullable<StoredOperationRecord['scope']> } : {}),
    ...(typeof row.version_before === 'number' ? { versionBefore: row.version_before } : {}), ...(typeof row.version_after === 'number' ? { versionAfter: row.version_after } : {}),
    changedFields: Array.isArray(changedFields) ? changedFields.map(String) : [], changes: changes as import('@aonida/runtime').JsonValue[],
    revisionReferences: Array.isArray(revisionReferences) ? revisionReferences.map(String) : [], createdAt: timestampValue(row.created_at),
  }
}

function getLocalizedTable(model: PostgresModelSchema): PhysicalTable {
  if (!model.localized) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${model.model.id}" has localization disabled.`)
  return model.localized
}

async function assertLocale(localization: import('@aonida/runtime/database').LocalizationDatabaseOperations, locale: string): Promise<void> {
  const state = await localization.read()
  if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project and register a content locale before localized operations.')
  if (!state.locales.some(item => item.code === locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not registered.`)
}

function assertModelLocaleAllowed(model: import('@aonida/runtime/database').CompiledModel,
  state: import('@aonida/runtime/database').ProjectLocalizationState, locale: string): void {
  if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project and register a content locale before localized operations.')
  if (!state.locales.some(item => item.code === locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not registered.`)
  if (!effectiveModelLocales(model, state).includes(locale)) {
    throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not selected for model "${model.id}".`, { errorReason: 'localeNotSupported' })
  }
}

/** Content writers and policy changes share the same lock order: project, model policy, locale. */
async function assertLocaleAllowed(localization: import('@aonida/runtime/database').LocalizationDatabaseOperations,
  model: import('@aonida/runtime/database').CompiledModel, locale: string): Promise<void> {
  await localization.lockConfiguration(false)
  await localization.lockModelLocalePolicy(model.id, false)
  await localization.lockLocale(locale, false)
  assertModelLocaleAllowed(model, await localization.read(), locale)
}

function assertTypeId(value: string, prefix: 'doc' | 'loc' | 'itm' | 'blk'): void {
  if (!new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`).test(value)) throw new OperationError('INVALID_DOCUMENT_ID', `Expected a valid TypeID with the "${prefix}" prefix.`)
}

function pathKey(path: readonly string[]): string { return path.join('.') }
function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}
function isDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value))
}

function firstRow(result: unknown): Record<string, unknown> | null { return rowsOf(result)[0] ?? null }
function asRow(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL returned an invalid document row.')
  return value
}
function timestampValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.valueOf())) return parsed.toISOString()
  }
  throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL returned an invalid system timestamp.')
}
function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result.filter(isRecord)
  if (isRecord(result) && Array.isArray(result.rows)) return result.rows.filter(isRecord)
  return []
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

function databaseError(error: unknown, action: string): OperationError {
  if (error instanceof OperationError) return error
  const code = isRecord(error) && typeof error.code === 'string' ? error.code : undefined
  const constraint = isRecord(error) && typeof error.constraint === 'string' ? error.constraint : ''
  if (code === '42P01' || code === '42703') return new OperationError('DATABASE_MIGRATION_ERROR',
    `The PostgreSQL schema is missing a required table or column while attempting to ${action}; review and apply the application migrations.`, { cause: error })
  if (code === '23505' && constraint.includes('parent_locale')) return new OperationError('DUPLICATE_DOCUMENT_LOCALE', 'A document already has a localized record for this locale.', { cause: error })
  if (code === '23505' && constraint.includes('singleton')) return new OperationError('SINGLETON_CONFLICT', 'A singleton model already has its single document.', { cause: error })
  if (code === '23505') return new OperationError('UNIQUE_CONFLICT', `PostgreSQL rejected a duplicate value while attempting to ${action}.`, { cause: error })
  if (code === '23503') return new OperationError('RELATIONSHIP_CONFLICT', `PostgreSQL rejected a relationship or delete because it would violate referential integrity while attempting to ${action}.`, { cause: error })
  const isConnectionError = code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'CONNECTION_ENDED'
  const errorCode = action === 'transaction' ? 'DATABASE_TRANSACTION_ERROR' : isConnectionError || action === 'close connection' ? 'DATABASE_CONNECTION_ERROR' : 'DATABASE_OPERATION_ERROR'
  return new OperationError(errorCode, `PostgreSQL could not ${action}${code ? ` (code ${code})` : ''}.`, { cause: error })
}

async function safeOperation<T>(action: string, operation: () => Promise<T>): Promise<T> {
  try { return await operation() }
  catch (error) { throw databaseError(error, action) }
}

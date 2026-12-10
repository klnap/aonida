import { canonicalLocaleCode, effectiveModelLocales, prepareContentLocale } from '../localization.js'
import { OperationError } from '../../../../runtime/src/errors.js'
import { sql } from '../../../../runtime/src/postgres/orm/sql.js'
import type { SQL } from '../../../../runtime/src/postgres/orm/sql.js'
import type { Executor } from '../../../../runtime/src/postgres/orm/index.js'
import type { PostgresModelSchema } from '../../../../runtime/src/postgres/schema.js'
import { firstRow, isRecord, rowsOf, timestampValue } from '../../../../runtime/src/postgres/result.js'

const localizationLockKey = 'tbd-cms/project-localization'

export function postgresLocalization(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>): import('@aonida/runtime/database').LocalizationDatabaseOperations {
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

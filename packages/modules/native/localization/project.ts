import type { DatabaseAdapter } from '../../../runtime/src/database/types.js'
import type { Config } from '../../../runtime/src/types.js'
import type { CompiledSchema } from '../../../runtime/src/schema.js'
import { OperationError } from '../../../runtime/src/errors.js'
import { createConfigurationAPI } from './configuration.js'
import { backfillLegacyLocalization, createProjectAPI } from './localization.js'

export async function initializeProject(database: DatabaseAdapter | undefined, schema: CompiledSchema,
  config: Pick<Config, 'localization' | 'initialization'>) {
  const project = { ...createProjectAPI(database, { models: schema.models, protectedLocales: schema.translationDrift ? [schema.translationDrift.sourceLocale] : [] }), ...createConfigurationAPI(database, schema.models) }
  if (config.localization) await backfillLegacyLocalization(database, {
    ...(config.initialization?.projectName ? { projectName: config.initialization.projectName } : {}),
    locales: config.localization.locales,
    defaultLocale: config.localization.defaultLocale,
    ...(config.localization.localeMetadata === undefined ? {} : { localeMetadata: config.localization.localeMetadata }),
  })
  if (config.initialization?.locale) {
    if (!database?.localization) throw new OperationError('DATABASE_ADAPTER_ERROR', 'Config.initialization requires a database adapter with the project locale registry.')
    if (!(await database.localization.read()).initialized) {
      await project.initialize({ projectName: config.initialization.projectName ?? 'aonida.', locale: config.initialization.locale })
    }
  }
  if (database?.localization) {
    const state = await database.localization.read()
    if (state.initialized) {
      const unregistered = await database.transaction(async tx => {
        await tx.localization!.lockConfiguration(false)
        const current = await tx.localization!.read()
        return tx.localization!.findUnregisteredStoredLocale(current.locales.map(locale => locale.code))
      })
      if (unregistered) throw new OperationError('DATABASE_MIGRATION_ERROR', `Stored content uses locale "${unregistered}" which is not present in the runtime locale registry. Preserve the legacy locale identity and add it through the documented migration/backfill path before starting the CMS.`)
    }
  }
  return project
}

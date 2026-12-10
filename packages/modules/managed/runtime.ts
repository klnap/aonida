import { jsonLogger } from '@aonida/runtime'
import { createRuntime } from '@aonida/runtime/internal'
import { postgres } from '@aonida/database-postgres'
import { localStorage } from '@aonida/storage-local'
import { migrationOptions } from './config.js'
import type { ApplicationConfig } from './config.js'

/** Opens a project for trusted application scripts. The caller owns its lifetime. */
export function createApplicationRuntime(config: ApplicationConfig, options: { readonly root?: string } = {}) {
  const { url, folder } = migrationOptions(config, options.root ?? process.cwd())
  const { database, dashboard, administration, authentication, delivery, remoteMcp, ...native } = config
  const logger = native.logger ?? jsonLogger()
  const configuredStorage = native.storage ?? []
  const uploadModels = native.models.filter((model): model is typeof model & { readonly upload: boolean | import('@aonida/runtime').UploadOptions } =>
    'upload' in model && Boolean(model.upload))
  const hasUploads = uploadModels.length > 0
  const needsLocal = uploadModels.some(model => typeof model.upload === 'object' && model.upload.storage === 'local')
  const storage = needsLocal && !configuredStorage.some(provider => provider.id === 'local')
    ? [...configuredStorage, localStorage()]
    : configuredStorage.length ? configuredStorage : hasUploads ? [localStorage()] : []
  return createRuntime({
    ...native,
    ...(storage.length ? { storage } : {}),
    ...(dashboard?.i18n ? { dashboard: { i18n: dashboard.i18n } } : {}),
    logger,
    database: postgres({
      url,
      migrations: { folder },
      ...(delivery?.outbox ? { outbox: { logger, ...delivery.outbox } } : {}),
    }),
  })
}

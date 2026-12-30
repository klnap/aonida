import { declaredStorageChecks, storageInventory } from '../execution/storage-diagnostics.js'
import { authenticationSecretCheck } from './auth-secret.js'
import { atCacheRoot } from '../providers/cache/sqlite.js'
import { OperationError } from '../errors.js'
import { operationalLogger } from '../logging.js'
import { createAppServices } from './app-services.js'
import { postgres } from '../database/postgres/index.js'
import { localStorage } from '@aonida/storage-local'
import { migrationOptions } from './config.js'
import type { AppConfig } from './config.js'

/** Maps the project-facing config to concrete application-owned adapters at the single composition boundary. */
export function createAppServicesFromConfig(config: AppConfig, options: { readonly root?: string; readonly deliverEvent?: import('../database/postgres/index.js').PostgresOptions['deliverEvent']; readonly getApp?: () => import('./instance.js').App } = {}) {
  const { url, folder } = migrationOptions(config, options.root ?? process.cwd())
  const { database: _database, dashboard, administration: _administration, authentication: _authentication, delivery, remoteMcp: _remoteMcp, providers, ...native } = config
  const outbox = delivery?.outbox
  if (outbox !== undefined && (!Array.isArray(outbox.targets) || outbox.targets.length > 0 && typeof outbox.dispatcher?.dispatch !== 'function')) {
    throw new OperationError('INVALID_CONFIG', 'Configure a signed webhook dispatcher in delivery.outbox.')
  }
  // Local Storage is the development default; durable production requirements are checked by application startup.
  const primary = providers?.storage?.default ?? (providers?.storage?.media
    ? localStorage({ id: 'local-default', directory: './data/storage' })
    : localStorage())
  const storage = { ...providers?.storage, default: primary, media: providers?.storage?.media ?? primary }
  const developmentChecks = options.root && process.env.NODE_ENV !== 'production' && process.env.AONIDA_DEV_SUPERVISOR
    ? [authenticationSecretCheck(config.authentication?.secret, false), ...declaredStorageChecks(storageInventory(providers?.storage))]
    : []
  return createAppServices({
    ...native,
    providers: { ...providers, storage, ...(providers?.cache && options.root ? { cache: atCacheRoot(providers.cache, options.root) } : {}) },
    ...(dashboard?.i18n ? { dashboard: { i18n: dashboard.i18n } } : {}),
    database: postgres({
      url, deliverEvent: options.deliverEvent, migrations: { folder },
      ...(config.database.maxConnections !== undefined && { maxConnections: config.database.maxConnections }),
      ...(config.database.receiptScope !== undefined && { receiptScope: config.database.receiptScope }),
      ...(outbox ? { outbox: { ...outbox, logger: operationalLogger(native.logger) } } : {}),
    }),
  }, options.getApp, options.root, developmentChecks)
}

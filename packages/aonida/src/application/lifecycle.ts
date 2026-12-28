import { authenticationSecret } from './auth-secret.js'
import { applicationPool } from '../database/postgres/owned-pool.js'
import { setTimeout as delay } from 'node:timers/promises'
import { bounded } from '../execution/health.js'
import { OperationError } from '../errors.js'
import { jsonLogger } from '../logging.js'
import type { AppServices } from './app-services.js'
import { security } from './security.js'
import type { Authentication } from '@aonida/modules/auth'
import { deploymentPaths, type AppConfig } from './config.js'
import { createAppServicesFromConfig } from './composition.js'

export interface AppResources {
  readonly services: AppServices
  readonly authentication: Authentication
  readonly origin: string
  startDelivery(): void
  stopDelivery(): Promise<void>
  ready(): Promise<boolean>
  close(): Promise<void>
}

/** Owns the AppServices and Authentication resources shared by application interfaces. */
export async function createAppResources(
  config: AppConfig,
  options: { readonly activeHandlers?: () => string[]; readonly root?: string; readonly production?: boolean; readonly developmentPort?: number; readonly startOutboxWorker?: boolean; readonly deliverEvent?: import('../database/postgres/index.js').PostgresOptions['deliverEvent']; readonly getApp?: () => import('./instance.js').App } = {},
): Promise<AppResources> {
  if (config.remoteMcp !== undefined) throw new OperationError('INVALID_CONFIG', 'Disable remoteMcp and use local MCP over stdio.')
  const paths = deploymentPaths(config)
  const logger = config.logger ?? jsonLogger()
  const production = options.production ?? process.env.NODE_ENV === 'production'
  const originValue = config.authentication?.baseURL ?? process.env.AUTH_BASE_URL ??
    (production ? undefined : `http://127.0.0.1:${options.developmentPort ?? 4178}`)
  if (!originValue) throw new OperationError('INVALID_CONFIG', 'Production requires authentication.baseURL or AUTH_BASE_URL with the public HTTPS origin.')
  let origin: URL
  try { origin = new URL(originValue) }
  catch { throw new OperationError('INVALID_CONFIG', 'The authentication base URL must be an absolute HTTP(S) origin.') }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || production && origin.protocol !== 'https:') {
    throw new OperationError('INVALID_CONFIG', 'The authentication base URL must be an HTTP(S) origin without credentials or a path; production requires HTTPS.')
  }

  const services = await createAppServicesFromConfig({ ...config, logger }, { deliverEvent: options.deliverEvent, ...(options.root ? { root: options.root } : {}), ...(options.getApp ? { getApp: options.getApp } : {}) })
  let authentication: Authentication | undefined
  let closing: Promise<void> | undefined
  let probing: Promise<boolean> | undefined
  function ready(): Promise<boolean> {
    if (closing) return Promise.resolve(false)
    // Share only overlapping work. A timed-out probe must not queue more work on a saturated pool.
    if (!probing) {
      const probe = Promise.all([
        services.ready(), authentication!.status(), services.database?.operations?.migrationStatus(),
      ]).then(([database, auth, migration]) =>
        database.ready && auth.schema === 'available' && (!migration || migration.state === 'up-to-date'))
      probing = bounded(probe).catch(() => false)
      const release = () => { probing = undefined }
      void probe.then(release, release)
    }
    return probing
  }
  try {
    const mediaProviderId = services.schema.models.find(model => model.upload)?.upload?.storage
    const mediaProvider = Object.values(services.config.providers?.storage ?? {}).find(provider => provider.id === mediaProviderId)
    if (production && mediaProviderId === 'local' && mediaProvider?.durable !== true) {
      throw new OperationError('INVALID_CONFIG', 'Production LocalStorage requires an explicitly configured durable filesystem provider.')
    }
    if (typeof services.database?.accessControl?.getUserAuthorization !== 'function') {
      throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Application authentication requires a user authorization provider.')
    }
    authentication = security.auth.open({
      ...config.authentication,
      databaseUrl: config.database.url,
      baseURL: origin.origin,
      ...paths,
      trustedOrigins: config.authentication?.trustedOrigins ?? [origin.origin],
      availablePermissions: services.permissions.all().map(permission => permission.id),
      resolveUserAccess: userId => services.accessManagement.resolveUser(userId),
      secret: authenticationSecret(config.authentication?.secret, production),
      production,
      logger,
      email: security.auth.email(services.email, config.authentication?.email),
    }, await applicationPool(services.database))
    const [ready, authStatus, migration] = await Promise.all([
      services.ready(), authentication.status(), services.database?.operations?.migrationStatus(),
    ])
    if (!ready.ready) throw new OperationError('DATABASE_OPERATION_ERROR', 'The application database is not ready.')
    if (authStatus.schema !== 'available') throw new OperationError('DATABASE_MIGRATION_ERROR', 'The authentication schema is unavailable; apply application migrations before starting the application.')
    if (migration && migration.state !== 'up-to-date') throw new OperationError('DATABASE_MIGRATION_ERROR', `Migration history is ${migration.state}. Apply reviewed application migrations before starting the application.`)
  } catch (error) {
    const results = await Promise.allSettled([services.close(), authentication?.close()])
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError([error, ...failures], 'Application startup and cleanup failed.')
    throw error
  }

  const outbox = services.database?.outbox
  const outboxShutdown = new AbortController()
  let processing: Promise<void> | undefined
  async function processDeliveries() {
    if (!outbox) return
    while (!outboxShutdown.signal.aborted) {
      try {
        // Drain one claim at a time so shutdown can finish the active delivery before closing PostgreSQL.
        const result = await services.execution.run({ context: { source: 'system', actor: { type: 'system' } } },
          () => outbox.process({ limit: 1, activeHandlers: options.activeHandlers?.() ?? [] }))
        if (Object.values(result).some(count => count > 0)) continue
      } catch {
        logger({ level: 'error', component: 'outbox', event: 'processing.failed' })
      }
      await delay(1_000, undefined, { signal: outboxShutdown.signal, ref: false }).catch(() => undefined)
    }
  }

  return Object.freeze({
    startDelivery() { if (options.startOutboxWorker) processing ??= processDeliveries() },
    async stopDelivery() { outboxShutdown.abort(); await processing },
    services,
    authentication: authentication!,
    origin: origin.origin,
    ready,
    close(): Promise<void> {
      return closing ??= (async () => {
        outboxShutdown.abort()
        const [outboxResult] = await Promise.allSettled([processing])
        const results = [outboxResult, ...await Promise.allSettled([services.close(), authentication!.close()])]
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failure) throw failure.reason
      })()
    },
  })
}

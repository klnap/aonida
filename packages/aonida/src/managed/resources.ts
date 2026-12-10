import { OperationError, jsonLogger } from '@aonida/runtime'
import type { Runtime } from '@aonida/runtime'
import { createAuthentication } from '@aonida/modules/auth'
import { createAuthenticationEmailService } from '@aonida/modules/auth/email'
import type { Authentication } from '@aonida/modules/auth'
import type { ApplicationConfig } from './config.js'
import { createApplicationRuntime } from './runtime.js'

export interface ManagedResources {
  readonly runtime: Runtime
  readonly authentication: Authentication
  readonly origin: string
  ready(): Promise<boolean>
  close(): Promise<void>
}

/** Owns the Runtime and Authentication resources shared by managed interfaces. */
export async function createManagedResources(
  config: ApplicationConfig,
  options: { readonly root?: string; readonly production?: boolean; readonly developmentPort?: number } = {},
): Promise<ManagedResources> {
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

  let runtime: Runtime | undefined
  let authentication: Authentication | undefined
  let closing: Promise<void> | undefined
  try {
    runtime = await createApplicationRuntime({ ...config, logger }, options.root ? { root: options.root } : {})
    if (production && runtime.schema.models.some(model => model.upload?.storage === 'local') &&
      !config.storage?.some(provider => provider.id === 'local' && provider.durable === true)) {
      throw new OperationError('INVALID_CONFIG', 'Production LocalStorage requires an explicitly configured durable filesystem provider.')
    }
    authentication = createAuthentication({
      ...config.authentication,
      databaseUrl: config.database.url,
      baseURL: origin.origin,
      trustedOrigins: config.authentication?.trustedOrigins ?? [origin.origin],
      availablePermissions: runtime.permissions.all().map(permission => permission.id),
      secret: config.authentication?.secret ?? process.env.BETTER_AUTH_SECRET,
      production,
      logger,
      email: createAuthenticationEmailService(runtime.email, config.authentication?.email),
      ...(config.remoteMcp ? { remote: config.remoteMcp } : {}),
    })
    const [ready, authStatus, migration] = await Promise.all([
      runtime.ready(), authentication.status(), runtime.database?.operations?.migrationStatus(),
    ])
    if (!ready.ready) throw new OperationError('DATABASE_OPERATION_ERROR', 'The application database is not ready.')
    if (authStatus.schema !== 'available') throw new OperationError('DATABASE_MIGRATION_ERROR', 'The authentication schema is unavailable; apply application migrations before starting the application.')
    if (migration && migration.state !== 'up-to-date') throw new OperationError('DATABASE_MIGRATION_ERROR', `Migration history is ${migration.state}. Apply reviewed application migrations before starting the application.`)
  } catch (error) {
    await Promise.allSettled([runtime?.close(), authentication?.close()])
    throw error
  }

  return Object.freeze({
    runtime: runtime!,
    authentication: authentication!,
    origin: origin.origin,
    async ready() {
      const [database, auth] = await Promise.all([runtime!.ready(), authentication!.status()])
      return database.ready && auth.schema === 'available'
    },
    close(): Promise<void> {
      return closing ??= (async () => {
        const results = await Promise.allSettled([runtime!.close(), authentication!.close()])
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failure) throw failure.reason
      })()
    },
  })
}

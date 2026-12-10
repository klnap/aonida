import { fieldPermissionId, OperationError, principalActor } from '@aonida/backend'
import type { LocalTransactionAPI, OperationContext, TrustedPrincipal } from '@aonida/backend'
import { createAuthentication } from '@aonida/database-postgres/authentication'
import type { PrincipalResult } from '@aonida/database-postgres/authentication'
import { jsonLogger } from '@aonida/backend'
import type { ApplicationConfig } from './config.js'
import { createApplicationRuntime } from './runtime.js'

type ContextInput<T> = T extends object ? Omit<T, 'context'> : T
type BoundService<T> = {
  readonly [K in keyof T]: T[K] extends (input: infer I) => infer O ? (input: ContextInput<I>) => O : never
}

export interface Context {
  readonly user?: Readonly<{ id: string; name: string; email: string }>
  readonly principal: TrustedPrincipal
  readonly locale?: string
  readonly documents: BoundService<Omit<LocalTransactionAPI, 'participate'>>
  readonly operations: {
    execute<Input, Output>(operation: Operation<Input, Output>, input: Input): Promise<Output>
  }
}

export interface Operation<Input, Output> {
  execute(args: { readonly input: Input; readonly ctx: Context }): Promise<Output> | Output
}

export interface Application {
  authenticate(request: Request): Promise<PrincipalResult>
  execute<Input, Output>(operation: Operation<Input, Output>, input: Input, options: { readonly principal: unknown; readonly locale?: string }): Promise<Output>
  close(): Promise<void>
}

/**
 * Creates a managed, non-HTTP application. Runtime declarations and PostgreSQL are composed here; Better Auth stays
 * outside generic Runtime. Each authorized operation receives one transaction-bound Context and fresh authorization.
 */
export async function createApplication(config: ApplicationConfig, options: { readonly root?: string; readonly production?: boolean } = {}): Promise<Application> {
  const logger = config.logger ?? jsonLogger()
  const production = options.production ?? process.env.NODE_ENV === 'production'
  const originValue = config.authentication?.baseURL ?? process.env.AUTH_BASE_URL ??
    (production ? undefined : 'http://127.0.0.1:4178')
  if (!originValue) throw new OperationError('INVALID_CONFIG', 'Production requires authentication.baseURL or AUTH_BASE_URL with the public HTTPS origin.')
  let origin: URL
  try { origin = new URL(originValue) }
  catch { throw new OperationError('INVALID_CONFIG', 'The authentication base URL must be an absolute HTTP(S) origin.') }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || production && origin.protocol !== 'https:') {
    throw new OperationError('INVALID_CONFIG', 'The authentication base URL must be an HTTP(S) origin without credentials or a path; production requires HTTPS.')
  }
  const runtime = await createApplicationRuntime({ ...config, logger }, options.root ? { root: options.root } : {})
  let authentication: ReturnType<typeof createAuthentication> | undefined
  let lifecycle: 'active' | 'closing' | 'closed' = 'active'
  const executions = new Set<Promise<unknown>>()
  let closing: Promise<void> | undefined
  const track = <T>(work: () => Promise<T>): Promise<T> => {
    if (lifecycle !== 'active') return Promise.reject(new OperationError('INVALID_OPERATION', 'The application is closing or closed.'))
    const pending = Promise.resolve().then(work)
    executions.add(pending)
    void pending.finally(() => executions.delete(pending)).catch(() => undefined)
    return pending
  }
  try {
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
      email: runtime.email,
      ...(config.remoteMcp ? { remote: config.remoteMcp } : {}),
    })
    const [ready, authStatus, migration] = await Promise.all([
      runtime.ready(), authentication.status(), runtime.database?.operations?.migrationStatus(),
    ])
    if (!ready.ready) throw new OperationError('DATABASE_OPERATION_ERROR', 'The application database is not ready.')
    if (authStatus.schema !== 'available') throw new OperationError('DATABASE_MIGRATION_ERROR', 'The authentication schema is unavailable; apply application migrations before starting the application.')
    if (migration && migration.state !== 'up-to-date') throw new OperationError('DATABASE_MIGRATION_ERROR', `Migration history is ${migration.state}. Apply reviewed application migrations before starting the application.`)
  } catch (error) {
    await Promise.allSettled([runtime.close(), authentication?.close()])
    throw error
  }

  const execute = <Input, Output>(operation: Operation<Input, Output>, input: Input, execution: { readonly principal: unknown; readonly locale?: string }): Promise<Output> => {
    return track(async () => {
      const current = await authentication!.currentPrincipal(execution.principal)
      if (!current) throw new OperationError('RECORD_ACCESS_DENIED', 'A current trusted principal is required for application execution.')
      const operationContext = await resolveOperationContext(current)
      let contextActive = true
      try {
        return await runtime.api.transaction(async transaction => {
          const ctx = makeContext(transaction, operationContext, current, execution.locale, () => contextActive)
          return transaction.participate(() => operation.execute({ input, ctx }))
        })
      } finally { contextActive = false }
    })
  }

  async function resolveOperationContext(principal: TrustedPrincipal): Promise<OperationContext> {
    if (principal.type === 'user') {
      const userId = principal.id.replace(/^user:/, '')
      const access = await runtime.accessManagement.resolveUser(userId)
      if (!access || access.status !== 'active') throw new OperationError('RECORD_ACCESS_DENIED', 'The initiating user is no longer active.')
      return Object.freeze({ source: 'local-api', actor: principalActor(principal), authorization: Object.freeze({
        roles: Object.freeze(access.roles.map(role => role.id)), permissions: Object.freeze([...access.permissions]), owner: access.owner,
      }) })
    }
    const access = principal.access
    const fieldPermissions = principal.type === 'machine' ? (access.fields ?? []).flatMap(grant => grant.fields.flatMap(field => [
      ...(field.read ? [fieldPermissionId(grant.model, field.path, 'read')] : []),
      ...(field.write ? [fieldPermissionId(grant.model, field.path, 'write')] : []),
    ])) : []
    return Object.freeze({ source: 'local-api', actor: principalActor(principal), authorization: Object.freeze({
      roles: Object.freeze([]), permissions: Object.freeze([...new Set([...access.permissions, ...fieldPermissions])]), owner: false,
      models: access.models, locales: access.locales,
    }) })
  }

  function makeContext(transaction: LocalTransactionAPI, operationContext: OperationContext, principal: TrustedPrincipal, locale: string | undefined, isActive: () => boolean): Context {
    const documents = new Proxy(transaction, {
      get(target, property, receiver) {
        if (property === 'participate') return undefined
        const method = Reflect.get(target, property, receiver) as unknown
        if (!Object.hasOwn(target, property) || typeof method !== 'function') return method
        return (input: unknown) => {
          if (!isActive()) return Promise.reject(new OperationError('INVALID_OPERATION', 'This execution context is no longer active.'))
          if (!input || typeof input !== 'object' || Array.isArray(input)) throw new OperationError('INVALID_OPERATION', 'A document service input must be an object.')
          return Reflect.apply(method, target, [{ ...input, ...(locale ? { locale: (input as { locale?: string }).locale ?? locale } : {}), context: operationContext }])
        }
      },
    }) as BoundService<Omit<LocalTransactionAPI, 'participate'>>
    let ctx!: Context
    const user = principal.type === 'user' ? Object.freeze({ id: principal.id, name: principal.name, email: principal.email }) : undefined
    ctx = Object.freeze({
      ...(user ? { user } : {}), principal,
      ...(locale ? { locale } : {}),
      documents,
      operations: Object.freeze({
        execute: async <Input, Output>(operation: Operation<Input, Output>, input: Input): Promise<Output> => {
          if (!isActive()) throw new OperationError('INVALID_OPERATION', 'This execution context is no longer active.')
          return transaction.participate(() => operation.execute({ input, ctx }))
        },
      }),
    })
    return ctx
  }

  const close = (): Promise<void> => closing ??= (async () => {
    lifecycle = 'closing'
    while (executions.size) await Promise.allSettled([...executions])
    const results = await Promise.allSettled([runtime.close(), authentication?.close()])
    lifecycle = 'closed'
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed) throw failed.reason
  })()
  return Object.freeze({
    authenticate(request: Request) {
      return track(() => authentication!.principal(request))
    },
    execute,
    close,
  })
}

import { fieldPermissionId, OperationError, principalActor } from '@aonida/runtime'
import type { LocalTransactionAPI, OperationContext, TrustedPrincipal } from '@aonida/runtime'
import type { PrincipalResult } from '@aonida/modules/auth'
import type { ApplicationConfig } from './config.js'
import { createManagedResources } from './resources.js'
import type { ManagedResources } from './resources.js'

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
  const { application } = await createManagedApplication(config, options)
  return application
}

interface ManagedApplication extends ManagedResources {
  readonly application: Application
  dispatch<T>(work: () => T | Promise<T>): Promise<T>
  processJobs: ManagedResources['runtime']['jobs']['processBatch']
}

/** Framework entry points share application admission and shutdown. */
export async function createManagedApplication(config: ApplicationConfig, options: { readonly root?: string; readonly production?: boolean; readonly developmentPort?: number } = {}): Promise<ManagedApplication> {
  const resources = await createManagedResources(config, options)
  const { runtime, authentication } = resources
  let lifecycle: 'active' | 'closing' | 'closed' = 'active'
  const executions = new Set<Promise<unknown>>()
  let closing: Promise<void> | undefined
  const track = <T>(work: () => T | Promise<T>): Promise<T> => {
    if (lifecycle !== 'active') return Promise.reject(new OperationError('INVALID_OPERATION', 'The application is closing or closed.'))
    const pending = Promise.resolve().then(work)
    executions.add(pending)
    void pending.finally(() => executions.delete(pending)).catch(() => undefined)
    return pending
  }
  const execute = <Input, Output>(operation: Operation<Input, Output>, input: Input, execution: { readonly principal: unknown; readonly locale?: string }): Promise<Output> => {
    return track(async () => {
      const current = await authentication.currentPrincipal(execution.principal)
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
        roles: Object.freeze(access.roles.map(role => role.id)), permissions: Object.freeze([...access.permissions]), superAdmin: access.superAdmin,
      }) })
    }
    const access = principal.access
    const fieldPermissions = principal.type === 'machine' ? (access.fields ?? []).flatMap(grant => grant.fields.flatMap(field => [
      ...(field.read ? [fieldPermissionId(grant.model, field.path, 'read')] : []),
      ...(field.write ? [fieldPermissionId(grant.model, field.path, 'write')] : []),
    ])) : []
    return Object.freeze({ source: 'local-api', actor: principalActor(principal), authorization: Object.freeze({
      roles: Object.freeze([]), permissions: Object.freeze([...new Set([...access.permissions, ...fieldPermissions])]), superAdmin: false,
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
    lifecycle = 'closed'
    await resources.close()
  })()
  const application: Application = Object.freeze({
    authenticate(request: Request) {
      return track(() => authentication.principal(request))
    },
    execute,
    close,
  })
  return Object.freeze({
    application,
    runtime,
    authentication,
    origin: resources.origin,
    dispatch: track,
    ready: resources.ready,
    processJobs: (input?: Parameters<typeof runtime.jobs.processBatch>[0]) => track(() => runtime.jobs.processBatch(input)),
    close,
  })
}

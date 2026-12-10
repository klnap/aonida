import { OperationError } from '@aonida/runtime'
import type { JobsAPI, LocalTransactionAPI, OperationContext, TrustedPrincipal } from '@aonida/runtime'
import { allSecretFieldPermissions, authorizeApplicationDocument, principalOperationContext } from '@aonida/runtime/internal'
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
  readonly documents: BoundService<Omit<LocalTransactionAPI, 'participate' | 'hasRecordAccess'>>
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
  /** Process a bounded native job batch for a trusted worker or wakeup provider. */
  readonly processJobs: JobsAPI['processBatch']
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
  runRequest<T>(principal: unknown, source: 'studio' | 'local-api', work: (principal: TrustedPrincipal | undefined) => T | Promise<T>): Promise<T>
}

/** Framework entry points share application admission and shutdown. */
export async function createManagedApplication(config: ApplicationConfig, options: { readonly root?: string; readonly production?: boolean; readonly developmentPort?: number } = {}): Promise<ManagedApplication> {
  const resources = await createManagedResources(config, options)
  const { runtime, authentication } = resources
  let lifecycle: 'active' | 'closing' | 'closed' = 'active'
  const executions = new Set<Promise<unknown>>()
  const jobShutdown = new AbortController()
  let closing: Promise<void> | undefined
  const track = <T>(work: () => T | Promise<T>): Promise<T> => {
    if (lifecycle !== 'active') return Promise.reject(new OperationError('INVALID_OPERATION', 'The application is closing or closed.'))
    const pending = Promise.resolve().then(work)
    executions.add(pending)
    void pending.finally(() => executions.delete(pending)).catch(() => undefined)
    return pending
  }
  const inPrincipalScope = async <T>(principalInput: unknown, source: 'local-api' | 'studio', work: (principal: TrustedPrincipal, context: OperationContext) => T | Promise<T>): Promise<T> => {
    const principal = await authentication.currentPrincipal(principalInput)
    if (!principal) throw new OperationError('RECORD_ACCESS_DENIED', 'A current trusted principal is required for application execution.')
    const context = await resolveOperationContext(principal, source)
    return runtime.execution.run({ principal, context }, () => work(principal, context))
  }

  const runRequest: ManagedApplication['runRequest'] = (principal, source, work) => {
    if (principal === undefined) {
      if (source !== 'local-api') return Promise.reject(new OperationError('RECORD_ACCESS_DENIED', 'An authenticated principal is required for this request.'))
      return runtime.execution.run({ context: { source: 'local-api' } }, () => work(undefined))
    }
    return inPrincipalScope(principal, source, current => work(current))
  }

  const execute = <Input, Output>(operation: Operation<Input, Output>, input: Input, execution: { readonly principal: unknown; readonly locale?: string }): Promise<Output> => {
    if (runtime.execution.current()) return Promise.reject(new OperationError('INVALID_OPERATION', 'Use the active execution context for nested operations.'))
    return track(() => inPrincipalScope(execution.principal, 'local-api', async (current, operationContext) => {
      let contextActive = true
      try {
        return await runtime.api.transaction(async transaction => {
          const ctx = makeContext(transaction, operationContext, current, execution.locale, () => contextActive)
          return transaction.participate(() => operation.execute({ input, ctx }))
        })
      } finally { contextActive = false }
    }))
  }

  async function resolveOperationContext(principal: TrustedPrincipal, source: 'local-api' | 'studio'): Promise<OperationContext> {
    if (principal.type === 'user') {
      const userId = principal.id.replace(/^user:/, '')
      const access = await runtime.accessManagement.resolveUser(userId)
      if (!access || access.status !== 'active') throw new OperationError('RECORD_ACCESS_DENIED', 'The initiating user is no longer active.')
      return principalOperationContext({ ...principal, superAdmin: access.superAdmin,
        roles: access.roles.map(role => role.id), permissions: access.permissions }, source)
    }
    return principalOperationContext(principal, source, allSecretFieldPermissions(runtime.schema.models, principal))
  }

  function makeContext(transaction: LocalTransactionAPI, operationContext: OperationContext, principal: TrustedPrincipal, locale: string | undefined, isActive: () => boolean): Context {
    const { participate, hasRecordAccess: _hasRecordAccess, ...services } = transaction
    const documents = Object.freeze(Object.fromEntries(Object.entries(services).map(([name, method]) => [
      name, (input: unknown) => {
        if (!isActive()) return Promise.reject(new OperationError('INVALID_OPERATION', 'This execution context is no longer active.'))
        return participate(async () => {
          if (!input || typeof input !== 'object' || Array.isArray(input)) throw new OperationError('INVALID_OPERATION', 'A document service input must be an object.')
          const bound = { ...input, ...(locale ? { locale: (input as { locale?: string }).locale ?? locale } : {}), context: operationContext }
          const project = authorizeApplicationDocument(name as keyof typeof services, bound, principal, runtime.schema.models)
          const result = await Reflect.apply(method, transaction, [bound])
          return project ? project(result) : result
        })
      },
    ]))) as Context['documents']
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
    jobShutdown.abort(new Error('The application is shutting down.'))
    while (executions.size) await Promise.allSettled([...executions])
    lifecycle = 'closed'
    await resources.close()
  })()
  const application: Application = Object.freeze({
    authenticate(request: Request) {
      return track(() => authentication.principal(request))
    },
    processJobs: (input?: Parameters<JobsAPI['processBatch']>[0]) => track(() => runtime.jobs.processBatch({
      ...input, signal: input?.signal ? AbortSignal.any([jobShutdown.signal, input.signal]) : jobShutdown.signal,
    })),
    execute,
    close,
  })
  return Object.freeze({
    application,
    runtime,
    authentication,
    origin: resources.origin,
    dispatch: track,
    runRequest,
    ready: resources.ready,
    close,
  })
}

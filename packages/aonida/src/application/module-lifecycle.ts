import { executionView, withinApp } from './runtime.js'
import { validMethods } from '../models/module-definition.js'
import { OperationError } from '../errors.js'
import type { Module } from '../models/types.js'
import type { App, AppAPI } from './instance.js'

type Dispose = () => void | Promise<void>
type Resolver = App['module']

interface ModuleLifecycle {
  initialize(modules: readonly Module[], host: App, signal: AbortSignal,
    track?: (pending: Promise<unknown>) => void, resources?: ReadonlyMap<string, object>): Promise<void>
  close(): Promise<void>
  view(owner: string): App
  readonly resolver: Resolver
  operationOwner(name: string): string | undefined
}

/** Only this host owns the facade index. */
export function createModuleLifecycle(
  disabled: readonly string[] = [],
  cacheFor?: (owner: string) => App['cache'],
  limitFor?: (owner: string) => App['rateLimit'],
): ModuleLifecycle {
  const disposers: Dispose[][] = []
  const facades = new Map<string, object>()
  const views = new Map<string, App>()
  const callers = new WeakMap<App, Module>()
  const operations = new Map<string, string>()
  const inactive = new Set(disabled)
  let phase: 'starting' | 'ready' | 'failed' | 'closed' = 'starting'
  let closing: Promise<void> | undefined

  function view(owner: string): App {
    const app = views.get(owner)
    if (!app || phase === 'closed' || phase === 'failed') unavailable(owner)
    return app
  }

  function unavailable(name: string): never {
    throw new OperationError(
      'MODULE_NOT_INITIALIZED',
      `Module "${name}" is unavailable while the application is ${phase}.`,
    )
  }

  function resolverFor(owner?: Module): Resolver {
    const required = new Set(owner?.modules?.required)
    const optional = new Set(owner?.modules?.optional)
    function lookup(name: string) {
      if (owner && !required.has(name) && !optional.has(name)) {
        throw new OperationError(
          'MODULE_DEPENDENCY_NOT_DECLARED',
          `Module "${owner.name}" must declare "${name}" in modules.required or modules.optional.`,
        )
      }
      if (phase !== 'ready' && !(phase === 'starting' && required.has(name) && facades.has(name)))
        unavailable(name)
      return facades.get(name)
    }
    return Object.freeze({
      has: (name: string) => lookup(name) !== undefined,
      get(name: string) {
        const api = lookup(name)
        if (!api)
          throw new OperationError(
            inactive.has(name) ? 'MODULE_DISABLED' : 'MODULE_NOT_FOUND',
            `Module "${name}" is ${inactive.has(name) ? 'disabled' : 'not registered'}.`,
          )
        return api
      },
      optional(name: string, callback?: (api: unknown) => unknown) {
        const api = lookup(name)
        return api && callback ? callback(api) : api
      },
    }) as Resolver
  }

  function scopedApp(owner: Module, host: App): App {
    const modules = resolverFor(owner)
    const execute: AppAPI['execute'] = ((
      request: string | { name: string },
      input: unknown,
      options?: { actor?: unknown; locale?: string },
    ) => {
      const name = typeof request === 'string' ? request : request.name
      if (operations.get(name) !== owner.name)
        return Promise.reject(
          new OperationError(
            'MODULE_DEPENDENCY_NOT_DECLARED',
            `Module "${owner.name}" may execute only its own registered operations. Use a public module API.`,
          ),
        )
      return typeof request === 'string'
        ? host.api.execute(request, input, options)
        : host.api.execute(
            request as import('./instance.js').Operation<unknown, unknown>,
            input,
            options,
          )
    }) as AppAPI['execute']
    const events: App['events'] = {
      emit: host.events?.emit,
      on: (event, handler, options) =>
        host.events.on(event, (context) => withinApp(host, () => handler({ ...context, app: view(owner.name) }), view(owner.name)), options),
    }
    const workerOnly = async (): Promise<never> => {
      throw new OperationError(
        'INVALID_OPERATION',
        'Only the application host may manage workers or shut down the application.',
      )
    }
    // Never let an owner replace a resolver by registering an operation or event handler.
    return Object.freeze({
      ...host,
      rateLimit: limitFor?.(owner.name) ?? host.rateLimit,
      cache: cacheFor?.(owner.name) ?? host.cache,
      close: workerOnly,
      processJobs: workerOnly,
      processOutbox: workerOnly,
      jobs: Object.freeze({ ...host.jobs, processBatch: workerOnly }),
      module: modules,
      api: Object.freeze({ ...host.api, execute }),
      events: Object.freeze(events),
    })
  }

  async function initialize(
    modules: readonly Module[],
    host: App,
    signal: AbortSignal,
    track: (pending: Promise<unknown>) => void = () => {},
    resources: ReadonlyMap<string, object> = new Map(),
  ) {
    try {
      for (const owner of modules) {
        for (const operation of owner.operations ?? []) operations.set(operation.name, owner.name)
        views.set(owner.name, scopedApp(owner, host))
        callers.set(view(owner.name), owner)
      }
      for (const owner of modules) {
        const app = view(owner.name)
        const ownedCall = <T>(work: () => T) => withinApp(host, work, app)
        const owned: Dispose[] = []
        disposers.push(owned)
        const onDispose = (dispose: Dispose) => {
          if (typeof dispose !== 'function')
            throw new TypeError('Expected a module disposer function.')
          if (phase === 'closed' || phase === 'failed') unavailable(owner.name)
          owned.push(() => ownedCall(dispose))
        }
        const context = {
          app,
          module: app.module,
          options: owner.options ?? Object.freeze({}),
          onDispose,
          signal,
        }
        const dispose = await ownedCall(() => owner.setup?.(context))
        if (dispose !== undefined && typeof dispose !== 'function') {
          throw new TypeError(
            `Module "${owner.name}" setup must return a disposer function or undefined.`,
          )
        }
        if (dispose) onDispose(dispose)
        const methods = owner.services ?? {}
        if (!validMethods(methods))
          throw new OperationError('MODULE_INITIALIZATION_FAILED', 'Module services must be functions.')
        const receiver = Object.freeze({ ...resources.get(owner.name), ...context })
        const facade: Record<string, unknown> = Object.create(null)
        for (const [name, method] of Object.entries(methods)) {
          facade[name] = (...args: unknown[]) => {
            if (phase !== 'ready' || signal.aborted) unavailable(owner.name)
            const caller = callers.get(executionView(host) ?? host)
            if (caller && caller !== owner && !caller.modules?.required?.includes(owner.name) && !caller.modules?.optional?.includes(owner.name))
              throw new OperationError("MODULE_DEPENDENCY_NOT_DECLARED", `Module "${caller.name}" must declare "${owner.name}".`)
            const result: unknown = ownedCall(() => Reflect.apply(method, receiver, args))
            if (result instanceof Promise) track(result)
            return result
          }
        }
        facades.set(owner.name, Object.freeze(facade))
        for (const subscribe of owner.subscriptions ?? []) {
          const unsubscribe = ownedCall(() => subscribe(app))
          if (unsubscribe) onDispose(unsubscribe)
        }
      }
      phase = 'ready'
    } catch (error) {
      phase = 'failed'
      throw error
    }
  }

  function close() {
    phase = 'closed'
    facades.clear()
    views.clear()
    return (closing ??= disposeModules(disposers.splice(0).flat()))
  }

  return {
    initialize,
    close,
    view,
    resolver: resolverFor(),
    operationOwner: (name: string) => operations.get(name),
  }
}

async function disposeModules(disposers: Dispose[]): Promise<void> {
  const failures: unknown[] = []
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      await dispose()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length)
    throw new AggregateError(failures, 'One or more modules failed to shut down.')
}

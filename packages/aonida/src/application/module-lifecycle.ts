import type { App } from './instance.js'
import type { Module } from '../models/types.js'

type Dispose = () => void | Promise<void>

/** The host owns cleanup even when setup only completed for a prefix of modules. */
export function createModuleLifecycle() {
  const disposers: Dispose[] = []
  let closing: Promise<void> | undefined

  async function initialize(modules: readonly Module[], app: App, signal: AbortSignal) {
    for (const module of modules) {
      const dispose = await module.setup?.({ app, signal })
      if (dispose !== undefined && typeof dispose !== 'function')
        throw new TypeError(
          `Module "${module.name}" setup must return a disposer function or undefined.`,
        )
      if (dispose) disposers.push(dispose)
      for (const subscribe of module.subscriptions ?? []) {
        const unsubscribe = subscribe(app)
        if (unsubscribe) disposers.push(unsubscribe)
      }
    }
  }

  function close() {
    return (closing ??= disposeModules(disposers))
  }

  return { initialize, close }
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

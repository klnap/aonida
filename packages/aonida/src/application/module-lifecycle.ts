import type { App } from './instance.js'
import type { Module } from '../models/types.js'

type Dispose = () => void | Promise<void>

/** Initialize module-owned resources in dependency order and release them in reverse order. */
export async function initializeModules(
  modules: readonly Module[],
  app: App,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  const disposers: Dispose[] = []
  try {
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
  } catch (error) {
    const cleanupFailures = await disposeModules(disposers)
    if (cleanupFailures.length)
      throw new AggregateError(
        [error, ...cleanupFailures],
        'Module initialization failed and one or more initialized modules failed to clean up.',
      )
    throw error
  }

  let closing: Promise<void> | undefined
  return () =>
    (closing ??= (async () => {
      const failures = await disposeModules(disposers)
      if (failures.length)
        throw new AggregateError(failures, 'One or more modules failed to shut down.')
    })())
}

async function disposeModules(disposers: Dispose[]): Promise<unknown[]> {
  const failures: unknown[] = []
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      await dispose()
    } catch (error) {
      failures.push(error)
    }
  }
  return failures
}

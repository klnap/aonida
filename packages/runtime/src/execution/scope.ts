import { AsyncLocalStorage } from 'node:async_hooks'

/** One execution scope per application instance. Retained async work loses access when the admitted operation settles. */
export function createExecutionScope<Context>() {
  const local = new AsyncLocalStorage<{ readonly context: Context; active: boolean }>()
  return {
    current(): Context | undefined {
      const current = local.getStore()
      return current?.active ? current.context : undefined
    },
    run<T>(context: Context, execute: () => T | Promise<T>): Promise<T> {
      const execution = { context, active: true }
      return local.run(execution, async () => {
        try { return await execute() }
        finally { execution.active = false }
      })
    },
  }
}

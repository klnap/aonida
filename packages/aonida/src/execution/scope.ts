import { AsyncLocalStorage } from 'node:async_hooks'

// A detached continuation must never promote transaction-local data to a shared result.
const transactions = new AsyncLocalStorage<boolean>()
export const transactionActive = () => transactions.getStore() === true
export const inDatabaseTransaction = <T>(work: () => T) => transactions.run(true, work)

/** One execution scope per application instance. Retained async work loses access when the admitted operation settles. */
export function createExecutionScope<Context>(bind?: <T>(context: Context, execute: () => T | Promise<T>) => T | Promise<T>) {
  const local = new AsyncLocalStorage<{ readonly context: Context; active: boolean }>()
  return {
    entered: () => !!local.getStore(),
    current(): Context | undefined {
      const current = local.getStore()
      return current?.active ? current.context : undefined
    },
    run<T>(context: Context, execute: () => T | Promise<T>): Promise<T> {
      const execution = { context, active: true }
      return local.run(execution, async () => {
        try { return await (bind ? bind(context, execute) : execute()) }
        finally { execution.active = false }
      })
    },
  }
}

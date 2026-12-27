import { AsyncLocalStorage } from 'node:async_hooks'

// A detached continuation must never promote transaction-local data to a shared result.
const transactions = new AsyncLocalStorage<boolean>()
export const transactionActive = () => transactions.getStore() === true
export const inDatabaseTransaction = <T>(work: () => T) => transactions.run(true, work)

/** One execution scope per application instance. Retained async work loses access when the admitted operation settles. */
export function createExecutionScope<Context>(bind?: <T>(context: Context, execute: () => T | Promise<T>) => T | Promise<T>) {
  const local = new AsyncLocalStorage<{ context?: Context } | undefined>()
  return {
    entered: () => !!local.getStore(),
    current(): Context | undefined {
      return local.getStore()?.context
    },
    /** Start host background work without copying request credentials or transport. */
    outside<T>(work: () => T): T {
      return local.run(undefined, work)
    },
    run<T>(context: Context, execute: () => T | Promise<T>): Promise<T> {
      const execution: { context?: Context } = { context }
      return local.run(execution, async () => {
        try { return await (bind ? bind(context, execute) : execute()) }
        finally {
          // Keep entered() true in detached callbacks without retaining the request.
          delete execution.context
        }
      })
    },
  }
}

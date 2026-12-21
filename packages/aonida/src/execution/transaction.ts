import { inDatabaseTransaction } from './scope.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseAdapter, DatabaseTransaction } from '../database/types.js'
import { OperationError } from "../errors.js"

export type AfterCommit = () => Promise<void>

export async function runTransaction<T>(
  adapter: Pick<DatabaseAdapter, 'transaction'>,
  work: (transaction: DatabaseTransaction, afterCommit: AfterCommit[]) => Promise<T>,
): Promise<T> {
  const afterCommit: AfterCommit[] = []
  const result = await adapter.transaction(transaction => inDatabaseTransaction(() => work(transaction, afterCommit)))
  try {
    for (const effect of afterCommit) await effect()
  } catch (cause) {
    throw new OperationError('AFTER_COMMIT_FAILED', 'The transaction committed but a follow-up action failed.', { cause, outcome: 'committed' })
  }
  return result
}

/** Admit work synchronously and drain it before returning control to the transaction owner. */
export async function settleTransactionWork<Handle extends object, T>(
  handle: Handle,
  callback: (scoped: Handle) => Promise<T>,
): Promise<T> {
  const operationScope = new AsyncLocalStorage<{ active: boolean }>()
  const pending = new Set<Promise<unknown>>()
  const failures: unknown[] = []
  let state: 'active' | 'closing' | 'closed' = 'active'
  const scoped = new Proxy(handle, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver) as unknown
      if (!Object.hasOwn(target, property) || typeof method !== 'function') return method
      return (...args: unknown[]) => {
        if (state === 'closed' || state === 'closing' && !operationScope.getStore()?.active) {
          return Promise.reject(new OperationError('INVALID_OPERATION', 'This transaction execution is no longer accepting operations.'))
        }
        const scope = { active: true }
        const operation = operationScope.run(scope, () => Promise.resolve().then(() => Reflect.apply(method, target, args)))
        pending.add(operation)
        void operation.then(
          () => { scope.active = false; pending.delete(operation) },
          error => { scope.active = false; failures.push(error); pending.delete(operation) },
        )
        return operation
      }
    },
  })

  let outcome: { result: T } | { error: unknown }
  try {
    outcome = { result: await callback(scoped) }
  } catch (error) {
    outcome = { error }
  }
  state = 'closing'
  while (pending.size) await Promise.allSettled([...pending])
  state = 'closed'
  if ('error' in outcome) throw outcome.error
  if (failures.length) throw failures[0]
  return outcome.result
}

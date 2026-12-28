import { inDatabaseTransaction } from './scope.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseAdapter, DatabaseTransaction } from '../database/types.js'
import { OperationError } from "../errors.js"

export type AfterCommit = () => Promise<void>

/** Internal, model-level evidence. Never include document IDs or mutation payloads. */
type Changes = { models: Set<string>; overflow: boolean }
const capture = new AsyncLocalStorage<Changes>()
const pendingChanges = new WeakMap<AfterCommit[], Changes>()
const emptyChanges = (): Changes => ({ models: new Set(), overflow: false })
function mergeChanges(target: Changes, source: Changes) {
  target.overflow ||= source.overflow
  for (const model of source.models) {
    if (target.models.size < 64) target.models.add(model)
    else if (!target.models.has(model)) target.overflow = true
  }
}

/** Scope to one trusted operation. Publication is deferred until the adapter commits. */
export async function collectCommittedModels<T>(work: () => Promise<T>) {
  const changes = emptyChanges()
  const result = await capture.run(changes, work)
  return { result, models: [...changes.models], overflow: changes.overflow }
}

export function recordModelChange(queue: AfterCommit[], model: string) {
  if (!capture.getStore()) return
  let changes = pendingChanges.get(queue)
  if (!changes) pendingChanges.set(queue, changes = emptyChanges())
  if (changes.models.size < 64) changes.models.add(model)
  else if (!changes.models.has(model)) changes.overflow = true
}

export function acceptSavepoint(parent: AfterCommit[], child: AfterCommit[]) {
  parent.push(...child)
  const changes = pendingChanges.get(child)
  if (!changes) return
  const existing = pendingChanges.get(parent)
  if (existing) mergeChanges(existing, changes)
  else pendingChanges.set(parent, changes)
}

export async function runTransaction<T>(
  adapter: Pick<DatabaseAdapter, 'transaction'>,
  work: (transaction: DatabaseTransaction, afterCommit: AfterCommit[]) => Promise<T>,
  trace?: import('../logging.js').Logger,
): Promise<T> {
  const afterCommit: AfterCommit[] = []
  const result = await adapter.transaction(transaction => inDatabaseTransaction(() => work(transaction, afterCommit)))
  const target = capture.getStore()
  const committed = pendingChanges.get(afterCommit)
  if (target && committed) mergeChanges(target, committed)
  const started = trace && afterCommit.length ? performance.now() : 0
  try {
    for (const effect of afterCommit) await effect()
  } catch (cause) {
    try {
      trace?.({ level: 'error', component: 'transaction', event: 'afterCommit', outcome: 'committed',
        code: 'AFTER_COMMIT_FAILED', durationMs: performance.now() - started })
    } catch { /* Preserve the original committed outcome. */ }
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

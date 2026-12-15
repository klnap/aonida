import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { WorkflowSnapshot } from './contracts.js'

export class Incompatible extends Error { readonly incompatible = true }
export class Blocked extends Error { readonly blocked = true }

export function encode(value: unknown, limit = 65536): string {
  const json = JSON.stringify(value)
  if (!json || Buffer.byteLength(json) > limit || !isDeepStrictEqual(JSON.parse(json), value))
    throw new TypeError('Expected bounded, lossless JSON.')
  return json
}
export function digest(value: unknown): string {
  const json = JSON.parse(encode(value, 1048576))
  return createHash('sha256').update(JSON.stringify(json, (_, child) =>
    child && typeof child === 'object' && !Array.isArray(child)
      ? Object.fromEntries(Object.keys(child).sort().map(key => [key, child[key]])) : child)).digest('hex')
}
export function schemaIdentity(parser: unknown, io: 'input'|'output') {
  if (!parser || typeof parser !== 'object' || !('toJSONSchema' in parser) || typeof parser.toJSONSchema !== 'function') return null
  try { return digest(JSON.parse(JSON.stringify(parser.toJSONSchema({ io, unrepresentable: 'any' })))) }
  catch { return 'opaque' }
}
export interface Command {
  key: string
  position: number
  spec: string
  mode: 'local' | 'external' | 'idempotent' | 'sleep' | 'event' | 'frame'
  done?: boolean
  result?: unknown
  undo?: { name: string; input: unknown; released?: boolean }
  due?: number
  token?: string
  entered?: boolean
}
export interface Attempt {
  key: string
  job: string
  deliveryAttempt: number
  failure?: 'ACCESS_DENIED' | 'ACTION_FAILED' | 'RETRY'
  started: number
  outcome: 'entered' | 'completed' | 'rolledBack' | 'unknown' | 'interrupted' | 'rejected'
}
export interface Run {
  id: string
  name: string
  version: number
  manifest: string
  input: unknown
  grant: { principal: string; permissions: string[]; roles: string[]; expires: number }
  status: WorkflowSnapshot<unknown>['status']
  job: string | null
  commands: Command[]
  attempts: Attempt[]
  output?: unknown
  error?: { attempt?: number; code: string; retryable: boolean; outcome: 'committed' | 'rolledBack' | 'notStarted' | 'unknown' }
  cancelled?: boolean
  resolutions?: { key: string; invocation?: number; request?: string; by: string; at: number; evidence: string; outcome: string }[]
}
export function committedEffect(command: Command) {
  return command.done && (command.mode === 'local' || command.mode === 'external' || command.mode === 'idempotent')
}
export function pendingUndo(run: Run) {
  return run.commands.slice().reverse().find(item => item.undo && !item.undo.released)
}
const businessAttempts = 3
export function exhaustedInterruptions(run: Run) {
  return run.attempts.filter(attempt => attempt.outcome === 'entered' &&
    run.attempts.filter(other => other.key === attempt.key).length >= businessAttempts)
}
export function mayRetry(mode: Command['mode'], transient: boolean, attempts: number) {
  return transient && (mode === 'local' || mode === 'idempotent') && attempts < businessAttempts
}
export function commandKey(path: readonly string[], label: string) {
  if (typeof label !== 'string' || !label || label.length > 180 || label.startsWith('$') || path.length > 16)
    throw new Incompatible('Invalid occurrence label or depth.')
  return JSON.stringify([...path, label])
}

// Select from durable attempts in admission order, never in completion order.
// Provider uncertainty is tracked independently by each command's entry flag.
export function recordFailure(run: Run, attempt: Attempt, code: NonNullable<Attempt['failure']>) {
  attempt.failure = code
  const failures = run.attempts.filter(a => a.job === attempt.job && a.deliveryAttempt === attempt.deliveryAttempt && a.failure)
  const denied = failures.find(a => a.outcome !== 'unknown' && a.failure === 'ACCESS_DENIED')
  const terminal = failures.find(a => a.outcome !== 'unknown' && a.failure === 'ACTION_FAILED')
  const selected = denied ?? terminal ?? failures.find(a => a.failure !== 'RETRY') ?? failures[0]!
  run.error = {
    attempt: run.attempts.indexOf(selected) + 1,
    code: selected.failure!,
    outcome: selected.outcome === 'unknown' ? 'unknown' : 'rolledBack',
    retryable: selected.failure === 'RETRY' || Boolean(denied && !terminal),
  }
}

export function failed(run: Run, code: string, retryable: boolean, undo: boolean) {
  const selected = run.error?.code === code && run.error.outcome === 'rolledBack' ? run.error : undefined
  run.error = selected
    ? { ...selected, retryable: retryable && (undo || selected.retryable) }
    : { code, retryable, outcome: code === 'IRREVERSIBLE' ? 'committed' : 'notStarted' }
  run.status = undo ? 'compensationFailed' : 'failed'
  run.job = null
}

import { ConfigurationError, OperationError } from './errors.js'
import type { ErrorCode } from './errors.js'

// One insertion, deletion, substitution or adjacent transposition. Never choose between ties.
export function suggestion(name: string, candidates: Iterable<string>): string | undefined {
  if (!/^[\w.:-]{3,100}$/.test(name)) return
  let match: string | undefined
  for (const candidate of candidates) {
    if (candidate === name) return
    if (!/^[\w.:-]{3,100}$/.test(candidate) || Math.abs(candidate.length - name.length) > 1) continue
    const [a, b] = name.length <= candidate.length ? [name, candidate] : [candidate, name]
    let i = 0
    while (i < a.length && a[i] === b[i]) i++
    const close = a.length < b.length ? a.slice(i) === b.slice(i + 1)
      : a.slice(i + 1) === b.slice(i + 1) ||
        a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
    if (!close) continue
    if (match && match !== candidate) return
    match = candidate
  }
  return match
}

// Available to local inspection only. Never include discovery metadata in public error serialization.
const hints = new WeakMap<OperationError, { subject: string; suggestion?: string }>()
export function declarationHint(error: OperationError) { return hints.get(error) }

export function unknownDeclaration(code: ErrorCode, message: string, subject: string, name: string, candidates: Iterable<string>): never {
  const hint = suggestion(name, candidates)
  const error = code === 'INVALID_CONFIG' ? new ConfigurationError(message) : new OperationError(code, message)
  if (/^[\w.$:[\]-]{1,200}$/.test(subject)) hints.set(error, { subject, ...(hint ? { suggestion: hint } : {}) })
  throw error
}

/** Closed declaration namespaces only. The key set must match the corresponding public type. */
export function checkKeys<T extends object>(input: T, subject: string, keys: Record<keyof T, true>) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ConfigurationError('Expected an object declaration.')
  for (const name of Object.keys(input)) {
    if (!Object.hasOwn(keys, name)) {
      const allowed = Object.keys(keys)
      const location = suggestion(name, allowed) ? `${subject}.${name}` : subject
      unknownDeclaration('INVALID_CONFIG', 'Unknown declaration property.', location, name, allowed)
    }
  }
}

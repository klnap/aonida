import { OperationError } from '../errors.js'

export interface Lifecycle {
  readonly drafts?: boolean | { readonly autosave?: boolean | { readonly interval: number } }
  readonly revisions?: boolean | { readonly max: number }
}
export interface CompiledLifecycle {
  readonly drafts: false | { readonly autosave: false | { readonly interval: number } }
  readonly revisions: false | { readonly max: number }
}

export function compileLifecycle(input: Lifecycle = {}): CompiledLifecycle {
  function invalid(): never {
    throw new OperationError('INVALID_MODEL', 'Invalid lifecycle settings. Use booleans or configure drafts.autosave.interval (250–60000 ms) and revisions.max (non-negative safe integer).')
  }
  function check(value: unknown, ...keys: string[]) {
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).some(key => !keys.includes(key))) invalid()
  }
  check(input, 'drafts', 'revisions')
  const { drafts = false, revisions = false } = input
  if (typeof drafts !== 'boolean') check(drafts, 'autosave')
  if (typeof revisions !== 'boolean') check(revisions, 'max')
  const autosave = typeof drafts === 'boolean' ? drafts : drafts.autosave ?? true
  if (typeof drafts === 'object' && drafts.autosave === null) invalid()
  if (typeof autosave !== 'boolean') check(autosave, 'interval')
  const interval = typeof autosave === 'boolean' ? 1200 : autosave.interval
  const max = typeof revisions === 'boolean' ? 0 : revisions.max
  if (!Number.isSafeInteger(interval) || interval < 250 || interval > 60000 || !Number.isSafeInteger(max) || max < 0) invalid()
  return { drafts: drafts && { autosave: autosave && { interval } }, revisions: revisions && { max } }
}

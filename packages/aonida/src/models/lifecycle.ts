import { OperationError } from '../errors.js'

export const lifecycleActions = ['create', 'update', 'delete', 'duplicate', 'publish', 'unpublish', 'restore', 'discardDraft'] as const
export type LifecycleAction = typeof lifecycleActions[number]
export type LifecycleActions = Readonly<Partial<Record<LifecycleAction, boolean>>>

export interface Lifecycle {
  readonly actions?: LifecycleActions
  readonly drafts?: boolean | { readonly autosave?: boolean | { readonly interval: number } | { readonly debounce: number; readonly maxWait?: number } }
  readonly revisions?: boolean | { readonly max: number; readonly maxAge?: `${number}d` }
}
export interface CompiledLifecycle {
  /** Unsupported actions are absent. A false value means the model disabled the action. */
  readonly actions?: LifecycleActions
  readonly drafts: false | { readonly autosave: false | { readonly interval: number; readonly maxWait?: number } }
  readonly revisions: false | { readonly max: number; readonly maxAge?: `${number}d` }
}

export function compileLifecycle(input: Lifecycle = {}, model: { singleton?: boolean; upload?: unknown; localization?: string } = {}): CompiledLifecycle {
  function invalid(): never {
    throw new OperationError('INVALID_MODEL', 'Invalid lifecycle settings. Use only known boolean actions. Use booleans or configure autosave debounce (250–60000 ms), optional maxWait, revision count and positive maxAge in days.')
  }
  function check(value: unknown, ...keys: string[]) {
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).some(key => !keys.includes(key))) invalid()
  }
  check(input, 'drafts', 'revisions', 'actions')
  const { actions = {} } = input
  check(actions, ...lifecycleActions)
  for (const [key, value] of Object.entries(actions)) {
    if (typeof value !== 'boolean') throw new OperationError('INVALID_MODEL', `Invalid lifecycle.actions.${key}. Expected a boolean.`)
  }
  const { drafts = false, revisions = false } = input
  if (typeof drafts !== 'boolean') check(drafts, 'autosave')
  if (typeof revisions !== 'boolean') check(revisions, 'max', 'maxAge')
  const autosave = typeof drafts === 'boolean' ? drafts : drafts.autosave ?? true
  if (typeof drafts === 'object' && drafts.autosave === null) invalid()
  if (typeof autosave !== 'boolean') {
    check(autosave, 'interval', 'debounce', 'maxWait')
    if ('interval' in autosave && ('debounce' in autosave || 'maxWait' in autosave)) invalid()
  }
  const interval = typeof autosave === 'boolean' ? 1200 : 'interval' in autosave ? autosave.interval : autosave.debounce
  const maxWait = typeof autosave === 'object' && 'maxWait' in autosave ? autosave.maxWait : undefined
  if (maxWait !== undefined && (!Number.isSafeInteger(maxWait) || maxWait < interval || maxWait > 2_147_483_647)) invalid()
  const maxAge = typeof revisions === 'boolean' ? undefined : revisions.maxAge
  if (maxAge !== undefined && (typeof maxAge !== 'string' || !/^[1-9][0-9]{0,5}d$/.test(maxAge))) invalid()
  const max = typeof revisions === 'boolean' ? 0 : revisions.max
  if (!Number.isSafeInteger(interval) || interval < 250 || interval > 60000 || !Number.isSafeInteger(max) || max < 0) invalid()
  const enabled: LifecycleActions = Object.freeze({
    create: actions.create ?? true,
    update: actions.update ?? true,
    ...(!model.singleton || model.localization !== 'none' ? { delete: actions.delete ?? true } : {}),
    ...(drafts && !model.singleton && !model.upload && { duplicate: actions.duplicate ?? true }),
    ...(drafts && { publish: actions.publish ?? true, unpublish: actions.unpublish ?? true, discardDraft: actions.discardDraft ?? true }),
    ...((revisions || !model.singleton && !model.upload) && { restore: actions.restore ?? true }),
  })
  return { actions: enabled, drafts: drafts && { autosave: autosave && { interval, ...(maxWait !== undefined && { maxWait }) } }, revisions: revisions && { max, ...(maxAge && { maxAge }) } }
}

// Capability and authorization checks stay with the operation that owns them.
export function requireLifecycleAction(model: { id: string; lifecycle: CompiledLifecycle }, action: LifecycleAction): void {
  const actions = model.lifecycle.actions
  if (actions?.[action] === false) {
    throw new OperationError('LIFECYCLE_ACTION_DISABLED', `Model "${model.id}" disables the "${action}" action.`, {
      params: { model: model.id, action },
    })
  }
  if (action === 'duplicate') requireLifecycleAction(model, 'create')
  if (action === 'restore') requireLifecycleAction(model, 'update')
}

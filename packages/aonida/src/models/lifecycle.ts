import { OperationError } from '../errors.js'

export const lifecycleActions = ['create', 'update', 'delete', 'duplicate', 'publish', 'unpublish', 'restore', 'discardDraft'] as const
export type LifecycleAction = typeof lifecycleActions[number]
export type LifecycleActions = Readonly<Partial<Record<LifecycleAction, boolean>>>

export interface Lifecycle {
  readonly actions?: LifecycleActions
  readonly drafts?: boolean | { readonly autosave?: boolean | { readonly interval: number } }
  readonly revisions?: boolean | { readonly max: number }
}
export interface CompiledLifecycle {
  /** Unsupported actions are absent. A false value means the model disabled the action. */
  readonly actions?: LifecycleActions
  readonly drafts: false | { readonly autosave: false | { readonly interval: number } }
  readonly revisions: false | { readonly max: number }
}

export function compileLifecycle(input: Lifecycle = {}, model: { singleton?: boolean; upload?: unknown; localization?: string } = {}): CompiledLifecycle {
  function invalid(): never {
    throw new OperationError('INVALID_MODEL', 'Invalid lifecycle settings. Use only known boolean actions. Use booleans or configure drafts.autosave.interval (250–60000 ms) and revisions.max (non-negative safe integer).')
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
  if (typeof revisions !== 'boolean') check(revisions, 'max')
  const autosave = typeof drafts === 'boolean' ? drafts : drafts.autosave ?? true
  if (typeof drafts === 'object' && drafts.autosave === null) invalid()
  if (typeof autosave !== 'boolean') check(autosave, 'interval')
  const interval = typeof autosave === 'boolean' ? 1200 : autosave.interval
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
  return { actions: enabled, drafts: drafts && { autosave: autosave && { interval } }, revisions: revisions && { max } }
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

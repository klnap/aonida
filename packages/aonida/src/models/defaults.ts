import { fail } from '../errors.js'
import { lifecycleActions, type Lifecycle } from './lifecycle.js'
import type { LocalizationMode, Model } from './types.js'

export type Clocks = { readonly createdAt?: boolean; readonly updatedAt?: boolean }
export interface ModelDefaults {
  readonly timestamps?: boolean | Clocks
  readonly localization?: boolean | LocalizationMode
  readonly lifecycle?: false | Lifecycle
}

function check(value: unknown, path: string, keys: string[]) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    fail('INVALID_MODEL', `Expected an object at ${path}.`)
  for (const [k,v] of Object.entries(value)) if (!keys.includes(k) || v == null)
    fail('INVALID_MODEL', `Invalid option ${path}.${k}. Omit unset options.`)
}

export function checkDefaults(defaults: { readonly model?: ModelDefaults }) {
  check(defaults, 'defaults', ['model'])
  if (defaults.model) {
    check(defaults.model, 'defaults.model', ['timestamps', 'localization', 'lifecycle'])
    checkFeatures(defaults.model, 'defaults.model')
  }
}

export function checkFeatures(input: ModelDefaults, path: string) {
  const { timestamps, localization, lifecycle } = input
  for (const key of ['timestamps', 'localization', 'lifecycle'] as const)
    if (key in input && input[key] == null) fail('INVALID_MODEL', `Omit unset option ${path}.${key}.`)
  if (timestamps !== undefined && typeof timestamps !== 'boolean') {
    check(timestamps, path + '.timestamps', ['createdAt','updatedAt'])
    if (Object.values(timestamps).some(v => typeof v !== 'boolean')) fail('INVALID_MODEL', `Use booleans at ${path}.timestamps.`)
  }
  if (localization !== undefined && typeof localization !== 'boolean' && !['field','none','document'].includes(localization))
    fail('INVALID_MODEL', `Invalid ${path}.localization.`)
  if (lifecycle === undefined || lifecycle === false) return
  const p = path + '.lifecycle'
  check(lifecycle,p,['drafts','revisions','actions'])
  const { drafts, revisions, actions } = lifecycle
  if (actions !== undefined) {
    check(actions,p+'.actions',['create','update','delete','duplicate','publish','unpublish','restore','discardDraft'])
    if (Object.values(actions).some(v => typeof v !== 'boolean')) fail('INVALID_MODEL', `Use booleans at ${p}.actions.`)
  }
  if (revisions !== undefined && typeof revisions !== 'boolean') {
    check(revisions,p+'.revisions',['max'])
    if (!Number.isSafeInteger(revisions.max) || revisions.max < 0) fail('INVALID_MODEL', `Invalid ${p}.revisions.max.`)
  }
  if (drafts !== undefined && typeof drafts !== 'boolean') {
    check(drafts,p+'.drafts',['autosave'])
    const a = drafts.autosave
    if (a !== undefined && typeof a !== 'boolean') {
      check(a,p+'.drafts.autosave',['debounce','maxWait'])
      if (!Number.isSafeInteger(a.debounce) || !Number.isSafeInteger(a.maxWait) || a.debounce < 250 || a.maxWait < a.debounce || a.maxWait > 60000)
        fail('INVALID_MODEL', `Invalid ${p}.drafts.autosave. Use 250 ≤ debounce ≤ maxWait ≤ 60000.`)
    }
  }
}

function feature<T extends object>(base: boolean | T | undefined, override: boolean | T | undefined) {
  if (override === false) return false
  if (override === undefined) return base
  if (override === true) return typeof base === 'object' ? base : true
  return { ...(typeof base === 'object' ? base : {}), ...override }
}

export function resolveModel(model: Model, defaults?: ModelDefaults): Model {
  if ('storage' in model && model.storage === 'external') return model
  const internal = model.internal === true
  const upload = 'upload' in model && model.upload
  const base = internal ? undefined : defaults
  const inherited = !upload && !model.plain && base?.lifecycle || {}
  const own = model.lifecycle ?? {}
  const merged = feature(inherited.drafts, own.drafts)
  const drafts = typeof merged === 'object' && merged.autosave === true &&
    typeof inherited.drafts === 'object' && typeof inherited.drafts.autosave === 'object'
    ? { autosave: inherited.drafts.autosave } : merged
  const revisions = feature(inherited.revisions, own.revisions)
  const actions = { ...inherited.actions, ...own.actions }
  const enabled = { ...actions }
  for (const [key, supported] of Object.entries({
    publish: drafts, unpublish: drafts, discardDraft: drafts,
    duplicate: drafts && !model.singleton && !upload && actions.create !== false,
    restore: (revisions || !model.singleton && !upload) && actions.update !== false,
  }) as [keyof typeof actions, unknown][]) {
    if (!supported && enabled[key]) {
      if (own.actions?.[key]) fail('INVALID_MODEL', `Unsupported model.${model.id}.lifecycle.actions.${key}. Remove it or enable its prerequisite.`)
      delete enabled[key]
    }
  }
  if (drafts && !model.singleton && !upload && actions.create === false) enabled.duplicate = false
  if (actions.update === false && (revisions || !model.singleton && !upload)) enabled.restore = false
  if (enabled.publish === false && own.actions?.unpublish === undefined) enabled.unpublish = false
  const config = Object.freeze({ ...(drafts !== undefined && { drafts }), ...(revisions !== undefined && { revisions }), actions: Object.freeze(enabled) })
  const loc = model.localization ?? (upload ? false : base?.localization) ?? (model.declared ? false : 'document')
  // The media catalog orders assets by creation and its edit token is updatedAt.
  if (upload && (model.timestamps === false || typeof model.timestamps === 'object' &&
      (model.timestamps.createdAt === false || model.timestamps.updatedAt === false)))
    fail('INVALID_MODEL', `Enable both model.${model.id}.timestamps for upload catalog ordering and optimistic concurrency.`)
  const clocks = internal ? false : upload ? true : feature(base?.timestamps, model.timestamps) ?? true
  const provenance: Record<string, 'framework' | 'app' | 'model' | 'capability'> = {}
  function origin(key: string, local: unknown, app: unknown, constrained = false) {
    provenance[key] = constrained ? 'capability' : local !== undefined ? 'model' : app !== undefined ? 'app' : 'framework'
  }
  origin('localization', model.localization, base?.localization, internal || !!upload)
  for (const key of ['createdAt','updatedAt'] as const) {
    const clock = (value: ModelDefaults['timestamps']) => typeof value === 'object' ? value[key] : value
    origin('timestamps.' + key, clock(model.timestamps), clock(base?.timestamps), internal || !!upload)
  }
  for (const key of ['drafts','revisions'] as const)
    origin('lifecycle.' + key, model.plain ? false : own[key], inherited[key], internal || !!upload)
  for (const key of lifecycleActions) origin('lifecycle.actions.' + key, model.plain ? false : own.actions?.[key],
    inherited.actions?.[key], internal || enabled[key] !== actions[key])
  const timestamps = Object.freeze({ createdAt: typeof clocks === 'boolean' ? clocks : clocks.createdAt ?? true,
    updatedAt: typeof clocks === 'boolean' ? clocks : clocks.updatedAt ?? true })
  return { ...model, provenance: Object.freeze(provenance), timestamps, lifecycle: config, localizeFields: model.localizeFields ?? (loc === true), localization: loc === true ? 'field' : loc === false ? 'none' : loc }
}

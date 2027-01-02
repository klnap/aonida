import { checkKeys } from '../declaration-checks.js'
import { fail, OperationError } from '../errors.js'
import { compileLifecycle, type Lifecycle } from './lifecycle.js'
import type { BaseModel, LocalizationMode, Model, ModelAdminConfig, UploadOptions } from './types.js'

type Placement = string | readonly string[] | NonNullable<ModelAdminConfig['layout']>[number]
export type ModelDashboardConfig = Omit<ModelAdminConfig, 'layout'> & {
  readonly layout?: { readonly primary: readonly Placement[]; readonly aside?: readonly (string | readonly string[])[] }
}

export function normalizeDashboard({ layout, ...rest }: ModelDashboardConfig): ModelAdminConfig {
  if (!layout) return rest
  if (!Array.isArray(layout.primary) || (layout.aside !== undefined && !Array.isArray(layout.aside)) ||
      Object.keys(layout).some(key => key !== 'primary' && key !== 'aside'))
    throw new OperationError('INVALID_MODEL', 'Use dashboard.layout.primary and optional aside arrays.')
  return { ...rest, layout: [
    ...layout.primary.map(item => typeof item === 'string' || Array.isArray(item)
      ? { type: 'row' as const, fields: typeof item === 'string' ? [item] : item } : item),
    ...(layout.aside ?? []).map(item => ({ type: 'row' as const, aside: true as const, fields: typeof item === 'string' ? [item] : item })),
  ] }
}

export type ModelRetention = { readonly revisions?: { readonly limit?: number; readonly maxAge?: `${number}d` } }

/** Identity, schema, migration ownership and technical designation are declaration-local. */
export type ModelDefaults = Omit<BaseModel,
  'id' | 'idPrefix' | 'tableName' | 'migrations' | 'fields' | 'indexes' | 'validate' |
  'technical' | 'inheritDefaults' | 'presentation' | 'admin' | 'localization'
> & {
  readonly singleton?: boolean
  readonly localization?: boolean | LocalizationMode
  readonly upload?: boolean | UploadOptions
  readonly dashboard?: ModelDashboardConfig
}

export type LegacyModelDefaults = { readonly localization?: boolean | LocalizationMode; readonly lifecycle?: Lifecycle }

export function localizationMode(value: boolean | LocalizationMode | undefined) {
  if (typeof value === 'boolean') return value ? 'document' : 'none'
  if (value !== undefined && value !== 'document' && value !== 'none' && value !== 'field')
    fail('INVALID_LOCALIZATION', 'Use true, false, document, field or none for localization.')
  return value
}

function validateSettings(settings: Pick<ModelDefaults, 'singleton' | 'localized' | 'system' | 'retention' | 'lifecycle'>, path: string) {
  const { singleton, localized, system, retention, lifecycle } = settings
  if (singleton !== undefined && typeof singleton !== 'boolean')
    fail('INVALID_MODEL', 'Expected a boolean singleton setting.')
  if (localized !== undefined && typeof localized !== 'boolean')
    fail('INVALID_MODEL', 'Expected a boolean localized setting.')
  if (system !== undefined) {
    checkKeys(system, path + '.system', { createdAt: true, updatedAt: true, createdBy: true, updatedBy: true })
    if (Object.values(system).some(value => typeof value !== 'boolean'))
      fail('INVALID_MODEL', 'System metadata flags must be boolean.')
  }
  if (lifecycle !== undefined) compileLifecycle(lifecycle)
  if (retention !== undefined) {
    checkKeys(retention, path + '.retention', { revisions: true })
    if (retention.revisions !== undefined) {
      checkKeys(retention.revisions, path + '.retention.revisions', { limit: true, maxAge: true })
      const { limit, maxAge } = retention.revisions
      compileLifecycle({ revisions: { max: limit === undefined ? 0 : limit, ...(maxAge !== undefined && { maxAge }) } })
    }
  }
}

export function modelDefaults(input?: { readonly models?: ModelDefaults; readonly model?: LegacyModelDefaults; readonly presentation?: boolean }) {
  if (input === undefined) return
  checkKeys(input, 'defaults', { models: true, model: true, presentation: true })
  if (input.presentation !== undefined && typeof input.presentation !== 'boolean')
    fail('INVALID_MODEL', 'Expected defaults.presentation to be a boolean.')
  if (input.model !== undefined) {
    if (input.models !== undefined) fail('INVALID_MODEL', 'Use only defaults.models.')
    checkKeys(input.model, 'defaults.model', { localization: true, lifecycle: true })
    if (input.model.lifecycle !== undefined) compileLifecycle(input.model.lifecycle)
    return { settings: { lifecycle: input.model.lifecycle } as ModelDefaults, mode: localizationMode(input.model.localization), presentation: input.presentation }
  }
  const settings = input.models
  if (settings === undefined) return { presentation: input.presentation }
  checkKeys(settings, 'defaults.models', {
    singleton: true, localized: true, localization: true, system: true, lifecycle: true, retention: true,
    upload: true, allowExtensions: true, encrypted: true, access: true, search: true, hierarchy: true,
    orderable: true, path: true, publicationCompleteness: true, label: true, labels: true,
    description: true, dashboard: true, content: true,
  })
  if (settings.localized !== undefined && settings.localization !== undefined)
    fail('INVALID_MODEL', 'Use either localized or localization.')
  if (settings.singleton && (settings.upload || settings.hierarchy || settings.orderable))
    fail('INVALID_MODEL', 'Singleton defaults cannot include upload, hierarchy or ordering.')
  validateSettings(settings, 'defaults.models')
  if (settings.retention?.revisions && !settings.lifecycle?.revisions)
    fail('INVALID_MODEL', 'Revision retention requires revisions to be enabled.')
  return { settings, mode: localizationMode(settings.localized ?? settings.localization), presentation: input.presentation }
}

function resolveLifecycle(model: Model, defaults?: ModelDefaults): Lifecycle | undefined {
  const local = model.lifecycle
  const base = defaults?.lifecycle
  const revisions = local?.revisions ?? base?.revisions
  const retention = model.retention?.revisions
  if (retention && !revisions) fail('INVALID_MODEL', 'Revision retention requires revisions on ' + model.id)
  if (!local && !base) return
  const drafts = local?.drafts ?? base?.drafts
  const history = typeof revisions === 'object' ? revisions : undefined
  const inherited = defaults?.retention?.revisions
  const max = retention?.limit ?? history?.max ?? inherited?.limit ?? 0
  const maxAge = retention?.maxAge ?? history?.maxAge ?? inherited?.maxAge
  return {
    ...(drafts !== undefined && {
      drafts: typeof drafts === 'object' && typeof base?.drafts === 'object'
        ? { ...base.drafts, ...drafts } : drafts,
    }),
    ...(revisions !== undefined && { revisions: revisions && { max, ...(maxAge && { maxAge }) } }),
    ...((base?.actions || local?.actions) && { actions: { ...base?.actions, ...local?.actions } }),
  }
}

export function resolveModel(model: Model, defaults: ReturnType<typeof modelDefaults>): Model {
  for (const key of ['technical', 'inheritDefaults'] as const) {
    if (model[key] !== undefined && typeof model[key] !== 'boolean')
      fail('INVALID_MODEL', 'Expected a boolean ' + key + ' on ' + model.id)
  }
  validateSettings(model, 'model.' + model.id)
  if (model.presentation !== undefined && typeof model.presentation !== 'boolean')
    fail('INVALID_MODEL', 'Expected a boolean presentation flag on ' + model.id)
  const mode = model.localization ?? localizationMode(model.localized)
  if (model.technical) {
    if ((mode && mode !== 'none') || model.lifecycle?.drafts || model.lifecycle?.revisions || model.retention?.revisions)
      fail('INVALID_MODEL', 'Technical model "' + model.id + '" cannot enable localization, drafts or revisions.')
    return { ...model, localization: 'none' }
  }
  const inherited = 'upload' in model && model.upload ? undefined : defaults
  const base = inherited?.settings
  const localization = mode ?? inherited?.mode
  const lifecycle = resolveLifecycle(model, base)
  const { dashboard, localization: _mode, localized: _localized, singleton: _singleton,
    system: _system, lifecycle: _lifecycle, retention: _retention, ...options } = base ?? {}
  const resolved = {
    ...options,
    ...(dashboard && { admin: normalizeDashboard(dashboard) }),
    ...model,
    ...(model.presentation === undefined && inherited?.presentation !== undefined && { presentation: inherited.presentation }),
    ...(localization !== undefined && { localization }),
    ...(lifecycle && { lifecycle }),
    ...((base?.system || model.system) && { system: { ...base?.system, ...model.system } }),
  }
  return (model.singleton ?? base?.singleton) ? { ...resolved, singleton: true } : { ...resolved, singleton: false }
}

import { checkKeys } from '../declaration-checks.js'
import { fail } from '../errors.js'
import { compileLifecycle, type Lifecycle } from './lifecycle.js'
import type { LocalizationMode, Model } from './types.js'

export interface ModelDefaults {
  readonly localization?: boolean | LocalizationMode
  readonly lifecycle?: Lifecycle
}

export function localizationMode(value: ModelDefaults['localization']) {
  if (typeof value === 'boolean') return value ? 'document' : 'none'
  if (value !== undefined && value !== 'document' && value !== 'none' && value !== 'field')
    fail('INVALID_LOCALIZATION', 'Use true, false, document, field or none for localization.')
  return value
}

export function modelDefaults(input?: { readonly model?: ModelDefaults }) {
  if (input === undefined) return
  checkKeys(input, 'defaults', { model: true })
  if (input.model === undefined) return
  checkKeys(input.model, 'defaults.model', { localization: true, lifecycle: true })
  const { localization, lifecycle } = input.model
  // Validate even when every model overrides a default.
  if (lifecycle !== undefined) compileLifecycle(lifecycle)
  return { localization: localizationMode(localization), lifecycle }
}

export function resolveModel(model: Model, defaults: ReturnType<typeof modelDefaults>): Model {
  if (model.technical !== undefined && typeof model.technical !== 'boolean')
    fail('INVALID_MODEL', 'Expected a boolean technical designation on ' + model.id)
  if (model.technical || ('upload' in model && model.upload)) {
    if (
      model.technical &&
      ((model.localization !== undefined && model.localization !== 'none') ||
        model.lifecycle?.drafts ||
        model.lifecycle?.revisions)
    )
      fail(
        'INVALID_MODEL',
        'Technical model "' + model.id + '" cannot enable localization, drafts or revisions.',
      )
    return model.technical ? { ...model, localization: 'none' } : model
  }
  if (!defaults) return model
  const local = model.lifecycle
  if (local !== undefined) compileLifecycle(local)
  const base = defaults.lifecycle
  const localization = model.localization ?? defaults.localization
  const drafts = local?.drafts ?? base?.drafts
  const revisions = local?.revisions ?? base?.revisions
  return {
    ...model,
    ...(localization !== undefined && { localization }),
    ...((local || base) && {
      lifecycle: {
        ...(drafts !== undefined && {
          drafts:
            typeof drafts === 'object' && typeof base?.drafts === 'object'
              ? { ...base.drafts, ...drafts }
              : drafts,
        }),
        ...(revisions !== undefined && { revisions }),
        ...((base?.actions || local?.actions) && {
          actions: { ...base?.actions, ...local?.actions },
        }),
      },
    }),
  }
}

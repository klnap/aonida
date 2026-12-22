import { OperationError } from "aonida/errors"
import { hasFlag } from 'country-flag-icons'
import type { CompiledModel } from "aonida/models/schema"
import type { DatabaseAdapter, DatabaseTransaction } from "aonida/database"
import type { ContentLocale, ModelLocalePolicy, ProjectLocalizationState } from './persistence.js'

const rightToLeftLanguages = new Set(['ar', 'arc', 'dv', 'fa', 'he', 'ku', 'ps', 'sd', 'ug', 'ur', 'yi'])
const rightToLeftScripts = new Set(['Adlm', 'Arab', 'Hebr', 'Nkoo', 'Rohg', 'Syrc', 'Thaa'])

/** Canonical BCP 47 base tags are the stable identity used by persisted locale variants. */
export function canonicalLocaleCode(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 128 || input.trim() !== input) {
    throw new OperationError('INVALID_LOCALIZATION', 'Locale code must be a non-empty BCP 47 language tag.')
  }
  try {
    const [canonical] = Intl.getCanonicalLocales(input)
    if (!canonical || canonical.toLowerCase().startsWith('x-')) throw new RangeError('private-use locale')
    if (canonical.toLowerCase() === 'all') throw new RangeError('reserved dashboard locale scope')
    const locale = new Intl.Locale(canonical)
    // Unicode, transformed and other extensions are presentation preferences, not content identity.
    if (locale.baseName !== canonical) throw new RangeError('locale extensions are unsupported')
    return canonical
  } catch {
    throw new OperationError('INVALID_LOCALIZATION', `Locale code "${input}" is not a supported BCP 47 base language tag.`)
  }
}

export function prepareContentLocale(input: {
  readonly code: unknown
  readonly label?: unknown
  readonly direction?: unknown
  readonly group?: unknown
  readonly fallback?: unknown
  readonly flag?: unknown
}): ContentLocale {
  const code = canonicalLocaleCode(input.code)
  if (input.direction !== undefined && input.direction !== 'ltr' && input.direction !== 'rtl') {
    throw new OperationError('INVALID_LOCALIZATION', 'Locale direction must be "ltr" or "rtl".')
  }
  const label = input.label === undefined ? defaultLocaleLabel(code) : input.label
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 120 || label !== label.trim()) {
    throw new OperationError('INVALID_LOCALIZATION', 'Locale label must contain 1 to 120 non-whitespace characters.')
  }
  if (input.flag !== undefined && input.flag !== null && (typeof input.flag !== 'string' || !/^[A-Z]{2}$/.test(input.flag) || !hasFlag(input.flag))) {
    throw new OperationError('INVALID_LOCALIZATION', 'Locale flag, when provided, must be an uppercase ISO alpha-2 presentation code.')
  }
  const direction = input.direction ?? inferDirection(code)
  const group = input.group
  if (group != null && (typeof group !== 'string' || !group || group.length > 120 || group !== group.trim())) {
    throw new OperationError('INVALID_LOCALIZATION', 'Use a nonempty language group label of up to 120 characters.')
  }
  const fallback = input.fallback == null ? undefined : canonicalLocaleCode(input.fallback)
  if (fallback === code) throw new OperationError('INVALID_LOCALIZATION', 'A locale cannot fall back to itself.')
  return { code, label, direction, ...(group ? { group } : {}), ...(fallback ? { fallback } : {}), ...(typeof input.flag === 'string' ? { flag: input.flag } : {}) }
}

/** Validate the full registry before checking model and request visibility. */
export function localeChains(locales: readonly ContentLocale[]) {
  const links = new Map(locales.map(locale => [locale.code, locale.fallback]))
  if (links.size !== locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Locale codes must be unique.')
  const chains = new Map<string, string[]>()
  for (const { code, fallback } of locales) {
    if (!fallback) continue
    const path = [code]
    let next: string | undefined = fallback
    while (next) {
      if (!links.has(next) || path.includes(next) || path.length >= 16) {
        throw new OperationError('INVALID_LOCALIZATION', 'Fallback paths must use registered languages, contain no cycles and include at most 16 locales.')
      }
      path.push(next)
      next = links.get(next)
    }
    chains.set(code, path)
  }
  return chains
}

export function prepareNewContentLocale(input: ContentLocaleInput): ContentLocale {
  const locale = prepareContentLocale(input)
  if (input.flag !== undefined) return locale

  const flag = locale.code === 'en' ? 'GB' : locale.code === 'pl' ? 'PL' : undefined
  return flag ? { ...locale, flag } : locale
}

export function inferDirection(code: string): 'ltr' | 'rtl' {
  try {
    const locale = new Intl.Locale(canonicalLocaleCode(code))
    // Explicit and likely scripts distinguish tags such as ku-Latn / ku-Arab and pa-Arab.
    const script = locale.script ?? locale.maximize().script
    if (script) return rightToLeftScripts.has(script) ? 'rtl' : 'ltr'
    return rightToLeftLanguages.has(locale.language) ? 'rtl' : 'ltr'
  } catch {
    return 'ltr'
  }
}

export function defaultLocaleLabel(code: string): string {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code }
  catch { return code }
}

export interface ProjectAPI {
  get(): Promise<ProjectLocalizationState>
  initialize(input: { readonly projectName: string; readonly locale: ContentLocaleInput }): Promise<ProjectLocalizationState>
  registerLocale(input: ContentLocaleInput): Promise<ContentLocale>
  updateLocale(input: ContentLocaleInput): Promise<ContentLocale>
  setDefaultLocale(code: string): Promise<ProjectLocalizationState>
  setDefaultSchedulingTimeZone(timeZone: string): Promise<ProjectLocalizationState>
  deleteLocale(code: string): Promise<void>
  getModelLocalePolicy(model: string): Promise<ModelLocalePolicyResult>
  listModelLocalePolicies(): Promise<readonly ModelLocalePolicyEntry[]>
  setModelLocalePolicy(model: string, policy: ModelLocalePolicy, expectedPolicy: ModelLocalePolicy): Promise<ModelLocalePolicyResult>
  resetModelLocalePolicy(model: string, expectedPolicy: ModelLocalePolicy): Promise<ModelLocalePolicyResult>
}

export interface ContentLocaleInput {
  readonly code: string
  readonly label?: string
  readonly direction?: 'ltr' | 'rtl'
  /** Omit to keep existing metadata during updates; pass null to clear a group, fallback or flag. */
  readonly group?: string | null
  readonly fallback?: string | null
  readonly flag?: string | null
}

async function initializeProject(database: DatabaseAdapter | undefined, input: {
  readonly projectName: string
  readonly defaultLocale: string
  readonly locales: readonly ContentLocale[]
}, allowLegacyDocuments: boolean): Promise<ProjectLocalizationState> {
  if (!database) throw new OperationError('DATABASE_ADAPTER_ERROR', 'Project initialization requires a configured database adapter.')
  return database.transaction(async tx => {
    const repository = tx.localization
    if (!repository) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter does not provide the project locale registry.')
    await repository.lockConfiguration(true)
    const current = await repository.read()
    if (current.initialized) return current
    if (!allowLegacyDocuments && await repository.hasPersistedDocuments()) {
      throw new OperationError('DATABASE_MIGRATION_ERROR', 'This database contains documents but has no initialized locale registry. Preserve the previous locale configuration and provide it once through the legacy AppConfig.localization backfill before using first-run setup.')
    }
    if (!input.projectName.trim() || input.projectName.trim().length > 120) throw new OperationError('INVALID_OPERATION', 'Project name must contain 1 to 120 characters.')
    if (!input.locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Project initialization requires at least one content locale.')
    const byCode = new Map<string, ContentLocale>()
    for (const locale of input.locales) {
      const prepared = prepareContentLocale(locale)
      if (byCode.has(prepared.code)) throw new OperationError('INVALID_LOCALIZATION', `Project initialization contains duplicate locale "${prepared.code}".`)
      byCode.set(prepared.code, prepared)
    }
    localeChains([...byCode.values()])
    const defaultLocale = canonicalLocaleCode(input.defaultLocale)
    if (!byCode.has(defaultLocale)) throw new OperationError('INVALID_LOCALIZATION', 'The default locale must be included in the initial locale registry.')
    const stored = await repository.findUnregisteredStoredLocale([...byCode.keys()])
    if (stored) {
      throw new OperationError('DATABASE_MIGRATION_ERROR', `Stored content uses locale "${stored}" which is absent from the initialization input. Preserve the legacy locale registry before initializing this project.`)
    }
    await repository.initialize({ projectName: input.projectName.trim(), defaultLocale, locales: [...byCode.values()] })
    return repository.read()
  })
}

export function modelLocalePolicy(model: string, state: ProjectLocalizationState): ModelLocalePolicy {
  const selected = state.modelLocaleSelections.find(policy => policy.model === model)
  return selected ? { mode: 'selected', locales: [...selected.locales] } : { mode: 'all' }
}

export function effectiveModelLocales(model: Pick<CompiledModel, 'id' | 'localization'>, state: ProjectLocalizationState): readonly string[] {
  if (model.localization === 'none') return []
  const policy = modelLocalePolicy(model.id, state)
  if (policy.mode === 'all') return state.locales.map(locale => locale.code)
  const registered = new Set(state.locales.map(locale => locale.code))
  return policy.locales.filter(locale => registered.has(locale))
}

export interface ModelLocalePolicyResult {
  readonly policy: ModelLocalePolicy
  readonly effectiveLocales: readonly string[]
}

export interface ModelLocalePolicyEntry extends ModelLocalePolicyResult {
  readonly model: string
}

const requireRepository = (tx: DatabaseTransaction) => {
  if (!tx.localization) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter does not provide the project locale registry.')
  return tx.localization
}

const initializedState = async (tx: DatabaseTransaction): Promise<ProjectLocalizationState> => {
  const state = await requireRepository(tx).read()
  if (!state.initialized || !state.defaultLocale || !state.projectName) {
    throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project and register its first content locale before using localized content.')
  }
  return state
}

const appendChange = async (tx: DatabaseTransaction, change: {
  operation: 'registered' | 'updated' | 'default-changed' | 'removed' | 'model-policy-changed'
  locale?: string
  previousDefaultLocale?: string
  defaultLocale: string
  model?: string
}) => {
  if (!tx.outbox) return
  await tx.outbox.append([{
    specversion: '1.0', id: crypto.randomUUID(), source: tx.outbox.source,
    type: 'tbd.cms.localization.changed.v1', time: new Date().toISOString(), subject: 'localization', data: change,
  }])
}

/**
 * Transaction-level project mutations. The public ProjectAPI wraps each in its own transaction and
 * declarative configuration apply runs several in one, so every caller shares the same locks, checks and Outbox effects.
 */
export function projectTransactions(models: ReadonlyMap<string, CompiledModel>) {
  return {
    async registerLocale(tx: DatabaseTransaction, locale: ContentLocale): Promise<ContentLocale> {
      const repository = requireRepository(tx)
      await repository.lockConfiguration(true)
      const state = await initializedState(tx)
      if (state.locales.some(existing => existing.code === locale.code)) throw new OperationError('DUPLICATE_LOCALE', `Locale "${locale.code}" is already registered.`)
      localeChains([...state.locales, locale])
      await repository.register(locale)
      await appendChange(tx, { operation: 'registered', locale: locale.code, defaultLocale: state.defaultLocale! })
      return locale
    },
    async updateLocale(tx: DatabaseTransaction, input: ContentLocaleInput): Promise<ContentLocale> {
      const code = canonicalLocaleCode(input.code)
      const repository = requireRepository(tx)
      await repository.lockConfiguration(true)
      const state = await initializedState(tx)
      const previous = state.locales.find(existing => existing.code === code)
      if (!previous) throw new OperationError('OPERATION_NOT_FOUND', `Locale "${code}" is not registered.`)
      const locale = prepareContentLocale({
        code,
        label: input.label === undefined ? previous.label : input.label,
        direction: input.direction === undefined ? previous.direction : input.direction,
        group: input.group === undefined ? previous.group : input.group,
        fallback: input.fallback === undefined ? previous.fallback : input.fallback,
        flag: input.flag === null ? undefined : input.flag === undefined ? previous.flag : input.flag,
      })
      if (sameLocale(previous, locale)) return previous
      localeChains(state.locales.map(item => item.code === code ? locale : item))
      await repository.update(locale)
      if (previous.label !== locale.label || previous.direction !== locale.direction || previous.fallback !== locale.fallback || previous.group !== locale.group) {
        await appendChange(tx, { operation: 'updated', locale: locale.code, defaultLocale: state.defaultLocale! })
      }
      return locale
    },
    async setDefaultLocale(tx: DatabaseTransaction, code: string): Promise<ProjectLocalizationState> {
      const repository = requireRepository(tx)
      await repository.lockConfiguration(true)
      const state = await initializedState(tx)
      if (!state.locales.some(locale => locale.code === code)) throw new OperationError('DEFAULT_LOCALE_REQUIRED', `Default locale "${code}" must already be registered.`)
      if (state.defaultLocale === code) return state
      await repository.setDefault(code)
      await appendChange(tx, { operation: 'default-changed', ...(state.defaultLocale ? { previousDefaultLocale: state.defaultLocale } : {}), defaultLocale: code })
      return repository.read()
    },
    async setModelLocalePolicy(tx: DatabaseTransaction, modelId: string, requested: ModelLocalePolicy, expected: ModelLocalePolicy): Promise<ModelLocalePolicyResult> {
      const model = requirePolicyModel(modelId, models)
      const policy = prepareModelLocalePolicy(requested)
      const expectedPolicy = prepareModelLocalePolicy(expected)
      const repository = requireRepository(tx)
      await repository.lockConfiguration(false)
      await repository.lockModelLocalePolicy(model.id, true)
      const state = await initializedState(tx)
      const nextPolicy = validateModelLocalePolicy(policy, state)
      const previous = modelLocalePolicy(model.id, state)
      if (!sameModelLocalePolicy(previous, expectedPolicy)) {
        throw new OperationError('CONCURRENCY_CONFLICT', `The locale policy for model "${model.id}" changed after it was loaded. Refresh the settings and review the current policy before saving.`)
      }
      if (sameModelLocalePolicy(previous, nextPolicy)) return { policy: previous, effectiveLocales: effectiveModelLocales(model, state) }
      const previousLocales = effectiveModelLocales(model, state)
      const nextLocales = nextPolicy.mode === 'all' ? state.locales.map(locale => locale.code) : [...nextPolicy.locales]
      const nextSet = new Set(nextLocales)
      for (const excluded of previousLocales.filter(locale => !nextSet.has(locale)).sort()) {
        await repository.lockLocale(excluded, true)
        const usage = await repository.findModelLocaleUsage(model.id, excluded)
        if (usage) throw new OperationError('LOCALE_IN_USE', `Model "${model.id}" cannot exclude locale "${excluded}" because protected ${modelLocaleUsageLabel(usage)} still use it. Remove or resolve that data through the existing content lifecycle before restricting this model.`)
      }
      if (nextPolicy.mode === 'all') await repository.resetModelLocaleSelection(model.id)
      else await repository.setModelLocaleSelection(model.id, nextPolicy.locales)
      // The localization Outbox is a public configuration contract. Private model policy
      // changes have no public acquisition effect and must not disclose private model IDs.
      if (model.contentPublic) {
        await appendChange(tx, { operation: 'model-policy-changed', model: model.id, defaultLocale: state.defaultLocale! })
      }
      return { policy: nextPolicy, effectiveLocales: nextLocales }
    },
  }
}

export function createProjectAPI(database: DatabaseAdapter | undefined, options: {
  readonly protectedLocales?: readonly string[]
  readonly models?: readonly CompiledModel[]
} = {}): ProjectAPI {
  const protectedLocales = new Set((options.protectedLocales ?? []).map(canonicalLocaleCode))
  const models = new Map((options.models ?? []).map(model => [model.id, model]))
  const transactions = projectTransactions(models)
  const requireLocalization = () => {
    if (!database?.localization) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter does not provide the project locale registry.')
    return database.localization
  }
  const mutate = <T>(run: (transaction: DatabaseTransaction) => Promise<T>) => {
    if (!database) throw new OperationError('DATABASE_ADAPTER_ERROR', 'Project settings require a configured database adapter.')
    return database.transaction(run)
  }
  const setModelLocalePolicy = (modelId: string, requested: ModelLocalePolicy, expected: ModelLocalePolicy) =>
    mutate(tx => transactions.setModelLocalePolicy(tx, modelId, requested, expected))
  return {
    async get() {
      return requireLocalization().read()
    },
    async initialize(input) {
      const locale = prepareNewContentLocale(input.locale)
      return initializeProject(database, { projectName: input.projectName, defaultLocale: locale.code, locales: [locale] }, false)
    },
    async registerLocale(input) {
      const locale = prepareNewContentLocale(input)
      return mutate(tx => transactions.registerLocale(tx, locale))
    },
    async updateLocale(input) {
      return mutate(tx => transactions.updateLocale(tx, input))
    },
    async setDefaultLocale(input) {
      const code = canonicalLocaleCode(input)
      return mutate(tx => transactions.setDefaultLocale(tx, code))
    },
    async setDefaultSchedulingTimeZone(input) {
      if (typeof input !== 'string' || input.length > 100) throw new OperationError('INVALID_OPERATION', 'Choose a valid IANA time zone.')
      try { new Intl.DateTimeFormat('en', { timeZone: input }) } catch { throw new OperationError('INVALID_OPERATION', `Unknown time zone "${input}".`) }
      return mutate(async tx => {
        const repository = requireRepository(tx)
        await repository.lockConfiguration(true)
        await initializedState(tx)
        return repository.setDefaultSchedulingTimeZone(input)
      })
    },
    async deleteLocale(input) {
      const code = canonicalLocaleCode(input)
      if (protectedLocales.has(code)) throw new OperationError('LOCALE_IN_USE', `Locale "${code}" is configured as the Translation Drift source and cannot be deleted.`, {
        errorReason: 'localeTranslationSourceProtected',
        params: { locale: code },
      })
      await mutate(async tx => {
        const repository = requireRepository(tx)
        await repository.lockConfiguration(true)
        const state = await initializedState(tx)
        if (!state.locales.some(locale => locale.code === code)) throw new OperationError('OPERATION_NOT_FOUND', `Locale "${code}" is not registered.`)
        if (state.locales.some(locale => locale.fallback === code)) throw new OperationError('LOCALE_IN_USE', 'Remove fallback references before deleting a language.')
        if (state.defaultLocale === code) throw new OperationError('DEFAULT_LOCALE_REQUIRED', 'The default locale cannot be deleted. Change the default locale first.', {
          errorReason: 'localeDefaultCannotDelete',
          params: { locale: code },
        })
        if (state.locales.length <= 1) throw new OperationError('DEFAULT_LOCALE_REQUIRED', 'The final registered locale cannot be deleted.', {
          errorReason: 'localeFinalCannotDelete',
          params: { locale: code },
        })
        const dependentModel = await repository.findModelLocalePolicyUsing(code)
        if (dependentModel) throw new OperationError('LOCALE_IN_USE', `Locale "${code}" is selected by model "${dependentModel}". Remove it from that model's Selected locales policy before deleting it.`, {
          errorReason: 'localeSelectedByModel',
          params: { locale: code, model: dependentModel },
        })
        await repository.lockLocale(code, true)
        if (await repository.isLocaleInUse(code)) throw new OperationError('LOCALE_IN_USE', `Locale "${code}" is used by content, publication history or editorial references and cannot be deleted.`, {
          errorReason: 'localeHasProtectedUsage',
          params: { locale: code },
        })
        await repository.delete(code)
        await appendChange(tx, { operation: 'removed', locale: code, defaultLocale: state.defaultLocale! })
      })
    },
    async getModelLocalePolicy(modelId) {
      const model = requirePolicyModel(modelId, models)
      const state = await requireLocalization().read()
      if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before reading model locale policies.')
      return { policy: modelLocalePolicy(model.id, state), effectiveLocales: effectiveModelLocales(model, state) }
    },
    async listModelLocalePolicies() {
      const state = await requireLocalization().read()
      if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before reading model locale policies.')
      return [...models.values()].filter(model => model.localization !== 'none').map(model => ({
        model: model.id, policy: modelLocalePolicy(model.id, state), effectiveLocales: effectiveModelLocales(model, state),
      }))
    },
    setModelLocalePolicy,
    async resetModelLocalePolicy(modelId, expectedPolicy) {
      return setModelLocalePolicy(modelId, { mode: 'all' }, expectedPolicy)
    },
  }
}

function requirePolicyModel(modelId: string, models: ReadonlyMap<string, CompiledModel>): CompiledModel {
  const model = models.get(modelId)
  if (!model) throw new OperationError('OPERATION_NOT_FOUND', `Model "${modelId}" does not exist in the compiled schema.`)
  if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', `Model "${modelId}" has no locale semantics and cannot have a model locale policy.`)
  return model
}

export function prepareModelLocalePolicy(value: ModelLocalePolicy): ModelLocalePolicy {
  if (!value || typeof value !== 'object' || (value.mode !== 'all' && value.mode !== 'selected')) {
    throw new OperationError('INVALID_LOCALIZATION', 'Model locale policy must use the All locales or Selected locales mode.')
  }
  if (value.mode === 'all') {
    if (Object.keys(value).some(key => key !== 'mode')) throw new OperationError('INVALID_LOCALIZATION', 'All locales policy does not accept a locale list.')
    return { mode: 'all' }
  }
  if (Object.keys(value).some(key => key !== 'mode' && key !== 'locales') || !Array.isArray(value.locales) || value.locales.length === 0) {
    throw new OperationError('INVALID_LOCALIZATION', 'Selected locales policy requires a non-empty locale list.')
  }
  const locales = value.locales.map(locale => canonicalLocaleCode(locale))
  if (new Set(locales).size !== locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Selected locales policy cannot contain duplicate locale identities.')
  return { mode: 'selected', locales: locales.sort() }
}

function validateModelLocalePolicy(policy: ModelLocalePolicy, state: ProjectLocalizationState): ModelLocalePolicy {
  if (policy.mode === 'all') return policy
  const registered = new Set(state.locales.map(locale => locale.code))
  const unknown = policy.locales.find(locale => !registered.has(locale))
  if (unknown) throw new OperationError('INVALID_LOCALIZATION', `Locale "${unknown}" is not registered and cannot be selected for a model.`)
  return policy
}

export function sameModelLocalePolicy(left: ModelLocalePolicy, right: ModelLocalePolicy): boolean {
  return left.mode === right.mode && (left.mode === 'all' || right.mode === 'selected' &&
    left.locales.length === right.locales.length && left.locales.every((locale, index) => locale === right.locales[index]))
}

export function modelLocaleUsageLabel(usage: 'working-content' | 'published-content' | 'revision-history' | 'editorial-comments' | 'media-associations'): string {
  switch (usage) {
    case 'working-content': return 'working content'
    case 'published-content': return 'published content'
    case 'revision-history': return 'revision history'
    case 'editorial-comments': return 'editorial comments'
    case 'media-associations': return 'media associations'
  }
}

/** One-time compatibility backfill for projects that used the former static AppConfig.localization input. */
export async function backfillLegacyLocalization(database: DatabaseAdapter | undefined, input: {
  readonly projectName?: string
  readonly locales: readonly string[]
  readonly defaultLocale: string
  readonly localeMetadata?: Readonly<Record<string, { readonly label?: string; readonly flag?: string; readonly direction?: 'ltr' | 'rtl' }>>
}): Promise<void> {
  if (!database) throw new OperationError('DATABASE_ADAPTER_ERROR', 'Legacy locale backfill requires a configured database adapter.')
  if (!database.localization) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter cannot preserve legacy localization settings because it does not provide the locale registry.')
  const existing = await database.localization.read()
  if (existing.initialized) return
  const locales = input.locales.map(code => prepareContentLocale({ code, ...input.localeMetadata?.[code] }))
  const nonCanonical = input.locales.find((code, index) => code !== locales[index]!.code)
  if (nonCanonical) throw new OperationError('DATABASE_MIGRATION_ERROR', `Legacy locale identity "${nonCanonical}" is not canonical. Preserve its existing identity and resolve it through an explicit migration before enabling the runtime registry.`)
  const defaultLocale = canonicalLocaleCode(input.defaultLocale)
  if (!locales.some(locale => locale.code === defaultLocale)) throw new OperationError('INVALID_LOCALIZATION', 'Legacy default locale is absent from the legacy locale list.')
  await initializeProject(database, { projectName: input.projectName ?? 'aonida.', defaultLocale, locales }, true)
}

export function sameLocale(left: ContentLocale, right: ContentLocale): boolean {
  return left.code === right.code && left.label === right.label && left.direction === right.direction && left.flag === right.flag && left.group === right.group && left.fallback === right.fallback
}


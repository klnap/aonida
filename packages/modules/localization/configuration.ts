import { OperationError } from "aonida/errors"
import type { ErrorCode } from "aonida/errors"
import {
  canonicalLocaleCode, localeChains, effectiveModelLocales, modelLocaleUsageLabel, modelLocalePolicy, prepareContentLocale, prepareModelLocalePolicy, prepareNewContentLocale,
  projectTransactions, sameLocale, sameModelLocalePolicy,
} from './localization.js'
import type { CompiledModel } from "aonida/models/schema"
import type { DatabaseAdapter, DatabaseTransaction } from "aonida/database"
import type { ContentLocale, ModelLocalePolicy, ProjectLocalizationState } from './persistence.js'

/** Portable runtime configuration. Only explicitly present values are managed; omission never deletes or resets. */
export interface AppConfiguration {
  readonly version: 1
  readonly localization?: {
    readonly defaultLocale?: string
    readonly locales?: readonly ConfigurationLocale[]
  }
  /** Keyed by model ID. Only localized models can have a locale policy. */
  readonly models?: Readonly<Record<string, { readonly locales?: ModelLocalePolicy }>>
}

/** Omitted metadata is preserved on an existing locale and inferred for a new one. `flag: null` explicitly clears a registered flag. */
export interface ConfigurationLocale {
  readonly code: string
  readonly label?: string
  readonly direction?: 'ltr' | 'rtl'
  readonly group?: string | null
  readonly fallback?: string | null
  readonly flag?: string | null
}

export type ConfigurationChange =
  | { readonly op: 'locale.register'; readonly locale: ContentLocale; readonly description: string }
  | { readonly op: 'locale.update'; readonly from: ContentLocale; readonly locale: ContentLocale; readonly description: string }
  | { readonly op: 'default.set'; readonly from: string; readonly to: string; readonly description: string }
  | { readonly op: 'model.policy'; readonly model: string; readonly from: ModelLocalePolicy; readonly to: ModelLocalePolicy; readonly description: string }

export interface ConfigurationBlocker {
  readonly code: ErrorCode
  readonly message: string
  readonly model?: string
  readonly locale?: string
}

export interface ConfigurationUnchanged {
  readonly kind: 'locale' | 'default' | 'model'
  readonly id?: string
  readonly description: string
}

/** Existing project identity. There is no other installation identifier, so this is not a globally unique key. */
export interface ConfigurationTarget {
  readonly projectName: string
  readonly initializedAt: string
}

/**
 * Portable, target-specific, read-only comparison result. It is untrusted input to apply, which recomputes
 * every change. `digest` detects hand edits and is not a signature or credential.
 */
export interface ConfigurationPlan {
  readonly planVersion: 1
  readonly configurationVersion: 1
  readonly target: ConfigurationTarget
  readonly desired: AppConfiguration
  readonly changes: readonly ConfigurationChange[]
  readonly unchanged: readonly ConfigurationUnchanged[]
  readonly blockers: readonly ConfigurationBlocker[]
  readonly changesRequired: boolean
  /** True when nothing blocks application. A plan that requires no changes is eligible and applies as a no-op. */
  readonly eligible: boolean
  readonly digest: string
}

export interface ConfigurationApplyResult {
  readonly status: 'applied' | 'no-op'
  readonly changes: readonly ConfigurationChange[]
  readonly configuration: AppConfiguration
}

export interface ConfigurationAPI {
  exportConfiguration(): Promise<AppConfiguration>
  planConfiguration(desired: unknown): Promise<ConfigurationPlan>
  applyConfiguration(plan: unknown): Promise<ConfigurationApplyResult>
}

const maxLocales = 500
const maxModels = 1000
const hex64 = /^[a-f0-9]{64}$/

const invalid = (message: string): never => { throw new OperationError('INVALID_OPERATION', message) }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  const unknown = Object.keys(value).find(key => !allowed.includes(key))
  if (unknown !== undefined) invalid(`${where} contains the unsupported property "${unknown}".`)
}

/** Structural validation and normalization. Malformed input is rejected, never repaired. */
export function parseConfiguration(input: unknown): AppConfiguration {
  if (!isRecord(input)) return invalid('Configuration must be a JSON object.')
  if (input.version !== 1) {
    return invalid(typeof input.version === 'number' && input.version > 1
      ? `Configuration format version ${input.version} is newer than this application supports (1). Upgrade aonida or regenerate the file.`
      : 'Configuration requires "version": 1.')
  }
  onlyKeys(input, ['version', 'localization', 'models'], 'Configuration')
  let localization: { defaultLocale?: string; locales?: ConfigurationLocale[] } | undefined
  if (input.localization !== undefined) {
    if (!isRecord(input.localization)) return invalid('"localization" must be an object.')
    onlyKeys(input.localization, ['defaultLocale', 'locales'], '"localization"')
    localization = {}
    if (input.localization.defaultLocale !== undefined) localization.defaultLocale = canonicalLocaleCode(input.localization.defaultLocale)
    if (input.localization.locales !== undefined) {
      const entries = input.localization.locales
      if (!Array.isArray(entries) || entries.length > maxLocales) return invalid(`"localization.locales" must be an array of at most ${maxLocales} locales.`)
      const seen = new Set<string>()
      const locales = entries.map((entry): ConfigurationLocale => {
        if (!isRecord(entry)) return invalid('Each locale must be an object.')
        onlyKeys(entry, ['code', 'label', 'direction', 'flag', 'group', 'fallback'], 'A locale')
        // prepareContentLocale is the one authority for code, label, direction and flag rules.
        const prepared = prepareContentLocale({ code: entry.code, label: entry.label, direction: entry.direction, flag: entry.flag, group: entry.group, fallback: entry.fallback })
        if (seen.has(prepared.code)) return invalid(`Locale "${prepared.code}" is declared more than once.`)
        seen.add(prepared.code)
        return {
          code: prepared.code,
          ...(entry.label === undefined ? {} : { label: prepared.label }),
          ...(entry.direction === undefined ? {} : { direction: prepared.direction }),
          ...(entry.group === undefined ? {} : { group: prepared.group ?? null }),
          ...(entry.fallback === undefined ? {} : { fallback: prepared.fallback ?? null }),
          ...(entry.flag === undefined ? {} : { flag: entry.flag === null ? null : prepared.flag! }),
        }
      })
      localization.locales = locales.sort((left, right) => left.code < right.code ? -1 : 1)
    }
  }
  let models: Record<string, { locales?: ModelLocalePolicy }> | undefined
  if (input.models !== undefined) {
    if (!isRecord(input.models)) return invalid('"models" must be an object keyed by model ID.')
    const ids = Object.keys(input.models)
    if (ids.length > maxModels) return invalid(`"models" may declare at most ${maxModels} models.`)
    models = Object.create(null) as Record<string, { locales?: ModelLocalePolicy }>
    for (const id of ids.sort()) {
      const entry = input.models[id]
      if (!isRecord(entry)) return invalid(`Model "${id}" must be an object.`)
      onlyKeys(entry, ['locales'], `Model "${id}"`)
      models[id] = entry.locales === undefined ? {} : { locales: prepareModelLocalePolicy(entry.locales as ModelLocalePolicy) }
    }
  }
  return {
    version: 1,
    ...(localization ? { localization } : {}),
    ...(models ? { models: { ...models } } : {}),
  }
}

/** Complete, deterministic snapshot of the configuration this format can express. */
export function exportConfigurationFrom(state: ProjectLocalizationState, models: ReadonlyMap<string, CompiledModel>): AppConfiguration {
  if (!state.initialized || !state.defaultLocale) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before exporting its configuration.')
  const locales = [...state.locales].sort((left, right) => left.code < right.code ? -1 : 1)
    .map(locale => ({ code: locale.code, label: locale.label, direction: locale.direction, flag: locale.flag ?? null, ...(locale.group && { group: locale.group }), ...(locale.fallback && { fallback: locale.fallback }) }))
  const entries = [...models.values()].filter(model => model.localization !== 'none').sort((left, right) => left.id < right.id ? -1 : 1)
    // Dynamic All stays { mode: 'all' }; it is never expanded into the current locale list.
    .map(model => [model.id, { locales: modelLocalePolicy(model.id, state) }] as const)
  return { version: 1, localization: { defaultLocale: state.defaultLocale, locales }, models: Object.fromEntries(entries) }
}

type UsageLookup = (model: string, locale: string) => Promise<Parameters<typeof modelLocaleUsageLabel>[0] | undefined>

/** Pure, read-only comparison. Every returned change is ordered so each step is valid for the previous ones. */
export async function buildPlan(desired: AppConfiguration, state: ProjectLocalizationState, models: ReadonlyMap<string, CompiledModel>, usage: UsageLookup): Promise<ConfigurationPlan> {
  if (!state.initialized || !state.defaultLocale || !state.projectName || !state.initializedAt) {
    throw new OperationError('PROJECT_NOT_INITIALIZED', 'Configuration can only be planned for an initialized project. Use the protected first-run setup first.')
  }
  const changes: ConfigurationChange[] = []
  const unchanged: ConfigurationUnchanged[] = []
  const blockers: ConfigurationBlocker[] = []
  const current = new Map(state.locales.map(locale => [locale.code, locale]))
  const known = new Set(current.keys())

  const registrations: ConfigurationChange[] = []
  const updates: ConfigurationChange[] = []
  for (const declared of desired.localization?.locales ?? []) {
    const existing = current.get(declared.code)
    if (!existing) {
      const locale = prepareNewContentLocale(declared)
      registrations.push({ op: 'locale.register', locale, description: `Register locale ${locale.code} (${locale.label})` })
      known.add(locale.code)
      continue
    }
    const next = prepareContentLocale({
      code: existing.code,
      label: declared.label ?? existing.label,
      direction: declared.direction ?? existing.direction,
      // null clears, omission preserves.
      group: declared.group === undefined ? existing.group : declared.group,
      fallback: declared.fallback === undefined ? existing.fallback : declared.fallback,
      flag: declared.flag === null ? undefined : declared.flag ?? existing.flag,
    })
    if (sameLocale(existing, next)) unchanged.push({ kind: 'locale', id: existing.code, description: `Locale ${existing.code} is up to date` })
    else updates.push({ op: 'locale.update', from: existing, locale: next, description: `Update metadata of locale ${existing.code}` })
  }
  // Apply targets first, including chain reversals. Each intermediate state must also be valid.
  const finalLocales = new Map(current)
  for (const change of [...registrations, ...updates]) {
    if (change.op === 'locale.register' || change.op === 'locale.update') finalLocales.set(change.locale.code, change.locale)
  }
  const chains = localeChains([...finalLocales.values()])
  const depth = (change: ConfigurationChange) => 'locale' in change ? chains.get(change.locale.code)?.length ?? 1 : 0
  changes.push(...[...registrations, ...updates].sort((a, b) => depth(a) - depth(b)))

  const wantedDefault = desired.localization?.defaultLocale
  if (wantedDefault !== undefined) {
    if (!known.has(wantedDefault)) blockers.push({ code: 'DEFAULT_LOCALE_REQUIRED', locale: wantedDefault, message: `Default locale "${wantedDefault}" is neither registered nor declared in this configuration.` })
    else if (wantedDefault === state.defaultLocale) unchanged.push({ kind: 'default', description: `Default locale is ${wantedDefault}` })
    else changes.push({ op: 'default.set', from: state.defaultLocale, to: wantedDefault, description: `Change default locale ${state.defaultLocale} → ${wantedDefault}` })
  }

  // Policies run last so Selected locales may name locales registered earlier in this plan.
  for (const [id, entry] of Object.entries(desired.models ?? {})) {
    if (!entry.locales) continue
    const model = models.get(id)
    if (!model) { blockers.push({ code: 'OPERATION_NOT_FOUND', model: id, message: `Model "${id}" does not exist in the target schema.` }); continue }
    if (model.localization === 'none') { blockers.push({ code: 'INVALID_LOCALIZATION', model: id, message: `Model "${id}" has no locale semantics and cannot have a locale policy.` }); continue }
    const policy = entry.locales
    const unknownLocale = policy.mode === 'selected' ? policy.locales.find(locale => !known.has(locale)) : undefined
    if (unknownLocale) { blockers.push({ code: 'INVALID_LOCALIZATION', model: id, locale: unknownLocale, message: `Locale "${unknownLocale}" selected for model "${id}" is neither registered nor declared in this configuration.` }); continue }
    const from = modelLocalePolicy(id, state)
    if (sameModelLocalePolicy(from, policy)) { unchanged.push({ kind: 'model', id, description: `Model ${id}: ${describePolicy(from)} (unchanged)` }); continue }
    const before = effectiveModelLocales(model, state)
    const after = new Set(policy.mode === 'all' ? [...known] : policy.locales)
    for (const excluded of before.filter(locale => !after.has(locale)).sort()) {
      const used = await usage(id, excluded)
      if (used) blockers.push({ code: 'LOCALE_IN_USE', model: id, locale: excluded, message: `Model "${id}" cannot exclude locale "${excluded}" because protected ${modelLocaleUsageLabel(used)} still use it.` })
    }
    changes.push({ op: 'model.policy', model: id, from, to: policy, description: `Model ${id}: ${describePolicy(from)} → ${describePolicy(policy)}` })
  }

  const body = { planVersion: 1 as const, configurationVersion: 1 as const, target: { projectName: state.projectName, initializedAt: state.initializedAt }, desired, changes, unchanged, blockers, changesRequired: changes.length > 0, eligible: blockers.length === 0 }
  return { ...body, digest: await digest(body) }
}

function describePolicy(policy: ModelLocalePolicy): string {
  return policy.mode === 'all' ? 'All locales' : `Selected(${policy.locales.join(', ')})`
}

/** Plans are untrusted: only the structure is accepted here, and apply recomputes the changes. */
function parsePlan(input: unknown): ConfigurationPlan {
  if (!isRecord(input)) return invalid('A configuration plan must be a JSON object.')
  if (input.planVersion !== 1) return invalid(typeof input.planVersion === 'number' && input.planVersion > 1 ? `Plan format version ${input.planVersion} is newer than this application supports (1).` : 'Plan requires "planVersion": 1.')
  onlyKeys(input, ['planVersion', 'configurationVersion', 'target', 'desired', 'changes', 'unchanged', 'blockers', 'changesRequired', 'eligible', 'digest'], 'Plan')
  const target = input.target
  if (!isRecord(target) || typeof target.projectName !== 'string' || typeof target.initializedAt !== 'string' || input.configurationVersion !== 1) return invalid('Plan target or configuration version is invalid.')
  if (!Array.isArray(input.changes) || !Array.isArray(input.unchanged) || !Array.isArray(input.blockers) || typeof input.digest !== 'string' || !hex64.test(input.digest)) return invalid('Plan structure is invalid.')
  return { ...input, target: { projectName: target.projectName, initializedAt: target.initializedAt }, desired: parseConfiguration(input.desired) } as unknown as ConfigurationPlan
}

export function createConfigurationAPI(database: DatabaseAdapter | undefined, schemaModels: readonly CompiledModel[]): ConfigurationAPI {
  const models = new Map(schemaModels.map(model => [model.id, model]))
  const transactions = projectTransactions(models)
  const requireDatabase = () => {
    if (!database?.localization) throw new OperationError('DATABASE_ADAPTER_ERROR', 'Configuration management requires the project locale registry.')
    return database
  }
  return {
    // One transaction gives the snapshot one consistent read of registry, default and policies.
    exportConfiguration: () => requireDatabase().transaction(async tx => exportConfigurationFrom(await tx.localization!.read(), models)),

    async planConfiguration(desired) {
      const parsed = parseConfiguration(desired)
      const repository = requireDatabase().localization!
      return buildPlan(parsed, await repository.read(), models, (model, locale) => repository.findModelLocaleUsage(model, locale))
    },

    async applyConfiguration(input) {
      const plan = parsePlan(input)
      if (!plan.eligible || plan.blockers.length) throw new OperationError('INVALID_OPERATION', `The plan is blocked: ${plan.blockers[0]?.message ?? 'it is not eligible for application'}. Fix the configuration and plan again.`)
      const { digest: claimed, ...body } = plan
      if (await digest(body) !== claimed) throw new OperationError('INVALID_OPERATION', 'The plan was modified after it was generated. Generate a new plan.')
      return requireDatabase().transaction(async tx => {
        // Project lock first, then the model and locale locks the individual operations take. All writes share this transaction.
        await tx.localization!.lockConfiguration(true)
        const state = await tx.localization!.read()
        const target = state.initialized && state.projectName && state.initializedAt ? { projectName: state.projectName, initializedAt: state.initializedAt } : undefined
        if (!target) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Configuration can only be applied to an initialized project. Use the protected first-run setup first.')
        if (target.projectName !== plan.target.projectName || target.initializedAt !== plan.target.initializedAt) {
          throw new OperationError('INVALID_OPERATION', 'The plan was generated for a different project. Plan again against this target.')
        }
        const fresh = await buildPlan(plan.desired, state, models, (model, locale) => tx.localization!.findModelLocaleUsage(model, locale))
        if (canonicalJson(fresh.changes) !== canonicalJson(plan.changes)) {
          throw new OperationError('CONCURRENCY_CONFLICT', 'The configuration changed after this plan was generated. Nothing was applied; export the current configuration and plan again.')
        }
        if (fresh.blockers.length) throw new OperationError(fresh.blockers[0]!.code, fresh.blockers[0]!.message)
        if (!fresh.changes.length) return { status: 'no-op', changes: [], configuration: exportConfigurationFrom(state, models) } satisfies ConfigurationApplyResult
        // Execute only the freshly recomputed changes, never the instructions found in the file.
        for (const change of fresh.changes) await executeChange(tx, transactions, change)
        return { status: 'applied', changes: fresh.changes, configuration: exportConfigurationFrom(await tx.localization!.read(), models) } satisfies ConfigurationApplyResult
      })
    },
  }
}

async function executeChange(tx: DatabaseTransaction, transactions: ReturnType<typeof projectTransactions>, change: ConfigurationChange): Promise<void> {
  switch (change.op) {
    case 'locale.register': await transactions.registerLocale(tx, change.locale); break
    case 'locale.update': await transactions.updateLocale(tx, { code: change.locale.code, label: change.locale.label, direction: change.locale.direction, flag: change.locale.flag ?? null, group: change.locale.group ?? null, fallback: change.locale.fallback ?? null }); break
    case 'default.set': await transactions.setDefaultLocale(tx, change.to); break
    case 'model.policy': await transactions.setModelLocalePolicy(tx, change.model, change.to, change.from); break
  }
}

/** JSON with sorted keys, so equal values serialize identically regardless of property order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}

async function digest(value: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(value)))
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

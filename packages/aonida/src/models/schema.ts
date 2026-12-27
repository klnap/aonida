import { resolveEncryption } from './encryption.js'
import { imageMapConfig, type ImageMapConfig } from './image-map-config.js'
import { mediaPolicy, type MediaPolicy } from './media-presets.js'
import { compileMeasurement, type MeasurementConfig } from './measurement.js'
import { telephoneOptions } from './telephone.js'
import { compileIndexes, type CompiledIndex } from './indexes.js'
import { comparisons } from '../contracts/dashboard/field-condition.js'
import { isTextField } from './text-field.js'
import { compileLifecycle, type CompiledLifecycle } from './lifecycle.js'
import { unknownDeclaration } from '../declaration-checks.js'
import { defaultDocumentIdPrefix } from './identity.js'
import { normalizeDashboardText } from "./i18n.js"
import type { LocalizedDashboardText } from "./i18n.js"
import * as flagSvgs from 'country-flag-icons/string/3x2'
import { fail } from '../errors.js'
import { BlockRegistry, FieldRegistry, ModelRegistry, isJsonValue, registerBuiltinFields } from './registry.js'
import { compileModelSearch } from "../../../modules/content/search.js"
import type { CompiledModelSearch } from "../../../modules/content/search.js"
import type { ArrayField, Block, BlocksField, AppDefinition, Field, GroupField, LocalizationMode, LogicalDataType, Model, RelationshipField, SelectField } from './types.js'
import { canonicalLocaleCode, prepareContentLocale } from "../../../modules/localization/localization.js"
import { validateComputationGraph } from "../../../modules/content/computation.js"
import type { StorageAdapter } from '../providers/storage/types.js'

export interface CompiledField {
  readonly encrypted?: boolean
  readonly encryptionSource?: 'inherited' | 'field'
  readonly exact?: true
  readonly resolveOptions?: import('./validation.js').OptionSource
  readonly dependsOn?: readonly string[]
  readonly linkTypes?: readonly import('./types.js').LinkKind[]
  readonly linkModels?: readonly string[]
  readonly linkUploads?: readonly string[]
  readonly usage?: MediaPolicy
  readonly name: string
  readonly path: string
  readonly type: string
  readonly dataType: LogicalDataType
  readonly identifierFrom?: string
  readonly previousName?: string
  readonly opaqueReferences?: true
  readonly searchText?: true
  /** Module that owns a safe custom Dashboard renderer for this explicitly reference-free scalar field. */
  readonly rendererModule?: string
  readonly localized: boolean
  readonly slugResolver?: import('./field-dependencies.js').Compute
  readonly compute?: import('./field-dependencies.js').Compute
  readonly nullable?: boolean
  readonly required: boolean
  readonly requiredWhen?: import("./types.js").FieldRequirement
  /** Server-only Zod rules. Kept non-enumerable in compiled models and never sent to clients. */
  readonly validate?: import('./validation.js').FieldValidation
  readonly index?: true
  readonly unique: boolean
  readonly readOnly?: boolean
  readonly sensitive?: true
  readonly trackChanges: boolean
  readonly content?: import('../../../modules/content/public/types.js').ContentFieldAccess
  readonly label?: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly placeholder?: LocalizedDashboardText
  readonly pattern?: string
  readonly prefix?: LocalizedDashboardText
  readonly suffix?: LocalizedDashboardText
  readonly admin?: import('./types.js').FieldAdminConfig
  readonly defaultValue?: import('./types.js').JsonValue
  readonly initialize?: import('./types.js').FieldInitializer
  readonly writeOperations?: readonly string[]
  readonly immutable?: true
  readonly defaultFrom?: string
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly precision?: number
  readonly normalize?: (value: string) => string
  readonly imageMap?: ImageMapConfig
  readonly measurement?: MeasurementConfig
  readonly telephone?: import('./telephone.js').TelephoneOptions
  readonly minLength?: number
  readonly maxLength?: number
  readonly minRows?: number
  readonly maxRows?: number
  readonly source?: string
  readonly alpha?: boolean
  readonly palette?: readonly string[]
  readonly language?: 'javascript' | 'json' | 'text'
  readonly minSelections?: number
  readonly maxSelections?: number
  readonly itemType?: 'string' | 'number' | 'boolean'
  readonly valueType?: 'string' | 'number' | 'boolean'
  readonly minItems?: number
  readonly maxItems?: number
  readonly uniqueItems?: boolean
  readonly uniqueBy?: readonly (readonly string[])[]
  readonly unit?: 'seconds' | 'minutes' | 'hours'
  readonly scale?: number
  readonly roundingMode?: import('./exact-number.js').DecimalRoundingMode
  readonly minValue?: string
  readonly maxValue?: string
  readonly currencies?: readonly string[]
  readonly options?: readonly { readonly label: LocalizedDashboardText; readonly value: string }[]
  readonly optionsFrom?: import('./types.js').DynamicOptionsSource
  readonly relationTo?: string
  readonly weak?: boolean
  readonly nativeUserDirectory?: true
  readonly targets?: readonly string[]
  readonly variants?: readonly { readonly id: string; readonly label: LocalizedDashboardText; readonly valueType: 'string' | 'number' | 'boolean' }[]
  readonly allowedHosts?: readonly string[]
  readonly hasMany?: boolean
  readonly inverse?: string
  readonly assignment?: 'non-overlapping'
  readonly filter?: import('./types.js').RelationshipFilter
  readonly expression?: import('./types.js').ComputationExpression
  readonly resultType?: import('./types.js').ComputationResultType
  readonly richTextConstraints?: import('./types.js').RichTextConstraints
  readonly richTextFeatures?: readonly string[]
  readonly excludedRichTextFeatures?: readonly string[]
  readonly fields?: readonly CompiledField[]
  readonly blocks?: readonly CompiledBlock[]
  readonly columns?: readonly CompiledField[]
  readonly maxColumns?: number
  readonly allowedColumnTypes?: readonly import('./types.js').TableColumnType[]
}

export interface CompiledBlock {
  readonly id: string
  readonly label?: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly icon?: import('./types.js').BlockIcon
  readonly summary?: readonly string[]
  readonly fields: readonly CompiledField[]
}

export interface CompiledModel {
  readonly internal?: boolean
  readonly provenance?: Readonly<Record<string, 'framework' | 'app' | 'model' | 'capability'>>
  readonly dashboardDisabled?: boolean
  readonly timestamps?: import('./defaults.js').Clocks
  readonly useAsTitle?: string
  readonly encrypted?: boolean
  readonly indexKeyId?: string
  readonly encryptedPaths?: readonly string[]
  readonly tableName?: string
  readonly indexes?: readonly CompiledIndex[]
  readonly access?: import("../../../modules/auth/index.js").ModelRecordAccess
  readonly adminSearch?: CompiledModelSearch
  readonly search?: CompiledModelSearch
  readonly manualOrderField?: string
  readonly hierarchy?: true
  readonly orderable?: true
  readonly path?: { readonly mode: 'slug' | 'path' }
  readonly id: string
  readonly idPrefix: string
  /** Server-only cross-field rules. Kept non-enumerable and never sent to clients. */
  readonly validate?: import('./validation.js').ModelValidation
  readonly singleton: boolean
  readonly publicationCompleteness?: import('./types.js').PublicationCompleteness
  readonly lifecycle: CompiledLifecycle
  readonly publishing: boolean
  readonly contentPublic: boolean
  readonly localization: LocalizationMode
  readonly label?: LocalizedDashboardText
  readonly labels?: { readonly singular: LocalizedDashboardText; readonly plural: LocalizedDashboardText }
  readonly description?: LocalizedDashboardText
  readonly admin?: import('./types.js').ModelAdminConfig
  readonly upload?: { readonly storage: string; readonly mimeTypes: readonly string[]; readonly maxSizeBytes: number }
  readonly fields: readonly CompiledField[]
}

export interface CompiledSchema {
  readonly owners?: readonly { readonly owner: string; readonly directory: string; readonly models?: readonly string[] }[]
  /** Migration owners retained for disabled modules; never scheduled for runtime migration. */
  readonly retainedOwners?: readonly { readonly owner: string; readonly directory: string; readonly models?: readonly string[] }[]
  /** Persistence-only models for inactive modules, excluded from AppServices runtime registration. */
  readonly internalModels?: readonly CompiledModel[]
  readonly retainedModels?: readonly CompiledModel[]
  readonly version: 1
  /** Optional package-owned persistence capabilities requested by registered native modules. */
  readonly redirects?: true
  readonly translationDrift?: { readonly sourceLocale: string }
  readonly models: readonly CompiledModel[]
}

/** Compile JSON-backed IAM profile fields with the same registered Field Engine definitions used by content models. */
export function compileAccessUserFields(fields: readonly Field[], fieldTypes: FieldRegistry, blocks: BlockRegistry): readonly CompiledField[] {
  if (!Array.isArray(fields)) fail('INVALID_CONFIG', 'accessManagement.userFields must be an array.')
  const modelId = 'access-user-profile'
  const names = new Set<string>()
  for (const field of fields) {
    fieldTypes.validate(field, modelId)
    if (names.has(field.name)) fail('DUPLICATE_FIELD', `User profile field "${field.name}" is declared more than once.`)
    names.add(field.name)
    assertProfileFieldStorage(field, blocks, new Set())
  }
  const compiled = fields.map(field => compileField(field, modelId, '', false, 'none', fieldTypes, blocks, new Set(), new Set()))
  validateFieldDefaults(compiled, modelId)
  validateFieldConditions(compiled, compiled, modelId)
  return compiled
}

function assertProfileFieldStorage(field: Field, blocks: BlockRegistry, active: Set<string>): void {
  if (field.encrypted) fail('INVALID_CONFIG', 'User profiles do not support field encryption.')
  if (field.type === 'relationship' || field.type === 'assetUsage' || field.type === 'identifier') {
    fail('INVALID_FIELD', `User profile field "${field.name}" uses ${field.type}, which requires native relational or document persistence.`)
  }
  if ('fields' in field) for (const child of field.fields) assertProfileFieldStorage(child, blocks, active)
  if (isBlocksField(field)) for (const reference of field.blocks) {
    const block = typeof reference === 'string' ? blocks.get(reference) : reference
    if (!block) fail('INVALID_FIELD', `User profile field "${field.name}" references an unknown block "${reference}".`)
    if (active.has(block.id)) fail('INVALID_FIELD', `Circular block definition in user profile field "${field.name}".`)
    active.add(block.id)
    for (const child of block.fields) assertProfileFieldStorage(child, blocks, active)
    active.delete(block.id)
  }
}

export function compileLogicalSchema(config: AppDefinition, models: ModelRegistry, fields: FieldRegistry, blocks: BlockRegistry = new BlockRegistry(), richTextFeatureNames: readonly string[] = []): CompiledSchema {
  validateRegisteredBlockGraph(blocks)
  const localization = config.localization
  if (config.translationDrift && localization?.translationDrift) {
    fail('INVALID_CONFIG', 'Set translationDrift at the project root or use its legacy localization compatibility field, not both.')
  }
  const translationDrift = config.translationDrift ?? localization?.translationDrift
  if (localization) {
    const canonicalLocales = localization.locales.map(canonicalLocaleCode)
    if (new Set(canonicalLocales).size !== canonicalLocales.length) {
      fail('INVALID_LOCALIZATION', 'Legacy localization initialization input contains duplicate canonical locale codes.')
    }
    for (const [code, metadata] of Object.entries(localization.localeMetadata ?? {})) {
      const canonical = canonicalLocaleCode(code)
      if (!canonicalLocales.includes(canonical) || canonical !== code || !metadata || typeof metadata !== 'object' ||
        Array.isArray(metadata) || metadata.flag === null) {
        fail('INVALID_LOCALIZATION', `Invalid locale metadata for "${code}".`)
      }
      prepareContentLocale({ ...metadata, code })
    }
    if (localization.locales.length === 0) {
      fail('INVALID_LOCALIZATION', 'Legacy localization initialization input must contain at least one locale.')
    }
    if (canonicalLocales.includes('all')) {
      fail('INVALID_LOCALIZATION', 'Locale identifier "all" is reserved for the Dashboard locale scope.')
    }
    const defaultLocale = canonicalLocaleCode(localization.defaultLocale)
    if (!canonicalLocales.includes(defaultLocale)) {
      fail('INVALID_LOCALIZATION', `Default locale "${localization.defaultLocale}" is not included in legacy initialization locales.`)
    }
  }
  if (translationDrift) canonicalLocaleCode(translationDrift.sourceLocale)
  if (config.media?.serverProcessor !== undefined &&
    (typeof config.media.serverProcessor?.process !== 'function' || typeof config.media.serverProcessor?.captureVideoPoster !== 'function')) {
    fail('INVALID_CONFIG', 'AppConfig.media.serverProcessor must implement process and captureVideoPoster.')
  }
  if (config.initialization) {
    if (!config.initialization.locale && !config.localization) {
      fail('INVALID_CONFIG', 'AppConfig.initialization requires an initial locale. A project name alone is only accepted alongside legacy AppConfig.localization backfill.')
    }
    if (config.initialization.projectName !== undefined && (!config.initialization.projectName.trim() || config.initialization.projectName.trim().length > 120)) {
      fail('INVALID_CONFIG', 'Project initialization projectName must contain 1 to 120 characters.')
    }
    if (config.initialization.locale) prepareContentLocale(config.initialization.locale)
  }
  const compiledModels = localizedModelsAndNone(models, fields, blocks).map(model => {
    const contributions = config.modules?.flatMap(module => module.searchableFields?.filter(item => item.model === model.id).flatMap(item => item.fields) ?? []) ?? []
    const search = compileModelSearch(models.get(model.id)!, model.fields, contributions)
    const adminSearch = compileModelSearch(models.get(model.id)!, model.fields, [], true)
    const compiled: CompiledModel = { ...model, ...(adminSearch ? { adminSearch } : {}), ...(search ? { search } : {}) }
    if (model.validate) Object.defineProperty(compiled, 'validate', { value: model.validate, enumerable: false })
    return compiled
  })
  const inactiveModules = config.inactiveModules ?? []
  const retainedModels: CompiledModel[] = []
  if (inactiveModules.length) {
    // Compile inactive model definitions and extensions in an isolated registry. These definitions are
    // used only for database diff planning, so they cannot become visible through the runtime ModelRegistry.
    for (const module of inactiveModules) for (const extension of module.extensions ?? []) {
      const target = compiledModels.find(model => model.id === extension.model)
      if (target && (target.lifecycle.drafts || target.lifecycle.revisions)) {
        fail('FIELD_EXTENSION_CONFLICT', `Keep "${module.name}" enabled with "${target.id}" to preserve draft and revision fields, or use a related model.`)
      }
    }
    const persistenceFields = new FieldRegistry()
    registerBuiltinFields(persistenceFields)
    const allModules = [...(config.modules ?? []), ...inactiveModules]
    for (const module of allModules) for (const field of module.fields ?? []) {
      persistenceFields.register(field, `module "${module.name}"`, module.name)
    }
    const persistenceBlocks = new BlockRegistry()
    for (const module of allModules) for (const block of module.blocks ?? []) persistenceBlocks.register(block, module.name, persistenceFields)
    const persistenceModels = new ModelRegistry(config.models, allModules, persistenceFields, config.defaults)
    const retainedIds = new Set<string>([
      ...inactiveModules.flatMap(module => module.models?.map(model => model.id) ?? []),
      ...inactiveModules.flatMap(module => module.extensions?.map(extension => extension.model) ?? []),
    ])
    retainedModels.push(...localizedModelsAndNone(persistenceModels, persistenceFields, persistenceBlocks)
      .filter(model => retainedIds.has(model.id)))
  }
  const prefixes = new Map<string, string>()
  for (const model of compiledModels) {
    const domain = config.modules?.find(module => module.models?.some(item => item.id === model.id))
    for (const field of model.fields) for (const name of field.writeOperations ?? []) {
      const declaration = (domain?.models ?? config.models).find(item => item.id === model.id)
      if (!declaration?.fields.some(item => item.name === field.name && item.access?.write.operations.includes(name)) ||
          !(domain ? [domain] : config.modules)?.some(module => module.operations?.some(op => op.name === name && op.kind === 'mutation')))
        fail('INVALID_FIELD', `Register operation "${name}" with the owner of "${model.id}.${field.name}".`)
    }
    const owner = prefixes.get(model.idPrefix)
    if (owner) fail('INVALID_MODEL', `Models "${owner}" and "${model.id}" share document prefix "${model.idPrefix}". Set a distinct idPrefix.`)
    prefixes.set(model.idPrefix, model.id)
  }
  const stores = config.providers?.storage ?? {}
  const storageIds = new Map<string, StorageAdapter>()
  for (const [purpose, adapter] of Object.entries(stores)) {
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(purpose)) fail('INVALID_CONFIG', `Storage purpose "${purpose}" must be a lowercase identifier.`)
    validateStorageAdapter(adapter, `AppConfig.providers.storage.${purpose}`)
    const sameId = storageIds.get(adapter.id)
    if (sameId && sameId !== adapter) fail('INVALID_CONFIG', `Storage provider ID "${adapter.id}" refers to different adapter instances.`)
    storageIds.set(adapter.id, adapter)
  }
  for (const [purpose, adapter] of Object.entries(stores)) {
    if (adapter.raw === undefined) continue
    if (Object.values(stores).includes(adapter.raw)) fail('INVALID_CONFIG', 'Raw storage must be isolated from managed provider namespaces.')
    validateStorageAdapter(adapter.raw, `AppConfig.providers.storage.${purpose}.raw`)
  }
  const mediaStorage = stores.media ?? stores.default
  if (config.providers?.upload) {
    const transport = config.providers?.upload
    const endpoint = (() => { try { return new URL(transport.endpoint) } catch { return undefined } })()
    const target = mediaStorage?.id === transport.storage ? mediaStorage : undefined
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(transport.id) || !/^[a-z][a-z0-9-]{0,62}$/.test(transport.protocol) || !endpoint || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(endpoint.hostname)) ||
      !target?.capabilities.directUpload || !target.capabilities.directUploadProtocols?.includes(transport.protocol) || typeof transport.secret !== 'string' || new TextEncoder().encode(transport.secret).byteLength < 32 || transport.maxSizeBytes !== undefined && (!Number.isSafeInteger(transport.maxSizeBytes) || transport.maxSizeBytes < 1 || transport.maxSizeBytes > 90_000_000)) {
      fail('INVALID_CONFIG', 'AppConfig.providers.upload must use a safe HTTPS endpoint, a provider-supported upload protocol, a 32-byte transport secret, and a transfer cap no greater than 90,000,000 bytes.')
    }
  }
  for (const model of compiledModels) {
    const definition = models.get(model.id)
    if (definition?.labels && (typeof definition.labels.singular === 'string' && !definition.labels.singular.trim() || typeof definition.labels.plural === 'string' && !definition.labels.plural.trim())) {
      fail('INVALID_MODEL', `Model "${model.id}" labels.singular and labels.plural must be non-empty.`)
    }
    if (!definition || definition.singleton) {
      if (definition && 'upload' in definition && definition.upload) fail('INVALID_MODEL', `Singleton "${model.id}" cannot enable uploads.`)
      continue
    }
    const upload = definition.upload
    if (!upload) continue
    const options = upload === true ? {} : upload
    if (Object.hasOwn(options, 'storage')) fail('INVALID_CONFIG', `Upload model "${model.id}" must use the application storage provider.`)
    const storage = mediaStorage?.id ?? 'local'
    const maxSizeBytes = options.maxSizeBytes ?? 100 * 1024 * 1024
    if (!Number.isSafeInteger(maxSizeBytes) || maxSizeBytes < 1) fail('INVALID_CONFIG', `Upload model "${model.id}" maxSizeBytes must be a positive safe integer.`)
    const mimeTypes = options.mimeTypes ?? ['image/*', 'video/*', 'audio/*', 'application/pdf', 'application/octet-stream']
    if (!mimeTypes.length || mimeTypes.some(value => typeof value !== 'string' || !/^[\w.+-]+\/(?:[\w.+*-]+)$/.test(value))) fail('INVALID_CONFIG', `Upload model "${model.id}" must define valid MIME types.`)
    Object.assign(model, { upload: { storage, mimeTypes: [...mimeTypes], maxSizeBytes } })
  }
  const knownRichTextFeatures = new Set(['table', 'taskList', 'media', ...richTextFeatureNames])
  for (const model of compiledModels) for (const field of flattenFields(model.fields)) if (field.type === 'richText') {
    for (const feature of field.richTextFeatures ?? []) if (!knownRichTextFeatures.has(feature)) fail('INVALID_FIELD', `Rich text field "${model.id}.${field.path}" references unknown feature "${feature}".`)
    for (const feature of field.excludedRichTextFeatures ?? []) if (!['table', 'taskList'].includes(feature)) fail('INVALID_FIELD', `Rich text field "${model.id}.${field.path}" cannot exclude unknown built-in feature "${feature}".`)
  }
  for (const model of compiledModels) for (const field of flattenFields(model.fields)) {
    if (field.linkTypes) {
      if (field.linkModels?.some(id => !compiledModels.some(target => target.id === id && !target.upload)))
        fail('INVALID_FIELD', 'Unknown internal link model at ' + field.path)
      Object.assign(field, { linkUploads: compiledModels.filter(target => target.upload).map(target => target.id) })
    }
    if (field.type === 'identifier' && !model.fields.some(source => source.name === field.identifierFrom && !source.sensitive && (source.type === 'text' || source.type === 'textarea'))) {
      fail('INVALID_FIELD', `Identifier "${model.id}.${field.path}" must derive from an existing root text or textarea field.`)
    }
    if (field.previousName && (model.fields.some(candidate => candidate.name === field.previousName) ||
      model.fields.some(candidate => candidate !== field && candidate.previousName === field.previousName))) {
      fail('INVALID_FIELD', `Former field name "${model.id}.${field.previousName}" conflicts with another field.`)
    }
    if (field.type === 'assetUsage' && field.relationTo === '') {
      const targets = compiledModels.filter(target => target.upload)
      if (targets.length !== 1) fail('INVALID_FIELD', `Media field "${model.id}.${field.path}" needs one upload model or an explicit to target.`)
      Object.assign(field, { relationTo: targets[0]!.id })
    }
    if (field.type === 'assetUsage' && !compiledModels.some(target => target.id === field.relationTo && target.upload)) {
      fail('INVALID_FIELD', `Asset usage "${model.id}.${field.path}" must target an upload collection.`)
    }
    for (const target of field.targets ?? (field.relationTo ? [field.relationTo] : [])) {
      if (!model.internal && compiledModels.some(candidate => candidate.id === target && candidate.internal))
        fail('INVALID_FIELD', 'Internal models cannot be relationship targets of public models.')
      if (!compiledModels.some(candidate => candidate.id === target)) {
        if (retainedModels.some(candidate => candidate.id === target))
          fail('INVALID_CONFIG', `Field "${model.id}.${field.path}" needs disabled model "${target}". Enable its module or reconcile the relationship before deactivation.`)
        unknownDeclaration('MODEL_NOT_FOUND', `Field "${model.id}.${field.path}" references missing model "${target}".`,
          `${model.id}.${field.path}`, target, compiledModels.map(candidate => candidate.id))
      }
    }
    if (field.type === 'relationship' && field.assignment === 'non-overlapping' && compiledModels.some(target => target.id === field.relationTo) && !compiledModels.some(target => target.id === field.relationTo && target.hierarchy)) {
      fail('INVALID_FIELD', `Non-overlapping relationship "${model.id}.${field.path}" must target a hierarchy-enabled collection.`)
    }
    if (field.type === 'relationship' && field.filter) {
      const source = model.fields.find(candidate => candidate.name === field.filter!.sourceField)
      const target = compiledModels.find(candidate => candidate.id === field.relationTo)
      const targetField = target?.fields.find(candidate => candidate.name === field.filter!.targetField)
      const scalarTypes = new Set(['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime'])
      if (field.path.includes('.') || field.path.includes('[') || !source || source.sensitive || source.encrypted || targetField?.encrypted || targetField?.sensitive || source.localized !== field.localized || !scalarTypes.has(source.dataType) || target && !targetField || targetField && (!scalarTypes.has(targetField.dataType) || source.dataType !== targetField.dataType)) {
        fail('INVALID_FIELD', `Relationship filter "${model.id}.${field.path}" must connect same-scope root scalar fields of the same type.`)
      }
    }
  }
  for (const model of compiledModels) validateFieldDefaults(model.fields, model.id)
  validateComputationGraph(compiledModels)
  for (const model of compiledModels) if (model.path) {
    const slug = model.fields.find(field => field.name === 'slug' && field.type !== 'identifier' && field.dataType === 'string' && !field.hasMany)
    if (!slug) fail('INVALID_MODEL', `Path configuration on "${model.id}" requires a root string field named "slug".`)
  }
  const owners: { owner: string; directory: string; models?: readonly string[] }[] = []
  function register(owner: string, directory: string | URL | undefined, models?: readonly string[]) {
    if (directory === undefined) return
    if (directory instanceof URL) {
      if (directory.protocol !== 'file:' || directory.host || directory.search || directory.hash ||
          !directory.pathname.endsWith('/') || owners.some(entry => entry.directory === directory.href))
        fail('INVALID_CONFIG', 'Use a distinct local migration directory URL for ' + owner)
      owners.push({ owner, directory: directory.href, ...(models?.length && { models }) })
      return
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner) || typeof directory !== 'string' ||
        directory.split('/').some(segment => !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(segment)) ||
        directory === 'orm' || owners.some(entry => entry.directory === directory))
      fail('INVALID_CONFIG', `Use a distinct relative migration directory for "${owner}".`)
    owners.push({ owner, directory, ...(models?.length && { models }) })
  }
  for (const model of config.models) register('model:' + model.id, model.migrations)
  for (const module of config.modules ?? []) {
    for (const model of module.models ?? []) register('model:' + model.id, model.migrations)
    register('module:' + module.name, module.migrations, module.models?.filter(model => !model.migrations).map(model => model.id))
  }
  const activeOwners = owners.length
  for (const module of inactiveModules) {
    for (const model of module.models ?? []) register('model:' + model.id, model.migrations)
    // Keep ownership for safe physical routing, but do not expose disabled owner migrations as runnable.
    register('module:' + module.name, module.migrations, module.models?.filter(model => !model.migrations).map(model => model.id))
  }
  const retainedOwners = owners.splice(activeOwners)
  return {
    ...(owners.length ? { owners } : {}),
    ...(retainedOwners.length ? { retainedOwners } : {}),
    ...(retainedModels.length ? { retainedModels } : {}),
    version: 1,
    ...(config.modules?.some(module => module.name === 'redirects' && module.redirects !== undefined) ? { redirects: true as const } : {}),
    ...(translationDrift ? { translationDrift: { sourceLocale: canonicalLocaleCode(translationDrift.sourceLocale) } } : {}),
    ...(compiledModels.some(m => m.internal) && { internalModels: compiledModels.filter(m => m.internal) }),
    models: compiledModels.filter(m => !m.internal),
  }
}

function validateStorageAdapter(value: unknown, path: string): asserts value is import('../providers/storage/types.js').StorageAdapter {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('INVALID_CONFIG', `${path} must be a single storage adapter.`)
  }
  const adapter = value as Record<string, unknown>
  if (typeof adapter.id !== 'string' || !/^[a-z][a-z0-9_-]{0,62}$/.test(adapter.id)) {
    fail('INVALID_CONFIG', `${path} has an invalid storage adapter ID.`)
  }
  for (const method of ['put', 'get', 'stat', 'delete']) if (typeof adapter[method] !== 'function') {
    fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" must implement ${method}().`)
  }
  if (adapter.listKeys !== undefined && typeof adapter.listKeys !== 'function' ||
      adapter.close !== undefined && typeof adapter.close !== 'function' ||
      adapter.durable !== undefined && typeof adapter.durable !== 'boolean') {
    fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" has an invalid optional storage capability.`)
  }
  const capabilities = adapter.capabilities
  if (typeof capabilities !== 'object' || capabilities === null || Array.isArray(capabilities)) {
    fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" must declare storage capabilities explicitly.`)
  }
  const declared = capabilities as Record<string, unknown>
  for (const key of ['rangeReads', 'directUpload', 'imageTransformations', 'videoTransformations', 'signedDelivery']) {
    if (typeof declared[key] !== 'boolean') fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" must declare ${key} capability.`)
  }
  if (declared.publiclyReadable !== undefined && typeof declared.publiclyReadable !== 'boolean') {
    fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" has an invalid publiclyReadable capability.`)
  }
  const protocols = declared.directUploadProtocols
  if (protocols !== undefined && (!Array.isArray(protocols) || protocols.some(protocol => typeof protocol !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(protocol)) || new Set(protocols).size !== protocols.length)) {
    fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" has invalid direct-upload protocol declarations.`)
  }
  if (adapter.directUploadContext !== undefined && (typeof adapter.directUploadContext !== 'object' || adapter.directUploadContext === null || Array.isArray(adapter.directUploadContext) ||
      Object.values(adapter.directUploadContext as Record<string, unknown>).some(item => typeof item !== 'string'))) {
    fail('INVALID_CONFIG', `${path} adapter "${adapter.id}" has an invalid direct-upload context.`)
  }
}

function validateRegisteredBlockGraph(registry: BlockRegistry): void {
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (block: Block, stack: readonly string[]): void => {
    const current = state.get(block.id)
    if (current === 'done') return
    if (current === 'visiting') fail('INVALID_FIELD', `Circular block definitions: ${[...stack, block.id].join(' -> ')}.`)
    state.set(block.id, 'visiting')
    for (const reference of referencedBlocks(block.fields)) {
      const nested = typeof reference === 'string' ? registry.get(reference) : reference
      if (!nested) fail('INVALID_FIELD', `Block "${block.id}" references unknown block "${reference}".`)
      visit(nested, [...stack, block.id])
    }
    state.set(block.id, 'done')
  }
  for (const block of registry.getAll()) visit(block, [])
}

function referencedBlocks(fields: readonly Field[]): (string | Block)[] {
  return fields.flatMap(field => {
    if (isBlocksField(field)) return [...field.blocks]
    if (isGroupField(field) || isArrayField(field)) return referencedBlocks(field.fields)
    return []
  })
}

function localizedModelsAndNone(models: ModelRegistry, fields: FieldRegistry, blocks: BlockRegistry): CompiledModel[] {
  return models.getAll().map(model => {
    const mode = model.localization ?? 'document'
    const inherited = mode === 'document' || !!model.localizeFields
    const lifecycle = compileLifecycle(model.lifecycle, { singleton: Boolean(model.singleton), localization: mode, upload: 'upload' in model && model.upload })
    const policy = model.publicationCompleteness
    if (policy !== undefined && (!lifecycle.drafts || mode === 'none' || (policy !== 'all-locales' && policy !== 'started-locales'))) {
      fail('INVALID_LOCALIZATION', `Invalid publication completeness policy for "${model.id}".`)
    }
    const compiledFields = model.fields.map(field => compileField(field, model.id, '', inherited, mode, fields, blocks, new Set(), new Set()))
    const encryptedPaths = resolveEncryption(model, compiledFields)
    if (model.useAsTitle !== undefined && !compiledFields.some(field =>
      field.name === model.useAsTitle && ['text', 'textarea', 'slug'].includes(field.type) &&
      !field.sensitive && !field.encrypted && !field.hasMany && !field.admin?.hidden && !field.admin?.condition)) {
      fail('INVALID_MODEL', `Model "${model.id}" requires a readable root text field for useAsTitle.`)
    }
    validateFieldConditions(compiledFields, compiledFields, model.id)
    const manualOrderField = 'manualOrderField' in model ? model.manualOrderField : undefined
    if (manualOrderField !== undefined && (!lifecycle.drafts || model.singleton ||
        !compiledFields.some(field => field.name === manualOrderField && field.type === 'number' && !field.localized && !field.unique))) {
      fail('INVALID_FIELD', `Manual ordering for "${model.id}" requires a shared, non-unique number field on a publishing collection.`)
    }
    const timestamps = typeof model.timestamps === 'object' ? model.timestamps : undefined
    const indexes = compileIndexes(model.id, compiledFields, model.indexes, timestamps)
    const compiled: CompiledModel = {
      ...(model.internal && { internal: true }),
      ...(model.provenance && { provenance: model.provenance }),
      ...(model.dashboardDisabled && { dashboardDisabled: true }),
      ...(timestamps && { timestamps }),
      ...(model.useAsTitle && { useAsTitle: model.useAsTitle }),
      ...(model.encrypted !== undefined && { encrypted: model.encrypted }),
      ...(encryptedPaths.length && { encryptedPaths }),
      ...(indexes.length ? { indexes } : {}),
      id: model.id,
      ...(model.tableName !== undefined && { tableName: model.tableName }),
      idPrefix: model.idPrefix ?? defaultDocumentIdPrefix(model.id),
      ...(model.access !== undefined ? { access: model.access } : {}),
      singleton: model.singleton === true,
      lifecycle, publishing: Boolean(lifecycle.drafts),
      contentPublic: model.content?.public === true,
      ...(policy ? { publicationCompleteness: policy } : {}),
      localization: mode,
      ...(model.label !== undefined ? { label: normalizeDashboardText(model.label, `${model.id}.label`) } : {}),
      ...(model.labels !== undefined ? { labels: { singular: normalizeDashboardText(model.labels.singular, `${model.id}.labels.singular`), plural: normalizeDashboardText(model.labels.plural, `${model.id}.labels.plural`) } } : {}),
      ...(model.description !== undefined ? { description: normalizeDashboardText(model.description, `${model.id}.description`) } : {}),
      ...(model.admin !== undefined ? { admin: compileModelAdmin(model, compiledFields) } : {}),
      fields: compiledFields,
      ...(model.hierarchy ? { hierarchy: true as const } : {}),
      ...(model.orderable ? { orderable: true as const } : {}),
      ...(model.path ? { path: { ...model.path } } : {}),
      ...(manualOrderField !== undefined ? { manualOrderField } : {}),
    }
    if (model.validate) Object.defineProperty(compiled, 'validate', { value: model.validate, enumerable: false })
    return compiled
  })
}

function compileUniqueBy(field: ArrayField, children: readonly CompiledField[], path: string) {
  const keys = typeof field.uniqueBy === 'string' ? [field.uniqueBy] : field.uniqueBy
  if (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length)
    fail('INVALID_FIELD', `Expected distinct uniqueBy paths at "${path}".`)
  return keys.map((key: unknown) => {
    if (typeof key !== 'string' || !key) fail('INVALID_FIELD', `Expected a uniqueBy path at "${path}".`)
    const parts = key.split('.')
    let scope = children
    for (const [index, part] of parts.entries()) {
      const child = scope.find(candidate => candidate.name === part)
      if (!child || (index === parts.length - 1
        ? !(child.type === 'relationship' && !child.hasMany) && !['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime'].includes(child.dataType)
        : child.type !== 'group'))
        fail('INVALID_FIELD', `Expected a scalar uniqueBy path at "${path}.${key}".`)
      scope = child.fields ?? []
    }
    return parts
  })
}

function compileField(
  field: Field,
  modelId: string,
  parentPath: string,
  inheritedLocalization: boolean,
  mode: LocalizationMode,
  fieldTypes: FieldRegistry,
  blockTypes: BlockRegistry,
  activeFields: Set<object>,
  activeBlocks: Set<string>,
): CompiledField {
  if (activeFields.has(field)) fail('INVALID_FIELD', `Circular field definition in model "${modelId}" at "${parentPath}.${field.name}".`)
  activeFields.add(field)
  const path = parentPath ? `${parentPath}.${field.name}` : field.name
  if (field.access !== undefined) {
    const names = field.access?.write?.operations
    if (parentPath || !Array.isArray(names) || !names.length || new Set(names).size !== names.length ||
        Object.keys(field.access).some(k => k !== 'write') || Object.keys(field.access.write).some(k => k !== 'operations') ||
        typeof field.defaultValue === 'function' || field.defaultFrom || ['generated','computed','identifier'].includes(field.type))
      fail('INVALID_FIELD', 'Declare access.write.operations on a stored root field with a static default or no default. Protect the whole composite at ' + modelId + '.' + path)
  }
  if (field.sensitive && parentPath) fail('INVALID_FIELD', 'Sensitive fields must be declared at the document root.')
  if (field.type === 'identifier' && parentPath) fail('INVALID_FIELD', `Identifier "${modelId}.${path}" must be a root document field.`)
  const localized = field.type === 'identifier' ? false : field.localized ?? inheritedLocalization
  if (mode === 'none' && localized) fail('INVALID_LOCALIZATION', `Field "${modelId}.${path}" cannot be localized when model localization is "none".`)
  const definition = fieldTypes.get(field.type)
  if (!definition) fail('UNKNOWN_FIELD_TYPE', `Unknown field type "${field.type}" at "${modelId}.${path}".`)
  const dataType: LogicalDataType = field.type === 'computed' || field.type === 'generated'
    ? field.resultType === 'money' ? 'json' : field.resultType ?? 'json'
    : definition.dataType
  let children: CompiledField[] | undefined
  let compiledBlocks: CompiledBlock[] | undefined
  let compiledColumns: CompiledField[] | undefined
  if (isGroupField(field) || isArrayField(field)) {
    children = field.fields.map(child => compileField(child, modelId, field.type === 'array' ? `${path}[]` : path, localized, mode, fieldTypes, blockTypes, activeFields, activeBlocks))
  }
  if (isBlocksField(field)) {
    compiledBlocks = field.blocks.map(blockRef => {
      const block = typeof blockRef === 'string' ? blockTypes.get(blockRef) : blockRef
      if (!block) fail('INVALID_FIELD', `Blocks field "${modelId}.${path}" references unknown block "${blockRef}".`)
      if (activeBlocks.has(block.id)) fail('INVALID_FIELD', `Circular block definition in model "${modelId}" at "${path}.${block.id}".`)
      activeBlocks.add(block.id)
      const blockFields = block.fields.map(child => compileField(child, modelId, `${path}{${block.id}}`, localized, mode, fieldTypes, blockTypes, activeFields, activeBlocks))
      activeBlocks.delete(block.id)
      return {
        id: block.id,
        ...(block.label !== undefined ? { label: normalizeDashboardText(block.label, `${modelId}.${path}.${block.id}.label`) } : {}),
        ...(block.description !== undefined ? { description: normalizeDashboardText(block.description, `${modelId}.${path}.${block.id}.description`) } : {}),
        ...(block.icon !== undefined ? { icon: block.icon } : {}),
        ...(block.summary !== undefined ? { summary: compileBlockSummary(block, modelId, path) } : {}),
        fields: blockFields,
      }
    })
  }
  if (field.type === 'table' && 'columns' in field && field.columns) {
    compiledColumns = field.columns.map(column => {
      const source = compileField(column, modelId, path, localized, mode, fieldTypes, blockTypes, activeFields, activeBlocks)
      const compiled = { ...source, localized }
      if (source.validate) Object.defineProperty(compiled, 'validate', { value: source.validate, enumerable: false })
      return compiled
    })
  }
  activeFields.delete(field)
  const rendererModule = fieldTypes.dashboardRendererOwner(field.type)
  const compiled: CompiledField = {
    name: field.name,
    path,
    type: field.type === 'userReference' && field.relationTo ? 'relationship' : field.type,
    dataType: field.type === 'userReference' ? (field.relationTo ? 'relationship' : 'string') : dataType,
    ...(definition.searchText ? { searchText: true } : {}),
    ...(fieldTypes.hasOpaqueReferences(field.type) ? { opaqueReferences: true } : {}),
    ...(rendererModule ? { rendererModule } : {}),
    localized,
    required: field.type === 'identifier' || field.required === true,
    nullable: field.allowsNull ?? field.required === undefined,
    ...(field.index ? { index: true as const } : {}),
    unique: field.type === 'identifier' || field.unique === true,
    ...(field.type === 'identifier' && 'from' in field && typeof field.from === 'string' ? { identifierFrom: field.from } : {}),
    ...(field.type === 'identifier' && 'previousName' in field && typeof field.previousName === 'string' ? { previousName: field.previousName } : {}),
    ...(field.access ? { writeOperations: Object.freeze([...field.access.write.operations]) } : {}),
    ...(field.compute || field.access || field.admin?.readOnly === true ? { readOnly: true } : {}),
    ...(isGroupField(field) && imageMapConfig in field ? { imageMap: (field as GroupField & { [imageMapConfig]: ImageMapConfig })[imageMapConfig] } : {}),
    ...(field.encrypted !== undefined && { encrypted: field.encrypted }),
    ...(field.sensitive && { sensitive: true as const }),
    trackChanges: !field.sensitive && field.trackChanges !== false,
    ...(field.content !== undefined ? { content: {
      ...field.content,
      ...(field.content.filter ? { filter: [...field.content.filter] } : {}),
      ...(field.content.media ? { media: [...field.content.media] } : {}),
    } } : {}),
    ...(field.label !== undefined ? { label: normalizeDashboardText(field.label, `${modelId}.${path}.label`) } : {}),
    ...(field.description !== undefined ? { description: normalizeDashboardText(field.description, `${modelId}.${path}.description`) } : {}),
    ...(field.placeholder !== undefined ? { placeholder: normalizeDashboardText(field.placeholder, `${modelId}.${path}.placeholder`) } : {}),
    ...(field.prefix !== undefined ? { prefix: normalizeDashboardText(field.prefix, `${modelId}.${path}.prefix`) } : {}),
    ...(field.suffix !== undefined ? { suffix: normalizeDashboardText(field.suffix, `${modelId}.${path}.suffix`) } : {}),
    ...(field.pattern !== undefined ? { pattern: field.pattern } : {}),
    ...(field.admin !== undefined ? { admin: {
      ...structuredClone(field.admin),
      ...(field.admin.conditionDescription === undefined ? {} : { conditionDescription: normalizeDashboardText(field.admin.conditionDescription, `${modelId}.${path}.admin.conditionDescription`) }),
      ...(field.admin.section === undefined ? {} : { section: {
        ...field.admin.section,
        label: normalizeDashboardText(field.admin.section.label, `${modelId}.${path}.admin.section.label`),
        ...(field.admin.section.description === undefined ? {} : { description: normalizeDashboardText(field.admin.section.description, `${modelId}.${path}.admin.section.description`) }),
      } }),
    } } : {}),
    ...(field.defaultValue !== undefined && typeof field.defaultValue !== 'function' ? { defaultValue: field.defaultValue } : {}),
    ...(field.immutable ? { immutable: true as const } : {}),
    ...('defaultFrom' in field && field.defaultFrom !== undefined ? { defaultFrom: field.defaultFrom } : {}),
    ...('min' in field && field.min !== undefined ? { min: field.min } : {}),
    ...('max' in field && field.max !== undefined ? { max: field.max } : {}),
    ...('step' in field && field.step !== undefined ? { step: field.step } : {}),
    ...('precision' in field && field.precision !== undefined ? { precision: field.precision } : field.type === 'bigInteger' ? { precision: 1000 } : field.type === 'decimal' || field.type === 'money' || field.type === 'decimalRange' ? { precision: 38 } : {}),
    ...(field.type === 'telephone' ? { telephone: telephoneOptions(field, path) } : {}),
    ...('minLength' in field && field.minLength !== undefined ? { minLength: field.minLength } : {}),
    ...('maxLength' in field && field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
    ...('minRows' in field && field.minRows !== undefined ? { minRows: field.minRows } : {}),
    ...('maxRows' in field && field.maxRows !== undefined ? { maxRows: field.maxRows } : {}),
    ...('source' in field && field.source !== undefined ? { source: field.source } : {}),
    ...('alpha' in field && field.alpha !== undefined ? { alpha: field.alpha } : {}),
    ...('palette' in field && field.palette !== undefined ? { palette: [...field.palette] } : {}),
    ...('language' in field && field.language !== undefined ? { language: field.language } : {}),
    ...('minSelections' in field && field.minSelections !== undefined ? { minSelections: field.minSelections } : {}),
    ...('maxSelections' in field && field.maxSelections !== undefined ? { maxSelections: field.maxSelections } : {}),
    ...('itemType' in field ? { itemType: field.itemType } : {}),
    ...('valueType' in field ? { valueType: field.valueType } : {}),
    ...('minItems' in field && field.minItems !== undefined ? { minItems: field.minItems } : {}),
    ...('maxItems' in field && field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
    ...(isArrayField(field) && field.uniqueBy !== undefined ? { uniqueBy: compileUniqueBy(field, children ?? [], path) } : {}),
    ...('uniqueItems' in field && field.uniqueItems !== undefined ? { uniqueItems: field.uniqueItems } : {}),
    ...(field.type === 'link' && linkOptions(field as import('./types.js').LinkField, path)),
    ...(field.type === 'measurement' ? { measurement: compileMeasurement(field, path) } : {}),
    ...(field.type === 'duration' && field.unit !== undefined ? { unit: field.unit } : {}),
    ...('scale' in field && field.scale !== undefined ? { scale: field.scale } : field.type === 'money' ? { scale: 2 } : field.type === 'bigInteger' ? { scale: 0 } : field.type === 'decimal' || field.type === 'decimalRange' ? { scale: 18 } : {}),
    ...('roundingMode' in field ? { roundingMode: field.roundingMode ?? 'reject' } : {}),
    ...('minValue' in field && field.minValue !== undefined ? { minValue: field.minValue } : {}),
    ...('maxValue' in field && field.maxValue !== undefined ? { maxValue: field.maxValue } : {}),
    ...('currencies' in field && field.currencies !== undefined ? { currencies: [...field.currencies] } : {}),
    ...(isSelectField(field) ? compileOptions(field, modelId, path) : {}),
    ...(isRelationshipField(field) && field.relationTo ? {
      relationTo: field.relationTo,
      ...(field.weak ? { weak: true } : {}),
      hasMany: field.hasMany === true,
      ...(field.inverse ? { inverse: field.inverse } : {}),
      ...(field.assignment ? { assignment: field.assignment } : {}),
      ...(field.filter ? { filter: { ...field.filter } } : {}),
    } : field.type === 'assetUsage' && 'relationTo' in field ? { relationTo: field.relationTo, ...('usage' in field && field.usage !== undefined && { usage: mediaPolicy(field.usage) }) } : {}),
    ...(field.type === 'userReference' && !field.relationTo ? { nativeUserDirectory: true as const } : {}),
    ...(field.type === 'polymorphicRelationship' && 'targets' in field ? { targets: [...field.targets], hasMany: field.hasMany === true } : {}),
    ...(field.type === 'union' && 'variants' in field ? { variants: field.variants.map(variant => ({ ...variant, label: normalizeDashboardText(variant.label, `${modelId}.${path}.${variant.id}.label`) })) } : {}),
    ...(field.type === 'externalReference' && 'allowedHosts' in field && field.allowedHosts ? { allowedHosts: [...field.allowedHosts] } : {}),
    ...(field.type === 'computed' || field.type === 'generated' ? { resultType: field.resultType, expression: structuredClone(field.expression) } : {}),
    ...(field.type === 'richText' && richTextConstraints(field as import('./types.js').RichTextField, path)),
    ...('editor' in field && field.editor?.features ? { richTextFeatures: [...field.editor.features] } : {}),
    ...('editor' in field && field.editor?.exclude ? { excludedRichTextFeatures: [...field.editor.exclude] } : {}),
    ...(children ? { fields: children } : {}),
    ...(compiledBlocks ? { blocks: compiledBlocks } : {}),
    ...(compiledColumns ? { columns: compiledColumns } : {}),
    ...('maxColumns' in field && field.maxColumns !== undefined ? { maxColumns: field.maxColumns } : {}),
    ...('maxRows' in field && field.maxRows !== undefined ? { maxRows: field.maxRows } : {}),
    ...('allowedColumnTypes' in field && field.allowedColumnTypes ? { allowedColumnTypes: [...field.allowedColumnTypes] } : {}),
  }
  if (isTextField(field) &&
      (field.trim || field.unicode || field.case === 'upper' || field.case === 'lower' || field.normalize)) {
    const { trim, unicode, case: casing, normalize } = field
    Object.defineProperty(compiled, 'normalize', { value: (input: string) => {
      let value = unicode ? input.normalize(unicode) : input
      if (trim) value = value.trim()
      if (casing === 'upper') value = value.toUpperCase()
      if (casing === 'lower') value = value.toLowerCase()
      return normalize ? normalize(value) : value
    } })
  }
  if ('resolveOptions' in field && field.resolveOptions) {
    Object.defineProperty(compiled, 'resolveOptions', { value: field.resolveOptions })
    Object.assign(compiled, { dependsOn: [...(field.dependsOn ?? [])] })
  }
  if (typeof field.defaultValue === 'function') Object.defineProperty(compiled, 'initialize', { value: field.defaultValue })
  if (typeof field.required === 'function' || typeof field.required === 'object')
    Object.defineProperty(compiled, 'requiredWhen', { value: typeof field.required === 'function' ? field.required : structuredClone(field.required) })
  if (field.compute) Object.defineProperty(compiled, 'compute', { value: field.compute })
  if (field.type === 'slug' && 'slugResolver' in field && field.slugResolver) Object.defineProperty(compiled, 'slugResolver', { value: field.slugResolver })
  if (field.validate) Object.defineProperty(compiled, 'validate', { value: field.validate })
  return compiled
}

function compileOptions(field: Field, modelId: string, path: string): Pick<CompiledField, 'options' | 'optionsFrom'> {
  const choice = field as import('./types.js').SelectField | import('./types.js').RadioGroupField | import('./types.js').SegmentedControlField | import('./types.js').ButtonGroupField | import('./types.js').CardSelectField | import('./types.js').MultiSelectField
  const source = choice.optionsFrom
  const all = [...(choice.options ?? []), ...Object.values(source?.choices ?? {}).flat()]
  const unique = new Map<string, { readonly label: LocalizedDashboardText; readonly value: string }>()
  for (const option of all) if (!unique.has(option.value)) unique.set(option.value, { ...option, label: normalizeDashboardText(option.label, `${modelId}.${path}.options.${option.value}`) })
  const options = [...unique.values()]
  const optionsFrom = source ? {
    field: source.field,
    choices: Object.fromEntries(Object.entries(source.choices).map(([key, values]) => [key, values.map(option => ({ ...option, label: normalizeDashboardText(option.label, `${modelId}.${path}.optionsFrom.${key}.${option.value}`) }))])),
  } : undefined
  return { ...(options.length ? { options } : {}), ...(optionsFrom ? { optionsFrom } : {}) }
}

function compileModelAdmin(model: Model, fields: readonly CompiledField[]): import('./types.js').ModelAdminConfig {
  const raw = model.admin as unknown
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_MODEL', `Model "${model.id}" admin configuration must be an object.`)
  const admin = raw as import('./types.js').ModelAdminConfig
  for (const key of Object.keys(admin)) if (key !== 'views' && key !== 'search' && key !== 'tabs' && key !== 'columns' && key !== 'layout') {
    fail('INVALID_MODEL', `Model "${model.id}" admin configuration does not support "${key}".`)
  }
  const known = new Map(fields.map(field => [field.name, field]))
  const views: Partial<Record<'list' | 'detail' | 'create', { metadata: { title: LocalizedDashboardText } }>> = {}
  if (admin.views !== undefined) {
    if (!admin.views || typeof admin.views !== 'object' || Array.isArray(admin.views)) fail('INVALID_MODEL', 'Expected dashboard.views to be an object.')
    for (const [view, configuration] of Object.entries(admin.views)) {
      const path = model.id + '.dashboard.views.' + view + '.metadata.title'
      if (view !== 'list' && view !== 'create' && view !== 'detail') fail('INVALID_MODEL', 'Unsupported view: ' + view)
      const rawTitle = configuration?.metadata?.title
      if (!rawTitle || typeof rawTitle !== 'string' && typeof rawTitle !== 'object') fail('INVALID_MODEL', path + ' requires text.')
      const title = normalizeDashboardText(rawTitle, path)
      for (const text of typeof title === 'string' ? [title] : Object.values(title)) {
        if (!text.trim() || text.length > 512) fail('INVALID_MODEL', path + ' requires 1 to 512 characters.')
        for (const token of text.matchAll(/\{data\.([^{}]*)\}/g)) {
          const field = known.get(token[1] ?? '')
          if (view !== 'detail' || !field || field.sensitive || field.encrypted ||
            !['string', 'number', 'decimal', 'bigInteger'].includes(field.dataType)) {
            fail('INVALID_MODEL', path + ' requires a non-sensitive scalar detail field.')
          }
        }
      }
      views[view] = { metadata: { title } }
    }
  }
  const assigned = new Set<string>()
  if (admin.layout !== undefined) {
    if (!Array.isArray(admin.layout) || admin.layout.length > 200) fail('INVALID_MODEL', `Model "${model.id}" admin.layout must contain at most 200 elements.`)
    const elementIds = new Set<string>()
    for (const [index, element] of admin.layout.entries()) {
      const path = `${model.id}.admin.layout[${index}]`
      if (!element || typeof element !== 'object' || Array.isArray(element) || !['row', 'heading', 'divider', 'notice', 'extension', 'preview', 'statistic', 'badge', 'progress'].includes(element.type)) fail('INVALID_MODEL', `${path}.type is unsupported.`)
      if (admin.tabs?.length && (element.type !== 'row' || !element.aside)) fail('INVALID_MODEL', `${path} must be an aside row when tabs are configured.`)
      if (element.type === 'row') {
        if (element.legend !== undefined) normalizeDashboardText(element.legend, path + '.legend')
        if (element.collapsible !== undefined && (typeof element.collapsible !== 'boolean' || element.legend === undefined))
          fail('INVALID_MODEL', path + ' requires a legend for collapsible rows.')
        if (Object.keys(element).some(key => !['type', 'fields', 'columns', 'aside', 'legend', 'collapsible'].includes(key)) || element.aside !== undefined && element.aside !== true || !Array.isArray(element.fields) || element.fields.length < 1 || element.fields.length > 4 || element.columns !== undefined && element.columns !== element.fields.length) fail('INVALID_MODEL', `${path} must arrange one to four root fields into matching columns.`)
        for (const name of element.fields) {
          const field = known.get(name)
          if (!field || (element.fields.length > 1 && ['group', 'array', 'blocks'].includes(field.type)) || assigned.has(name)) fail('INVALID_MODEL', `${path} references an unknown, structural, or repeated root field "${name}".`)
          assigned.add(name)
        }
      } else {
        if (typeof element.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(element.id) || elementIds.has(element.id)) fail('INVALID_MODEL', `${path}.id must be unique and path-safe.`)
        elementIds.add(element.id)
        if ('field' in element && ['preview', 'statistic', 'badge', 'progress'].includes(element.type)) {
          const source = known.get(element.field)
          if (Object.keys(element).some(key => !['type', 'id', 'label', 'field'].includes(key)) ||
              !source || source.sensitive || source.admin?.condition || !['number', 'string', 'boolean', 'decimal', 'bigInteger'].includes(source.dataType) ||
              element.type === 'progress' && source.type !== 'percentage' ||
              element.type === 'statistic' && !['number', 'decimal', 'bigInteger'].includes(source.dataType))
            fail('INVALID_MODEL', path + ' requires a compatible visible scalar field.')
          normalizeDashboardText(element.label, path + '.label')
          continue
        }
        if (['preview', 'statistic', 'badge', 'progress'].includes(element.type)) fail('INVALID_MODEL', path + ' requires a field.')
        const allowed = element.type === 'heading' ? ['type', 'id', 'label', 'description'] : element.type === 'divider' ? ['type', 'id'] : element.type === 'notice' ? ['type', 'id', 'title', 'body', 'tone'] : ['type', 'id', 'extension', 'props']
        if (Object.keys(element).some(key => !allowed.includes(key))) fail('INVALID_MODEL', `${path} contains an unsupported property.`)
        if (element.type === 'heading') { normalizeDashboardText(element.label, `${path}.label`); if (element.description !== undefined) normalizeDashboardText(element.description, `${path}.description`) }
        if (element.type === 'notice') { normalizeDashboardText(element.title, `${path}.title`); normalizeDashboardText(element.body, `${path}.body`); if (element.tone !== undefined && !['info', 'warning', 'success'].includes(element.tone)) fail('INVALID_MODEL', `${path}.tone is invalid.`) }
        if (element.type === 'extension' && element.props !== undefined && !isJsonValue(element.props)) fail('INVALID_MODEL', `${path}.props must be a JSON value.`)
        if (element.type === 'extension' && (typeof element.extension !== 'string' || !/^[a-z][a-z0-9-]{0,62}\.[a-z][a-z0-9-]{0,62}$/.test(element.extension))) fail('INVALID_MODEL', `${path}.extension must be a module-scoped extension ID.`)
      }
    }
  }
  if (admin.tabs !== undefined) {
    if (!Array.isArray(admin.tabs) || admin.tabs.length < 2) {
      fail('INVALID_MODEL', `Model "${model.id}" admin.tabs must contain at least two tabs.`)
    }
    const ids = new Set<string>()
    for (const [index, tab] of admin.tabs.entries()) {
      const path = `${model.id}.admin.tabs[${index}]`
      if (!tab || typeof tab !== 'object' || Array.isArray(tab) || typeof tab.id !== 'string' ||
        !/^[a-z][a-z0-9-]{0,62}$/.test(tab.id) || ids.has(tab.id)) fail('INVALID_MODEL', `${path}.id must be a unique lowercase path-safe identifier.`)
      for (const key of Object.keys(tab)) if (!['id', 'label', 'description', 'fields'].includes(key)) {
        fail('INVALID_MODEL', `${path}.${key} is not a supported tab option.`)
      }
      ids.add(tab.id)
      const tabFields: unknown = tab.fields
      if (!Array.isArray(tabFields) || !tabFields.length || tabFields.some((name: unknown) => typeof name !== 'string')) fail('INVALID_MODEL', `${path}.fields must include at least one root field name.`)
      for (const name of tabFields as string[]) {
        if (!known.has(name)) fail('INVALID_MODEL', `${path}.fields references unknown root field "${name}".`)
        if (assigned.has(name)) fail('INVALID_MODEL', `${path}.fields assigns root field "${name}" more than once.`)
        assigned.add(name)
      }
    }
  }
  if (admin.columns !== undefined) {
    if (model.singleton) fail('INVALID_MODEL', `Model "${model.id}" is a singleton and cannot define collection columns.`)
    if (!Array.isArray(admin.columns) || admin.columns.length > 32) fail('INVALID_MODEL', `Model "${model.id}" admin.columns must contain at most 32 entries.`)
    const columns = new Set<string>()
    for (const [index, column] of admin.columns.entries()) {
      const path = `${model.id}.admin.columns[${index}]`
      if (!column || typeof column !== 'object' || Array.isArray(column) || typeof column.field !== 'string') {
        fail('INVALID_MODEL', `${path}.field must be a root field name.`)
      }
      for (const key of Object.keys(column)) if (!['field', 'label', 'visible', 'width', 'thumbnail'].includes(key)) {
        fail('INVALID_MODEL', `${path}.${key} is not a supported collection column option.`)
      }
      const field = known.get(column.field)
      if (!field) fail('INVALID_MODEL', `${path}.field references unknown root field "${column.field}".`)
      if (field.sensitive) fail('INVALID_MODEL', 'Sensitive fields cannot be collection columns.')
      if (columns.has(column.field)) fail('INVALID_MODEL', `${path}.field duplicates collection column "${column.field}".`)
      columns.add(column.field)
      if (!['text', 'textarea', 'identifier', 'email', 'telephone', 'url', 'slug', 'color', 'icon', 'number', 'integer', 'percentage', 'slider', 'rating', 'duration', 'bigInteger', 'decimal', 'checkbox', 'select', 'radioGroup', 'segmentedControl', 'buttonGroup', 'cardSelect', 'alignment', 'date', 'datetime', 'assetUsage'].includes(field.type) || field.admin?.condition) {
        fail('INVALID_MODEL', `${path}.field must reference an unconditional scalar or asset usage field.`)
      }
      if (column.thumbnail !== undefined) {
        const source = typeof column.thumbnail === 'string' ? known.get(column.thumbnail) : undefined
        if (field.type === 'assetUsage' || source?.type !== 'assetUsage' || source.admin?.condition) {
          fail('INVALID_MODEL', `${path}.thumbnail must reference an unconditional root assetUsage field for a scalar column.`)
        }
      }
      if (column.visible !== undefined && typeof column.visible !== 'boolean') fail('INVALID_MODEL', `${path}.visible must be boolean.`)
      if (column.width !== undefined && !['compact', 'standard', 'wide'].includes(column.width)) fail('INVALID_MODEL', `${path}.width must be compact, standard or wide.`)
    }
  }
  return {
    ...(admin.views && { views }),
    ...(admin.search !== undefined ? { search: structuredClone(admin.search) } : {}),
    ...(admin.tabs ? { tabs: admin.tabs.map((tab, index) => ({
      id: tab.id,
      label: normalizeDashboardText(tab.label, `${model.id}.admin.tabs[${index}].label`),
      ...(tab.description === undefined ? {} : { description: normalizeDashboardText(tab.description, `${model.id}.admin.tabs[${index}].description`) }),
      fields: [...tab.fields],
    })) } : {}),
    ...(admin.layout ? { layout: admin.layout.map((element, index) =>
      element.type === 'row' && element.legend !== undefined ? { ...element, legend: normalizeDashboardText(element.legend, model.id + '.layout.legend') }
      : 'field' in element && 'label' in element ? { ...element, label: normalizeDashboardText(element.label, model.id + '.layout.label') }
      : element.type === 'heading' ? ({ ...element, label: normalizeDashboardText(element.label, `${model.id}.admin.layout[${index}].label`), ...(element.description === undefined ? {} : { description: normalizeDashboardText(element.description, `${model.id}.admin.layout[${index}].description`) }) }) : element.type === 'notice' ? ({ ...element, title: normalizeDashboardText(element.title, `${model.id}.admin.layout[${index}].title`), body: normalizeDashboardText(element.body, `${model.id}.admin.layout[${index}].body`) }) : ({ ...element })) } : {}),
    ...(admin.columns ? { columns: admin.columns.map((column, index) => ({
      field: column.field,
      ...(column.label === undefined ? {} : { label: normalizeDashboardText(column.label, `${model.id}.admin.columns[${index}].label`) }),
      ...(column.visible === undefined ? {} : { visible: column.visible }),
      ...(column.width === undefined ? {} : { width: column.width }),
      ...(column.thumbnail === undefined ? {} : { thumbnail: column.thumbnail }),
    })) } : {}),
  }
}

function compileBlockSummary(block: Block, modelId: string, path: string): readonly string[] {
  if (!Array.isArray(block.summary) || block.summary.length > 4) {
    fail('INVALID_FIELD', `Block summary "${modelId}.${path}.${block.id}.summary" must contain at most four field names.`)
  }
  const names = new Set<string>()
  for (const name of block.summary) {
    if (typeof name !== 'string') fail('INVALID_FIELD', `Block summary "${modelId}.${path}.${block.id}.summary" entries must be field names.`)
    const field = block.fields.find(candidate => candidate.name === name)
    if (!field) fail('INVALID_FIELD', `Block summary "${modelId}.${path}.${block.id}.summary" references unknown field "${name}".`)
    if (names.has(name)) fail('INVALID_FIELD', `Block summary "${modelId}.${path}.${block.id}.summary" repeats field "${name}".`)
    names.add(name)
    if (field.admin?.condition || !['text', 'textarea', 'email', 'telephone', 'url', 'slug', 'color', 'icon', 'number', 'integer', 'percentage', 'slider', 'rating', 'duration', 'bigInteger', 'decimal', 'checkbox', 'select', 'radioGroup', 'segmentedControl', 'buttonGroup', 'cardSelect', 'alignment'].includes(field.type)) {
      fail('INVALID_FIELD', `Block summary "${modelId}.${path}.${block.id}.summary" field "${name}" must be an unconditional scalar.`)
    }
  }
  return [...block.summary]
}

function isGroupField(field: Field): field is GroupField { return field.type === 'group' && 'fields' in field }
function isArrayField(field: Field): field is ArrayField { return field.type === 'array' && 'fields' in field }
function isBlocksField(field: Field): field is BlocksField { return field.type === 'blocks' && 'blocks' in field }
function isSelectField(field: Field): field is SelectField | import('./types.js').RadioGroupField | import('./types.js').SegmentedControlField | import('./types.js').ButtonGroupField | import('./types.js').CardSelectField | import('./types.js').MultiSelectField { return 'options' in field || 'optionsFrom' in field }
function isRelationshipField(field: Field): field is RelationshipField | import('./types.js').UserReferenceField { return (field.type === 'relationship' || field.type === 'userReference') && 'relationTo' in field }

function flattenFields(fields: readonly CompiledField[]): CompiledField[] {
  return fields.flatMap(field => [field, ...(field.fields ? flattenFields(field.fields) : []), ...(field.blocks?.flatMap(block => flattenFields(block.fields)) ?? [])])
}

function validateFieldDefaults(fields: readonly CompiledField[], modelId: string): void {
  const byName = new Map(fields.map(field => [field.name, field]))
  for (const field of fields) if (field.type === 'slug' && !field.compute && !field.slugResolver) {
    const source = field.source && byName.get(field.source)
    if (!source || source.sensitive || source.encrypted || source.localized !== field.localized ||
        !['text', 'textarea'].includes(source.type)) fail('INVALID_FIELD', 'Slugs require a readable sibling text field in the same scope.')
  }
  for (const field of fields) if (field.defaultFrom) {
    const source = byName.get(field.defaultFrom)
    if (!source || source.sensitive || source.encrypted || source.localized !== field.localized || source.dataType !== field.dataType) fail('INVALID_FIELD', `defaultFrom at "${modelId}.${field.path}" must name a sibling with the same data type and localization scope.`)
    const visited = new Set([field.name])
    let current: CompiledField | undefined = source
    while (current?.defaultFrom) {
      if (visited.has(current.name)) fail('INVALID_FIELD', `Dynamic default cycle at "${modelId}.${field.path}".`)
      visited.add(current.name)
      current = byName.get(current.defaultFrom)
    }
  }
  for (const field of fields) if (field.optionsFrom) {
    const source = byName.get(field.optionsFrom.field)
    if (!source || source.sensitive || source.encrypted || source.localized !== field.localized || !['string', 'number', 'boolean'].includes(source.dataType)) fail('INVALID_FIELD', `optionsFrom at "${modelId}.${field.path}" must name a same-scope scalar sibling.`)
  }
  for (const field of fields) {
    if (field.fields) validateFieldDefaults(field.fields, modelId)
    for (const block of field.blocks ?? []) validateFieldDefaults(block.fields, modelId)
  }
}

function validateFieldConditions(fields: readonly CompiledField[], rootFields: readonly CompiledField[], modelId: string,
  edges = new Map<CompiledField, Set<CompiledField>>()): void {
  for (const field of fields) {
    const dependencies = new Set<CompiledField>()
    edges.set(field, dependencies)
    for (const key of field.dependsOn ?? (field.optionsFrom ? [field.optionsFrom.field] : [])) {
      const root = key.startsWith('$root.')
      const source = resolveConditionDefinition(root ? rootFields : fields, (root ? key.slice(6) : key).split('.'))
      if (!source || source.sensitive || source.encrypted || source.localized !== field.localized || !['string', 'number', 'boolean'].includes(source.dataType))
        fail('INVALID_FIELD', 'Invalid choice dependency at ' + modelId + '.' + field.path)
      dependencies.add(source)
    }
    for (const tree of [field.admin?.condition, field.admin?.readOnly, field.requiredWhen]) {
      if (!tree || typeof tree !== 'object') continue
      for (const condition of comparisons(tree)) {
        const rootRelative = condition.field.startsWith('$root.')
        const reference = rootRelative ? condition.field.slice(6) : condition.field
        const source = resolveConditionDefinition(rootRelative ? rootFields : fields, reference.split('.'))
        if (!source) {
          const parts = reference.split('.')
          const leaf = parts.pop()!
          const scope = rootRelative ? rootFields : fields
          const siblings = parts.length ? resolveConditionDefinition(scope, parts)?.fields ?? [] : scope
          unknownDeclaration('INVALID_FIELD', `Condition at "${modelId}.${field.path}.admin.condition.field" references an unknown field or traverses a non-group field: "${condition.field}".`, `${modelId}.${field.path}.dashboard.condition.field`, leaf, siblings.map(item => item.name))
        }
        if (source.sensitive || source.encrypted) fail('INVALID_FIELD', 'Sensitive fields cannot control declarative conditions.')
        if (condition.contains !== undefined && source.dataType !== 'string' ||
            [condition.greaterThan, condition.greaterThanOrEqual, condition.lessThan, condition.lessThanOrEqual].some(item => item !== undefined) && source.dataType !== 'number')
          fail('INVALID_FIELD', `Condition on "${modelId}.${field.path}" is incompatible with "${source.path}".`)
        // A presentation predicate reads a value and never writes it.
      }
    }
    if (field.fields) validateFieldConditions(field.fields, rootFields, modelId, edges)
    for (const block of field.blocks ?? []) validateFieldConditions(block.fields, rootFields, modelId, edges)
  }
  if (fields !== rootFields) return
  const visiting = new Set<CompiledField>()
  const done = new Set<CompiledField>()
  function visit(field: CompiledField) {
    if (done.has(field)) return
    if (visiting.has(field)) fail('INVALID_FIELD', `Circular condition at "${modelId}.${field.path}".`)
    visiting.add(field)
    for (const dependency of edges.get(field) ?? []) visit(dependency)
    visiting.delete(field)
    done.add(field)
  }
  for (const field of edges.keys()) visit(field)
}

function resolveConditionDefinition(fields: readonly CompiledField[], path: readonly string[]): CompiledField | undefined {
  let candidates = fields
  let target: CompiledField | undefined
  for (const [index, segment] of path.entries()) {
    target = candidates.find(field => field.name === segment)
    if (!target) return undefined
    if (index < path.length - 1) {
      if (target.type !== 'group') return undefined
      candidates = target.fields ?? []
    }
  }
  return target
}


/** Resolve only developer-configured flags. The Dashboard receives the selected SVGs. */
export function localeFlagUrl(flag: string): string | undefined {
  const svg = (flagSvgs as Readonly<Record<string, string | undefined>>)[flag]
  return typeof svg === 'string' ? `data:image/svg+xml,${encodeURIComponent(svg)}` : undefined
}


function richTextConstraints(field: import('./types.js').RichTextField, path: string) {
  const constraints: Record<string, number | readonly (string | number)[]> = {}
  for (const key of ['minLength', 'maxLength', 'minWords', 'maxWords'] as const) {
    const value = field[key]
    if (value === undefined) continue
    if (!Number.isSafeInteger(value) || value < 0) fail('INVALID_FIELD', 'Invalid ' + key + ' at ' + path)
    constraints[key] = value
  }
  if ((field.minWords ?? 0) > (field.maxWords ?? Infinity)) fail('INVALID_FIELD', 'Invalid word limits at ' + path)
  for (const key of ['allowedNodes', 'allowedMarks', 'headingLevels', 'linkProtocols'] as const) {
    const items = field[key]
    if (items === undefined) continue
    if (!Array.isArray(items) || items.length !== new Set<unknown>(items).size ||
        items.some(item => key === 'headingLevels' ? ![1, 2, 3, 4, 5, 6].includes(item)
          : key === 'linkProtocols' ? !['https', 'http', 'tel', 'mailto', 'cms', 'relative'].includes(item)
          : typeof item !== 'string' || !item.trim())) fail('INVALID_FIELD', 'Invalid ' + key + ' at ' + path)
    constraints[key] = [...items]
  }
  return Object.keys(constraints).length ? { richTextConstraints: constraints as import('./types.js').RichTextConstraints } : {}
}


function linkOptions({ types, models }: import('./types.js').LinkField, path: string) {
  if (types === undefined && models === undefined) return {}
  if (!Array.isArray(types) || !types.length || new Set(types).size !== types.length ||
      types.some(key => !['external', 'internal', 'media', 'anchor', 'email', 'telephone'].includes(key)) ||
      models !== undefined && (!types.includes('internal') || !Array.isArray(models) || !models.length || new Set(models).size !== models.length))
    fail('INVALID_FIELD', 'Invalid link types or internal target list at ' + path)
  return { linkTypes: [...types], ...(models !== undefined && { linkModels: [...models] }) }
}

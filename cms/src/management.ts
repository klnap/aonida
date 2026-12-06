import { effectiveModelLocales, modelLocalePolicy } from './localization.js'
import type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from './schema.js'
import type { ContentLocale, ModelLocalePolicy, ProjectLocalizationState } from './database/types.js'
import type { ContentLocaleInput } from './localization.js'
import type { LifecycleMetadata, LocalDocument, LocalizationWorkspace, PublishAllResult, Where } from './operations/types.js'
import type { RevisionDocument, RevisionFindResult } from './operations/types.js'
import type { Dependency } from './operations/integrity.js'
import type { ImpactResult, IntegrityIssue, TrashEntry } from './operations/integrity-types.js'
import type { CollectionChangeRecord } from './admin/collection-types.js'
import type { MediaCatalogPage, MediaCatalogQuery, MediaUsagePage } from './media/catalog.js'
import type { MediaMetadata } from './media/api.js'
import { OperationError } from './errors.js'
import type { TranslationStatus, TranslationSuggestion } from './translation.js'
import type { CmsConfiguration, ConfigurationApplyResult, ConfigurationPlan } from './configuration.js'
import type { ContentFieldAccess, ContentFilterOperator, ContentMediaField, JsonValue, LocalizationMode, LogicalDataType } from './types.js'

export type ManagementText = string | Readonly<Record<string, string>>

/** Supported local Management API operations, not a claim about caller authorization. */
export const managementCapabilities = [
  'project.read', 'project.diagnostics', 'models.list', 'models.inspect',
  'locales.list', 'locales.get', 'locales.create', 'locales.update', 'locales.setDefault', 'locales.delete',
  'modelLocales.read', 'modelLocales.update', 'modelLocales.reset',
  'documents.list', 'documents.get', 'documents.create', 'documents.update', 'documents.publish', 'documents.unpublish',
  'documents.singleton.get', 'documents.singleton.save', 'documents.localization', 'documents.quality',
  'documents.publishAll', 'documents.discard', 'documents.createLocale', 'documents.deleteLocale',
  'documents.collectionChanges.preview', 'documents.collectionChanges.execute',
  'documents.lifecycle', 'documents.dependencies', 'documents.impact', 'documents.revisions.list',
  'documents.revisions.get', 'documents.revisions.restore', 'documents.trash.list', 'documents.trash', 'documents.trash.restore',
  'configuration.export', 'configuration.plan', 'configuration.apply',
  'translation.status', 'translation.field', 'translation.document', 'translation.missing',
  'media.list', 'media.metadata', 'media.file', 'media.usage', 'media.upload', 'media.update', 'media.delete',
] as const
export type ManagementCapability = typeof managementCapabilities[number]

/** Safe project state for trusted management clients. Contains no infrastructure configuration. */
export interface ManagementProjectSummary {
  readonly initialized: boolean
  readonly projectName?: string
  readonly defaultLocale?: string
  readonly initializedAt?: string
  readonly locales: readonly ContentLocale[]
}

export interface ManagementProjectResponse {
  readonly contractVersion: 1
  readonly project: ManagementProjectSummary
  readonly capabilities: readonly ManagementCapability[]
}

/**
 * Bounded runtime facts. `available` and `unavailable` come from an actual read in this request;
 * `configured` and `unconfigured` only describe wiring and are not evidence of health.
 */
export type ManagementComponentStatus = 'available' | 'unavailable' | 'configured' | 'unconfigured' | 'not_implemented'

export interface ManagementDiagnosticsResponse {
  readonly contractVersion: 1
  /** Absent when the project registry could not be read. */
  readonly projectInitialized?: boolean
  readonly components: {
    readonly process: 'available'
    /** Verified by reading the project registry. */
    readonly database: Extract<ManagementComponentStatus, 'available' | 'unavailable' | 'unconfigured'>
    readonly media: Extract<ManagementComponentStatus, 'configured' | 'unconfigured'>
    readonly outbox: Extract<ManagementComponentStatus, 'configured' | 'unconfigured'>
    readonly migrationStatus: 'not_implemented'
    readonly outboxBacklog: 'not_implemented'
    readonly dispatcher: 'not_implemented'
  }
}

export interface ManagementLocalesResponse {
  readonly contractVersion: 1
  readonly defaultLocale?: string
  readonly locales: readonly ContentLocale[]
}

export interface ManagementLocaleResponse {
  readonly contractVersion: 1
  readonly locale: ContentLocale
}

export interface ManagementLocaleDeleteResponse {
  readonly contractVersion: 1
  readonly deleted: string
}

export type ManagementLocaleCreateInput = ContentLocaleInput
export type ManagementLocaleUpdateInput = Omit<ContentLocaleInput, 'code'>

export interface ManagementDefaultLocaleInput {
  readonly code: string
}

export interface ManagementModelCapabilities {
  /** Capability metadata describes the compiled model; it does not grant caller access. */
  readonly find: true
  readonly get: true
  readonly create: boolean
  readonly update: true
  readonly localizedVariants: boolean
  readonly publication: boolean
  readonly revisions: boolean
  readonly uploads: boolean
  readonly search: boolean
}

export interface ManagementModelSummary {
  readonly id: string
  readonly label?: ManagementText
  readonly description?: ManagementText
  readonly kind: 'collection' | 'singleton'
  readonly localization: LocalizationMode
  readonly localePolicy?: ModelLocalePolicy
  readonly effectiveLocales: readonly string[]
  readonly publishing: boolean
  readonly contentPublic: boolean
  readonly capabilities: ManagementModelCapabilities
}

export interface ManagementModelListResponse {
  readonly contractVersion: 1
  readonly models: readonly ManagementModelSummary[]
  readonly total: number
}

export interface ManagementFieldSchema {
  readonly name: string
  readonly path: string
  readonly type: string
  readonly dataType: LogicalDataType
  readonly label?: ManagementText
  readonly description?: ManagementText
  readonly localized: boolean
  readonly required: boolean
  readonly unique: boolean
  readonly min?: number
  readonly max?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly minRows?: number
  readonly maxRows?: number
  readonly options?: readonly { readonly value: string; readonly label: ManagementText }[]
  readonly relationTo?: string
  readonly cardinality?: 'one' | 'many'
  readonly richTextFeatures?: readonly string[]
  readonly excludedRichTextFeatures?: readonly string[]
  readonly content?: {
    readonly public: boolean
    readonly filter?: readonly ContentFilterOperator[]
    readonly sort?: boolean
    readonly search?: boolean
    readonly media?: readonly ContentMediaField[]
  }
  readonly fields?: readonly ManagementFieldSchema[]
  readonly blocks?: readonly {
    readonly id: string
    readonly label?: ManagementText
    readonly description?: ManagementText
    readonly fields: readonly ManagementFieldSchema[]
  }[]
}

/** Compiled schema description. Runtime validators remain authoritative for writes. */
export interface ManagementModelSchema extends ManagementModelSummary {
  readonly schemaVersion: 1
  readonly authoritativeValidation: 'server'
  readonly fields: readonly ManagementFieldSchema[]
}

export interface ManagementModelResponse {
  readonly contractVersion: 1
  readonly model: ManagementModelSchema
}

export interface ManagementModelLocalePolicyResponse {
  readonly contractVersion: 1
  readonly policy: ModelLocalePolicy
  readonly effectiveLocales: readonly string[]
}

export interface ManagementModelLocalePolicyUpdateInput {
  readonly policy: ModelLocalePolicy
  readonly expectedPolicy: ModelLocalePolicy
}

export interface ManagementDocumentCreateInput {
  readonly locale?: string
  readonly data: Readonly<Record<string, JsonValue>>
}

export interface ManagementDocumentUpdateInput {
  readonly locale?: string
  readonly scope?: 'shared' | 'localized'
  readonly data: Readonly<Record<string, JsonValue>>
  /** Required when the model uses versioned publication; absent for unversioned content. */
  readonly expectedVersion?: number
}

export interface ManagementDocumentLifecycleInput {
  readonly locale?: string
  readonly expectedVersion: number
  readonly includeShared?: boolean
  readonly impactToken?: string
}

export interface ManagementDocumentCreateLocaleInput {
  readonly locale: string
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedVersion?: number
}

export interface ManagementDocumentListResponse {
  readonly contractVersion: 1
  readonly items: readonly ManagementDocumentListItem[]
  readonly total: number
  readonly page: number
  readonly limit: number
}

export interface ManagementDocumentListQuery {
  readonly page?: number
  readonly limit?: number
  readonly locale?: string
  readonly stage?: 'draft' | 'published'
  /** Top-level schema field names; the transport caps this list at 50. */
  readonly fields?: readonly string[]
  readonly where?: Where
  readonly sort?: readonly string[]
}

export interface ManagementDocumentListItem {
  readonly id: string
  readonly localeId?: string
  readonly locale?: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly version?: number
  readonly status?: LocalDocument['status']
  readonly [field: string]: JsonValue | undefined
}

export interface ManagementDocumentResponse {
  readonly contractVersion: 1
  readonly document: LocalDocument
}

export interface ManagementDocumentLifecycleResponse {
  readonly contractVersion: 1
  readonly lifecycle: LifecycleMetadata
}

export interface ManagementDocumentDependenciesResponse {
  readonly contractVersion: 1
  readonly direction: 'incoming' | 'outgoing'
  readonly stage: 'draft' | 'published'
  readonly entries: readonly Dependency[]
  readonly complete: boolean
  readonly unsupported: boolean
  readonly hasMore: boolean
}

export interface ManagementDocumentImpactResponse {
  readonly contractVersion: 1
  readonly impact: ImpactResult
}

export interface ManagementDocumentRevisionsResponse {
  readonly contractVersion: 1
  readonly result: RevisionFindResult
}

export interface ManagementDocumentRevisionResponse {
  readonly contractVersion: 1
  readonly revision: RevisionDocument
}

export interface ManagementTrashResponse {
  readonly contractVersion: 1
  readonly entries: readonly TrashEntry[]
  readonly total: number
  readonly page: number
}

export interface ManagementTrashRestoreResponse {
  readonly contractVersion: 1
  readonly restored: boolean
  readonly model: string
  readonly id: string
}

export interface ManagementMediaListQuery extends MediaCatalogQuery {}

export interface ManagementMediaListResponse {
  readonly contractVersion: 1
  readonly result: MediaCatalogPage
}

export interface ManagementMediaMetadataResponse {
  readonly contractVersion: 1
  readonly metadata: Omit<MediaMetadata, 'key'>
}

export interface ManagementMediaUsageResponse {
  readonly contractVersion: 1
  readonly usage: MediaUsagePage
}

export interface ManagementMediaUploadResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly file: Omit<MediaMetadata, 'key'>
}

export interface ManagementMediaUpdateInput {
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedUpdatedAt: string
}

export interface ManagementMediaUpdateResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly updatedAt: string
}

type ManagementInputMap = {
  localeCreate: ContentLocaleInput
  localeUpdate: ManagementLocaleUpdateInput
  defaultLocale: ManagementDefaultLocaleInput
  modelLocalePolicyUpdate: ManagementModelLocalePolicyUpdateInput
  modelLocalePolicyReset: { readonly expectedPolicy: ModelLocalePolicy }
  documentCreate: ManagementDocumentCreateInput
  documentCreateLocale: ManagementDocumentCreateLocaleInput
  documentUpdate: ManagementDocumentUpdateInput & { readonly scope?: 'shared' | 'localized' }
  documentPublish: ManagementDocumentLifecycleInput
  documentUnpublish: { readonly locale?: string; readonly expectedVersion: number; readonly impactToken?: string }
  documentPublishAll: { readonly expectedVersion: number; readonly confirmShared?: boolean; readonly impactToken?: string }
  revisionRestore: Omit<ManagementDocumentLifecycleInput, 'impactToken'>
  documentTrash: { readonly expectedVersion?: number; readonly impactToken: string }
  trashRestore: { readonly trashedAt: string; readonly expectedVersion?: number; readonly impactToken: string }
  documentDeleteLocale: { readonly expectedVersion?: number }
  mediaUpdate: ManagementMediaUpdateInput
  mediaDelete: Record<string, never>
  collectionChange: ManagementCollectionChangeInput
  configurationPlan: ManagementConfigurationPlanInput
  translation: ManagementTranslationInput
  configurationApply: ManagementConfigurationApplyInput
}
export type ManagementInputName = keyof ManagementInputMap

const localeCodeSchema = { type: 'string', minLength: 2, maxLength: 128 } as const
const policySchema = {
  oneOf: [
    { type: 'object', properties: { mode: { const: 'all' } }, required: ['mode'], additionalProperties: false },
    { type: 'object', properties: { mode: { const: 'selected' }, locales: { type: 'array', minItems: 1, uniqueItems: true, items: localeCodeSchema } }, required: ['mode', 'locales'], additionalProperties: false },
  ],
} as const
const expectedVersionSchema = { type: 'integer', minimum: 1 } as const
const impactTokenSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' } as const
const localizedDataSchema = { type: 'object', additionalProperties: true } as const

/** Shared transport request schemas. The HTTP adapter validates against these same definitions. */
export const managementInputSchemas = {
  localeCreate: { type: 'object', properties: { code: localeCodeSchema, label: { type: 'string', minLength: 1, maxLength: 120 }, direction: { enum: ['ltr', 'rtl'] }, flag: { anyOf: [{ type: 'string', maxLength: 2 }, { type: 'null' }] } }, required: ['code'], additionalProperties: false },
  localeUpdate: { type: 'object', properties: { label: { type: 'string', minLength: 1, maxLength: 120 }, direction: { enum: ['ltr', 'rtl'] }, flag: { anyOf: [{ type: 'string', maxLength: 2 }, { type: 'null' }] } }, minProperties: 1, additionalProperties: false },
  defaultLocale: { type: 'object', properties: { code: localeCodeSchema }, required: ['code'], additionalProperties: false },
  modelLocalePolicyUpdate: { type: 'object', properties: { policy: policySchema, expectedPolicy: policySchema }, required: ['policy', 'expectedPolicy'], additionalProperties: false },
  modelLocalePolicyReset: { type: 'object', properties: { expectedPolicy: policySchema }, required: ['expectedPolicy'], additionalProperties: false },
  documentCreate: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema }, required: ['data'], additionalProperties: false },
  documentCreateLocale: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema, expectedVersion: expectedVersionSchema }, required: ['locale', 'data'], additionalProperties: false },
  documentUpdate: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema, expectedVersion: expectedVersionSchema, scope: { enum: ['shared', 'localized'] } }, required: ['data'], additionalProperties: false },
  documentPublish: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' }, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  documentUnpublish: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  documentPublishAll: { type: 'object', properties: { expectedVersion: expectedVersionSchema, confirmShared: { type: 'boolean' }, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  revisionRestore: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' } }, required: ['expectedVersion'], additionalProperties: false },
  documentTrash: { type: 'object', properties: { expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['impactToken'], additionalProperties: false },
  trashRestore: { type: 'object', properties: { trashedAt: { type: 'string', format: 'date-time' }, expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['trashedAt', 'impactToken'], additionalProperties: false },
  documentDeleteLocale: { type: 'object', properties: { expectedVersion: expectedVersionSchema }, additionalProperties: false },
  mediaUpdate: { type: 'object', properties: { data: localizedDataSchema, expectedUpdatedAt: { type: 'string', format: 'date-time' } }, required: ['data', 'expectedUpdatedAt'], additionalProperties: false },
  mediaDelete: { type: 'object', properties: {}, additionalProperties: false },
  translation: { type: 'object', properties: { sourceLocale: localeCodeSchema, targetLocale: localeCodeSchema, field: { type: 'string', minLength: 1, maxLength: 128 }, overwrite: { type: 'boolean' } }, required: ['sourceLocale', 'targetLocale'], additionalProperties: false },
  configurationPlan: { type: 'object', properties: { configuration: { type: 'object', additionalProperties: true } }, required: ['configuration'], additionalProperties: false },
  configurationApply: { type: 'object', properties: { plan: { type: 'object', additionalProperties: true } }, required: ['plan'], additionalProperties: false },
  collectionChange: { type: 'object', properties: { ids: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string', maxLength: 64 } }, change: { type: 'object', additionalProperties: true }, token: { type: 'string', maxLength: 512 }, confirmShared: { type: 'boolean' } }, required: ['ids', 'change'], additionalProperties: false },
} as const satisfies Readonly<Record<ManagementInputName, Readonly<Record<string, unknown>>>>

/** Validate request wrappers shared by HTTP and developer clients; model field validation stays in Core. */
export function validateManagementInput<K extends ManagementInputName>(name: K, input: unknown): ManagementInputMap[K] {
  const issues: string[] = []
  validateContractValue(managementInputSchemas[name], input, '$', 0, { issues, visited: 0 })
  if (issues.length) throw new OperationError('INVALID_OPERATION', `Invalid ${name} input: ${issues.slice(0, 8).join('; ')}`)
  return input as ManagementInputMap[K]
}

function validateContractValue(schema: unknown, value: unknown, path: string, depth: number, state: { issues: string[]; visited: number }): void {
  state.visited++
  if (state.visited > 10_000 || depth > 32) { state.issues.push(`${path} exceeds the contract complexity limit`); return }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return
  const rule = schema as Record<string, unknown>
  if (Array.isArray(rule.oneOf)) {
    let matches = 0
    for (const candidate of rule.oneOf) {
      const branch = { issues: [] as string[], visited: state.visited }
      validateContractValue(candidate, value, path, depth + 1, branch)
      state.visited = Math.max(state.visited, branch.visited)
      if (!branch.issues.length) matches++
    }
    if (matches !== 1) state.issues.push(`${path} must match exactly one supported shape`)
    return
  }
  if (Array.isArray(rule.anyOf)) {
    const matches = rule.anyOf.some(candidate => {
      const branch = { issues: [] as string[], visited: state.visited }
      validateContractValue(candidate, value, path, depth + 1, branch)
      state.visited = Math.max(state.visited, branch.visited)
      return branch.issues.length === 0
    })
    if (!matches) state.issues.push(`${path} has an unsupported value`)
    return
  }
  const type = rule.type
  if (type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) { state.issues.push(`${path} must be an object`); return }
    const record = value as Record<string, unknown>
    const properties = rule.properties && typeof rule.properties === 'object' ? rule.properties as Record<string, unknown> : {}
    if (Array.isArray(rule.required)) for (const key of rule.required) if (typeof key === 'string' && !Object.hasOwn(record, key)) state.issues.push(`${path}.${key} is required`)
    if (typeof rule.minProperties === 'number' && Object.keys(record).length < rule.minProperties) state.issues.push(`${path} must contain at least ${rule.minProperties} property`)
    if (typeof rule.maxProperties === 'number' && Object.keys(record).length > rule.maxProperties) state.issues.push(`${path} may contain at most ${rule.maxProperties} properties`)
    for (const [key, child] of Object.entries(record)) {
      const childSchema = Object.hasOwn(properties, key) ? properties[key] : undefined
      if (childSchema === undefined && rule.additionalProperties === false) state.issues.push(`${path}.${key} is not allowed`)
      else if (childSchema !== undefined) validateContractValue(childSchema, child, `${path}.${key}`, depth + 1, state)
    }
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) { state.issues.push(`${path} must be an array`); return }
    if (typeof rule.minItems === 'number' && value.length < rule.minItems) state.issues.push(`${path} must contain at least ${rule.minItems} item`)
    if (typeof rule.maxItems === 'number' && value.length > rule.maxItems) state.issues.push(`${path} may contain at most ${rule.maxItems} items`)
    if (rule.uniqueItems === true && new Set(value).size !== value.length) state.issues.push(`${path} cannot contain duplicates`)
    if (rule.items !== undefined) value.forEach((item, index) => validateContractValue(rule.items, item, `${path}[${index}]`, depth + 1, state))
    return
  }
  if (type === 'null') {
    if (value !== null) state.issues.push(`${path} must be null`)
    return
  }
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) { state.issues.push(`${path} must be a finite number`); return }
  } else if (type === 'string') {
    if (typeof value !== 'string') { state.issues.push(`${path} must be text`); return }
    if (typeof rule.minLength === 'number' && value.length < rule.minLength) state.issues.push(`${path} is too short`)
    if (typeof rule.maxLength === 'number' && value.length > rule.maxLength) state.issues.push(`${path} is too long`)
    if (typeof rule.pattern === 'string' && !new RegExp(rule.pattern).test(value)) state.issues.push(`${path} has an invalid format`)
    if (rule.format === 'date-time' && !Number.isFinite(Date.parse(value))) state.issues.push(`${path} must be a valid date-time`)
  } else if (type === 'integer') {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) { state.issues.push(`${path} must be an integer`); return }
    if (typeof rule.minimum === 'number' && value < rule.minimum) state.issues.push(`${path} is below its minimum`)
  } else if (type === 'boolean' && typeof value !== 'boolean') state.issues.push(`${path} must be a boolean`)
  if (Array.isArray(rule.enum) && !rule.enum.includes(value)) state.issues.push(`${path} has an unsupported value`)
  if (Object.hasOwn(rule, 'const') && rule.const !== value) state.issues.push(`${path} has an unsupported value`)
}

export interface ManagementDocumentMutationResult {
  readonly model: string
  readonly id: string
  readonly locale?: string
  readonly version?: number
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly status?: LocalDocument['status']
  readonly changed?: boolean
}

export interface ManagementDocumentMutationResponse {
  readonly contractVersion: 1
  readonly result: ManagementDocumentMutationResult
}

export interface ManagementDocumentLocalizationResponse {
  readonly contractVersion: 1
  readonly workspace: LocalizationWorkspace
}

export interface ManagementDocumentQualityResponse {
  readonly contractVersion: 1
  readonly issues: readonly IntegrityIssue[]
}

export interface ManagementPublishAllResponse {
  readonly contractVersion: 1
  readonly result: PublishAllResult
}

export interface ManagementDocumentTrashResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly trashed: boolean
}

export interface ManagementLocaleVariantDeleteResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly locale: string | undefined
  readonly deleted: boolean
}

export interface ManagementMediaDeleteResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly deleted: boolean
}

export interface ManagementConfigurationResponse {
  readonly contractVersion: 1
  readonly configuration: CmsConfiguration
}

export interface ManagementConfigurationPlanInput {
  /** Portable configuration (format version 1). Core validates its structure and meaning. */
  readonly configuration: Readonly<Record<string, JsonValue>>
}

export interface ManagementConfigurationPlanResponse {
  readonly contractVersion: 1
  readonly plan: ConfigurationPlan
}

export interface ManagementConfigurationApplyInput {
  /** A plan produced by the plan operation for this project. It is untrusted and recomputed. */
  readonly plan: Readonly<Record<string, JsonValue>>
}

export interface ManagementConfigurationApplyResponse {
  readonly contractVersion: 1
  readonly result: ConfigurationApplyResult
}

export interface ManagementTranslationStatusResponse extends TranslationStatus {
  readonly contractVersion: 1
}

export interface ManagementTranslationInput {
  readonly sourceLocale: string
  readonly targetLocale: string
  /** Required for the field operation only. */
  readonly field?: string
  /** Replace meaningful existing target content. Never accepted by the missing-content operation. */
  readonly overwrite?: boolean
}

export interface ManagementTranslationResponse {
  readonly contractVersion: 1
  readonly suggestion: TranslationSuggestion
}

export interface ManagementCollectionChangeInput {
  /** Distinct logical document IDs. Core enforces the batch limit and validates the change. */
  readonly ids: readonly string[]
  readonly change: Readonly<Record<string, JsonValue>>
  readonly token?: string
  readonly confirmShared?: boolean
}

export interface ManagementCollectionChangeResponse {
  readonly contractVersion: 1
  readonly token?: string
  readonly records: readonly CollectionChangeRecord[]
}

export function managementProjectSummary(project: ProjectLocalizationState): ManagementProjectSummary {
  return {
    initialized: project.initialized,
    ...(project.projectName === undefined ? {} : { projectName: project.projectName }),
    ...(project.defaultLocale === undefined ? {} : { defaultLocale: project.defaultLocale }),
    ...(project.initializedAt === undefined ? {} : { initializedAt: project.initializedAt }),
    locales: project.locales.map(locale => ({ ...locale })),
  }
}

export function managementProjectResponse(project: ProjectLocalizationState): ManagementProjectResponse {
  return { contractVersion: 1, project: managementProjectSummary(project), capabilities: managementCapabilities }
}

export function managementLocalesResponse(project: ProjectLocalizationState): ManagementLocalesResponse {
  return {
    contractVersion: 1,
    ...(project.defaultLocale === undefined ? {} : { defaultLocale: project.defaultLocale }),
    locales: project.locales.map(locale => ({ ...locale })),
  }
}

export function managementModelSummaries(schema: CompiledSchema, project: ProjectLocalizationState): readonly ManagementModelSummary[] {
  return schema.models.map(model => managementModelSummary(model, project))
}

export function managementModelSchema(schema: CompiledSchema, project: ProjectLocalizationState, id: string): ManagementModelSchema | undefined {
  const model = schema.models.find(candidate => candidate.id === id)
  if (!model) return undefined
  return {
    ...managementModelSummary(model, project),
    schemaVersion: 1,
    authoritativeValidation: 'server',
    fields: model.fields.map(managementField),
  }
}

function managementModelSummary(model: CompiledModel, project: ProjectLocalizationState): ManagementModelSummary {
  const localized = model.localization !== 'none'
  return {
    id: model.id,
    ...(model.label === undefined ? {} : { label: model.label }),
    ...(model.description === undefined ? {} : { description: model.description }),
    kind: model.singleton ? 'singleton' : 'collection',
    localization: model.localization,
    ...(localized ? { localePolicy: modelLocalePolicy(model.id, project) } : {}),
    effectiveLocales: localized ? [...effectiveModelLocales(model, project)] : [],
    publishing: model.publishing,
    contentPublic: model.contentPublic,
    capabilities: {
      find: true,
      get: true,
      create: !model.singleton && !model.upload,
      update: true,
      localizedVariants: localized,
      publication: model.publishing,
      revisions: model.publishing,
      uploads: Boolean(model.upload),
      search: Boolean(model.search),
    },
  }
}

function managementField(field: CompiledField): ManagementFieldSchema {
  return {
    name: field.name,
    path: field.path,
    type: field.type,
    dataType: field.dataType,
    ...(field.label === undefined ? {} : { label: field.label }),
    ...(field.description === undefined ? {} : { description: field.description }),
    localized: field.localized,
    required: field.required,
    unique: field.unique,
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
    ...(field.minLength === undefined ? {} : { minLength: field.minLength }),
    ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
    ...(field.minRows === undefined ? {} : { minRows: field.minRows }),
    ...(field.maxRows === undefined ? {} : { maxRows: field.maxRows }),
    ...(field.options ? { options: field.options.map(option => ({ value: option.value, label: option.label })) } : {}),
    ...(field.relationTo ? { relationTo: field.relationTo, cardinality: field.hasMany ? 'many' : 'one' } : {}),
    ...(field.richTextFeatures ? { richTextFeatures: [...field.richTextFeatures] } : {}),
    ...(field.excludedRichTextFeatures ? { excludedRichTextFeatures: [...field.excludedRichTextFeatures] } : {}),
    ...(field.content ? { content: managementContentAccess(field.content) } : {}),
    ...(field.fields ? { fields: field.fields.map(managementField) } : {}),
    ...(field.blocks ? { blocks: field.blocks.map(managementBlock) } : {}),
  }
}

function managementBlock(block: CompiledBlock) {
  return {
    id: block.id,
    ...(block.label === undefined ? {} : { label: block.label }),
    ...(block.description === undefined ? {} : { description: block.description }),
    fields: block.fields.map(managementField),
  }
}

function managementContentAccess(content: ContentFieldAccess) {
  return {
    public: content.public,
    ...(content.filter ? { filter: [...content.filter] } : {}),
    ...(content.sort === undefined ? {} : { sort: content.sort }),
    ...(content.search === undefined ? {} : { search: content.search }),
    ...(content.media ? { media: [...content.media] } : {}),
  }
}


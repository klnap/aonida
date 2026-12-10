import { createExecutionScope } from './execution/scope.js'
import type { TrustedPrincipal } from './principal.js'
import type { OperationContext } from '../../modules/native/content/types.js'
import { createHierarchyAPI } from '../../modules/native/taxonomy/operations.js'
import { createOrderingAPI } from '../../modules/native/ordering/operations.js'
import { resolveDashboardI18n } from './i18n.js'
import { validateConfig, validateModuleContributions, resolveModules, registerBuiltinFields, BlockRegistry, FieldRegistry, ModelRegistry, ModuleRegistry } from './registry.js'
import { compileAccessUserFields, compileLogicalSchema } from './schema.js'
import type { ArrayField, BlocksField, Config, Field, GroupField, MediaAPI, Model, Module, SelectField } from './types.js'
import type { DatabaseAdapter } from './database/types.js'
import type { CompiledSchema } from './schema.js'
import { createLocalAPI } from '../../modules/native/content/local-api.js'
import type { LocalAPI, LocalDocument } from '../../modules/native/content/types.js'
import { RichTextFeatureRegistry } from '../../modules/native/content/rich-text/features.js'
import { PermissionRegistry } from '../../modules/native/iam/permissions.js'
import { activeUserOperationContext, createAccessManagementAPI } from '../../modules/native/iam/access-management.js'
import { createPublicationScheduling } from '../../modules/native/content/publication/publication-scheduling.js'
import type { PublicationScheduleAPI } from '../../modules/native/content/publication/publication-scheduling.js'
import { createContentReleases } from '../../modules/native/content/publication/content-releases.js'
import type { ContentReleaseAPI } from '../../modules/native/content/publication/content-releases.js'
import type { AccessManagementAPI } from '../../modules/native/iam/access-management.js'
import { createMediaAPI } from '../../modules/native/media/api.js'
import { createContentSearch } from '../../modules/native/content/search.js'
import type { ContentSearchInput, ContentSearchResult } from '../../modules/native/content/search.js'
import { createContentAPI } from '../../modules/native/content/public/index.js'
import type { ContentAPI } from '../../modules/native/content/public/index.js'
import { effectiveModelLocales } from '../../modules/native/localization/localization.js'
import { initializeProject } from '../../modules/native/localization/project.js'
import { createTranslationAPI, validateTranslationConfig } from '../../modules/native/localization/translation.js'
import { checkReadiness, collectDiagnostics } from './health.js'
import type { Readiness, RuntimeDiagnostics } from './health.js'
import type { Logger } from './logging.js'
import { createEmailService } from './email.js'
import type { EmailService } from './email.js'
import type { TranslationAPI } from '../../modules/native/localization/translation.js'
import type { ContentTransferAPI, ContentTransferBackgroundAPI } from './content-transfer-contracts.js'
import type { ConfigurationAPI } from '../../modules/native/localization/configuration.js'
import { createJobsAPI } from '../../modules/native/jobs/jobs-runtime.js'
import { createRedirectAPI, validateRedirectConfiguration } from '../../modules/native/redirects/redirects.js'
import type { RedirectAPI } from '../../modules/native/redirects/redirects.js'
import { NotificationRegistry, createNotificationAPI } from '../../modules/native/notifications/registry.js'
import type { NotificationAPI } from '../../modules/native/notifications/registry.js'
import { nativeNotificationTypes } from '../../modules/native/notifications/builtins.js'
export type { CmsConfiguration, ConfigurationAPI, ConfigurationApplyResult, ConfigurationBlocker, ConfigurationChange, ConfigurationLocale, ConfigurationPlan, ConfigurationTarget, ConfigurationUnchanged } from '../../modules/native/localization/configuration.js'
export type { TranslationAdapter, TranslationAPI, TranslationConfig, TranslationFieldResult, TranslationLimits, TranslationProvider, TranslationRequest, TranslationResult, TranslationSkipReason, TranslationStatus, TranslationSuggestion, TranslationTarget, TranslationUnit } from '../../modules/native/localization/translation.js'
export { deeplTranslationProvider, deterministicTranslationProvider } from '../../modules/native/localization/providers/translation-providers.js'
export type { DeepLTranslationOptions } from '../../modules/native/localization/providers/translation-providers.js'
export { principalActor } from './principal.js'
export { andRecordAccess, matchesRecordCondition, mergeRecordPatch, orRecordAccess, recordAccessContext, resolveRecordAccessRule } from '../../modules/native/iam/record-access.js'
export type { ModelRecordAccess, RecordAccessContext, RecordAccessOperation, RecordAccessResult, RecordAccessRule, RecordAccessUser } from '../../modules/native/iam/record-access.js'
export type { DelegatedPrincipal, HumanPrincipal, MachinePrincipal, RestrictedPrincipal, TrustedPrincipal } from './principal.js'
export { authorizeAccess, authorizeHumanPermissions, isPermission, permissions } from '../../modules/native/iam/authorization.js'
export type { AccessContext, AccessDecision, AccessRule, MachineAccess, Permission, PublishableFieldGrant, PublishableModelGrant, PublishableOperation, SecretFieldGrant } from '../../modules/native/iam/authorization.js'
export { PermissionRegistry, authorizeModuleAccess, corePermissions, fieldPermissionId, authorizeRoleFieldWrite, roleHasEveryFieldGrant } from '../../modules/native/iam/permissions.js'
export { createAccessManagementAPI } from '../../modules/native/iam/access-management.js'
export type { AccessManagementAPI, AccessManagementOptions, EffectiveUserAccess } from '../../modules/native/iam/access-management.js'
export type { ActiveAccessUser } from './database/types.js'
export { consoleEmailAdapter, createEmailService } from './email.js'
export type { EmailAdapter, EmailAdapterResult, EmailAddress, EmailAttachment, EmailConfig, EmailInput, EmailMessage, EmailService, EmailTemplateContent, TransactionalEmailCopy, TransactionalEmailDataByKind, TransactionalEmailInput, TransactionalEmailKind, TransactionalEmailTemplateInput } from './email.js'
export type { ManagementAccessAssignableTeamRolesResponse, ManagementAccessBulkChangeResponse, ManagementAccessPermissionListResponse, ManagementAccessRole, ManagementAccessRoleDeleteResponse, ManagementAccessRoleListResponse, ManagementAccessRoleMembersResponse, ManagementAccessRoleResponse, ManagementAccessRoleTeamsResponse, ManagementAccessTeam, ManagementAccessTeamCandidatesResponse, ManagementAccessTeamDeleteResponse, ManagementAccessTeamListResponse, ManagementAccessTeamMember, ManagementAccessTeamMembersChangeResponse, ManagementAccessTeamMembersResponse, ManagementAccessTeamResponse, ManagementAccessTeamRolesChangeResponse, ManagementAccessTeamRolesResponse, ManagementAccessTeamReference, ManagementAccessUser, ManagementAccessUserListResponse, ManagementAccessUserResponse, ManagementAccessUserRoleAssignment, ManagementAccessUserRolesResponse, ManagementAccessUserTeamsChangeResponse, ManagementIdentityDirectoryResponse } from './management.js'
export { managementOperations, matchManagementOperation } from './management-operations.js'
export type { ManagementOperation } from './management-operations.js'
export { createHealthHandler } from './health.js'
export type { Readiness, RuntimeDiagnostics } from './health.js'
export { jsonLogger } from './logging.js'
export type { LogEntry, Logger } from './logging.js'
export { managementOpenApi } from './management-openapi.js'
export { managementCapabilities, managementInputSchemas, managementLocalesResponse, managementModelSchema, managementModelSummaries, managementProjectResponse, managementProjectSummary, validateManagementInput } from './management.js'
export type { ManagementApplication, ManagementApplicationGrant, ManagementApplicationListResponse, ManagementApplicationRegisterInput, ManagementApplicationRegisterResponse, ManagementApplicationRemoveResponse, ManagementCapability, ManagementCollectionChangeInput, ManagementCollectionChangeResponse, ManagementConfigurationApplyInput, ManagementConfigurationApplyResponse, ManagementConfigurationPlanInput, ManagementConfigurationPlanResponse, ManagementConfigurationResponse, ManagementContentReleaseResponse, ManagementContentReleasesResponse, ManagementCredential, ManagementCredentialCreateInput, ManagementCredentialCreateResponse, ManagementCredentialListResponse, ManagementCredentialRevokeResponse, ManagementCredentialRotateResponse, ManagementCredentialUpdateInput, ManagementCredentialUpdateResponse, ManagementDefaultLocaleInput, ManagementDiagnosticsResponse, ManagementDocumentCreateInput, ManagementDocumentCreateLocaleInput, ManagementDocumentDependenciesResponse, ManagementDocumentImpactResponse, ManagementDocumentLifecycleInput, ManagementDocumentLifecycleResponse, ManagementDocumentListItem, ManagementDocumentListQuery, ManagementDocumentListResponse, ManagementDocumentLocalizationResponse, ManagementDocumentMutationResponse, ManagementDocumentMutationResult, ManagementDocumentQualityResponse, ManagementDocumentResponse, ManagementDocumentRevisionResponse, ManagementDocumentRevisionsResponse, ManagementDocumentTrashResponse, ManagementDocumentUpdateInput, ManagementEditorialCalendarResponse, ManagementFieldSchema, ManagementInputName, ManagementJobResponse, ManagementJobsResponse, ManagementLocaleCreateInput, ManagementLocaleDeleteResponse, ManagementLocaleResponse, ManagementLocaleUpdateInput, ManagementLocaleVariantDeleteResponse, ManagementLocalesResponse, ManagementMediaDeleteResponse, ManagementMediaListQuery, ManagementMediaListResponse, ManagementMediaMetadataResponse, ManagementMediaRenditionResponse, ManagementMediaRenditionsResponse, ManagementMediaUpdateInput, ManagementMediaUpdateResponse, ManagementMediaUploadResponse, ManagementMediaUsageResponse, ManagementModelCapabilities, ManagementModelListResponse, ManagementModelLocalePolicyResponse, ManagementModelLocalePolicyUpdateInput, ManagementModelResponse, ManagementModelSchema, ManagementModelSummary, ManagementOutboxFailuresResponse, ManagementOutboxRetryResponse, ManagementOutboxStatusResponse, ManagementProjectResponse, ManagementProjectSummary, ManagementPublicationScheduleResponse, ManagementPublicationSchedulesResponse, ManagementPublishAllResponse, ManagementSchedulesResponse, ManagementText, ManagementTranslationInput, ManagementTranslationResponse, ManagementTranslationStatusResponse, ManagementTrashResponse, ManagementTrashRestoreResponse } from './management.js'
import { OperationError } from './errors.js'
import type { ProjectAPI } from '../../modules/native/localization/localization.js'

export { ContentError, CONTENT_QUERY_LIMITS } from '../../modules/native/content/public/types.js'
export { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH, createContentRequestHandler } from '../../modules/native/content/public/http.js'
export { orderingChangedEvent } from '../../modules/native/content/public/outbox.js'
export type { ContentAPI } from '../../modules/native/content/public/index.js'
export type { ContentDraftGrant, ContentErrorCode, ContentExecutionContext, ContentOperation, ContentPagination, ContentQueryRequest, ContentSelect, ContentSubquery, ContentWhere } from '../../modules/native/content/public/types.js'
export type { ContentAPIOptions, ContentFieldAccess, ContentFilterOperator, ContentMediaField } from './types.js'

export type { ContentSearchInput, ContentSearchResult, ContentSearchHit, ModelSearch, SearchGrant, SearchWeight } from '../../modules/native/content/search.js'
export { searchFilename } from '../../modules/native/content/search.js'

export { validateValue as validateContentFieldValue } from '../../modules/native/content/validation.js'
export { table } from './types.js'
export { defineJob, JobError } from '../../modules/native/jobs/jobs.js'
export type { JobAttempt, JobDefinition, JobEnqueueOptions, JobExecution, JobHandlerContext, JobInputSchema, JobProgress, JobRecurrence, JobSchedule, JobScheduleInput, JobTransactionAPI, JobsAPI, JobStatus } from '../../modules/native/jobs/jobs.js'
export type { PublicationSchedule, PublicationScheduleAPI, PublicationScheduleInput } from '../../modules/native/content/publication/publication-scheduling.js'
export type { PublicationScheduleStatus } from './database/types.js'
export type { ContentRelease, ContentReleaseAPI, ContentReleaseInput } from '../../modules/native/content/publication/content-releases.js'
export type { ContentReleaseExecutionRecord, ContentReleaseStatus, StoredContentRelease, StoredContentReleaseEntry } from './database/types.js'
export type { AddressField, AdminTabConfig, AlignmentField, AssetUsageField, BigIntegerField, Block, BlockIcon, ButtonGroupField, CardSelectField, CheckboxField, CheckboxGroupField, CodeField, ColorField, Collection, CollectionColumnConfig, Config, ComputationExpression, ComputationResultType, ComputedField, CountryField, CurrencyField, DateField, DateRangeField, DateTimeRangeField, DecimalField, DecimalRangeField, DictionaryField, DurationField, DynamicOptionsSource, EmailField, ExactRoundingMode, ExternalReferenceField, Field, FieldAdminConfig, FieldTypeDefinition, FieldValueValidationContext, GeolocationField, IconField, IntegerField, JsonValue, LanguageField, LifecycleOperation, LocalizationMode, LocaleField, LocaleMetadata, MarkdownField, ModelAdminConfig, MoneyField, MultiSelectField, NumberField, NumberRangeField, OptionField, PercentageField, PolymorphicRelationshipField, PrimitiveListField, PublicationCompleteness, RelationshipFilter, LogicalDataType, MediaAPI, MediaReconcileReport, MediaUploadInput, MediaFramingField, Model, ModelExtension, Module, OperationHook, OperationHookContext, OperationHookRegistration, OperationName, PublicContentChange, PublicContentChangeHook, QualityFinding, QualityRule, QualityRuleContext, RadioGroupField, RatingField, RichTextFeatureDefinition, RichTextField, SearchableFieldContribution, SelectField, SelectOption, SegmentedControlField, SliderField, Singleton, SlugField, TagsField, TableColumnField, TableColumnType, TableField, TelephoneField, TimeField, TimeRangeField, TimezoneField, URLField, UnionField, UserReferenceField, UploadOptions } from './types.js'
export { addDecimals, compareDecimals, normalizeBigInteger, normalizeDecimal } from './exact-number.js'
export type { FieldIssue, FieldValidation, OperationErrorOptions, OperationErrorReason, OperationMessage, OperationParameter, OperationParameters } from './errors.js'
export { OperationError } from './errors.js'
/** @deprecated Use OperationError. */
export { OperationError as CMSError } from './errors.js'
export { createArrayItemId, createBlockInstanceId, createDocumentId, createLocalizedDocumentId, createOperationId, createOperationRecordId, createRevisionId, createTableColumnId, createTableRowId, isDocumentId } from './identity.js'
export { hierarchySegment } from '../../modules/native/taxonomy/hierarchy.js'
export { compareRanks, rankBetween, rebalanceRanks, ORDERABLE_RANK_GAP, ORDERABLE_RANK_MIN, ORDERABLE_RANK_MAX, ORDERABLE_RANK_MAX_DIGITS } from '../../modules/native/ordering/orderable.js'
export type { ArrayItemId, BlockInstanceId, DocumentId, LocalizedDocumentId, OperationId, OperationRecordId, RevisionId, TableColumnId, TableRowId } from './identity.js'
export { FieldRegistry, ModelRegistry, ModuleRegistry }
export { BlockRegistry }
export { compileLogicalSchema }
export type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from './schema.js'
export type { DatabaseAdapter, DatabaseAdapterConfig, DatabaseCapabilities, DatabaseConnectionContext, DatabaseFindResult, DatabaseOperations, DatabasePredicate, DatabasePredicateCondition, DatabasePredicateGroup, DatabaseSort, DatabaseTransaction, DatabaseValue, DocumentData, DocumentReference, LocalizedDocumentReference, QueryOperator, StoredDocument, StoredDocumentResult, StoredLocalizedDocument, StoredTranslationCount, StoredTranslationDetails, PublicationScheduleDatabaseOperations, StoredPublicationSchedule } from './database/types.js'
export type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput, RedirectScopeInput, RedirectScopeRecord } from './database/types.js'
export { normalizeRedirectSourcePath, normalizeRelativeRedirectPath, redirectRequestKey, MAX_REDIRECT_CHAIN_HOPS } from '../../modules/native/redirects/redirects.js'
export type { RedirectAPI, RedirectResolveResult, RedirectScopeAPI } from '../../modules/native/redirects/redirects.js'
export type { RedirectPathOptions, RedirectModelPathOptions, RedirectsConfiguration } from './types.js'
export { defineNotification } from '../../modules/native/notifications/index.js'
export type { NotificationAPI } from '../../modules/native/notifications/index.js'
export type { NotificationChannel, NotificationDefinition, NotificationPage, NotificationPreference, NotificationQuery, NotificationRecord, NotificationResource, NotificationSendInput, NotificationTypeInfo } from '../../modules/native/notifications/index.js'
export type { HierarchyDatabaseOperations, HierarchyMode, HierarchyNode, HierarchyPlacement, HierarchySnapshot } from './database/types.js'
export type { OrderingContext, OrderingDatabaseOperations, OrderingIdentity, OrderingItem, OrderingSnapshot, OrderingSource, OrderingSourcesSnapshot } from './database/types.js'
export type { ContentLocale, LocalizationDatabaseOperations, ModelLocalePolicy, PersistedModelLocaleSelection, ProjectLocalizationState } from './database/types.js'
export { canonicalLocaleCode, defaultLocaleLabel, effectiveModelLocales, inferDirection, modelLocalePolicy, prepareContentLocale } from '../../modules/native/localization/localization.js'
export type { ContentLocaleInput, ModelLocalePolicyEntry, ModelLocalePolicyResult, ProjectAPI } from '../../modules/native/localization/localization.js'
export type { ActivityFindResult, ActivityQueryInput, ActivityRecord, CreateInput, CreateLocaleInput, DeleteLocaleInput, FieldCondition, FindByIdInput, FindInput, FindResult, LifecycleInput, LifecycleLocaleMetadata, LifecycleMetadata, LifecycleStatus, LocalAPI, LocalDocument, LocalTransactionAPI, OperationContext, PublishAllInput, PublishAllResult, RecordAccessCheckInput, RecordActivityInput, RestoreRevisionInput, RevisionCheckpoint, RevisionReference, RevisionDocument, RevisionFindResult, RevisionQueryInput, SingletonUpdateInput, LocalizationWorkspace, LocalizationVariant, TranslationReviewState, TranslationReviewInput, TranslationFilter, TranslationCounts, TranslationDetails, UpdateInput, Where } from '../../modules/native/content/types.js'
export { diffContent } from '../../modules/native/content/diff.js'
export type { ContentChange, ContentDiff, DiffPathSegment, DiffValue } from '../../modules/native/content/diff.js'
export type { ContentTransferAPI, ContentTransferBackgroundAPI, ContentTransferDocument, ContentTransferFile, ImportItemResult, ImportOptions, ImportResult, TransferAuthorization, TransferExportInput, TransferIssue, TransferLimits, TransferMode } from './content-transfer-contracts.js'
export { RichTextFeatureRegistry } from '../../modules/native/content/rich-text/features.js'
export type { StorageAdapter, StorageCapabilities, StorageGetInput, StorageObjectBody, StorageObjectMetadata, StorageProvider, StoragePutInput } from './storage/types.js'
export { mediaCropStyle, normalizeMediaFraming, resolveMediaCrop } from '../../modules/native/media/framing.js'
export type { MediaCrop, MediaFocalPoint, MediaFraming } from '../../modules/native/media/framing.js'

interface ApplicationExecution {
  readonly context: OperationContext
  readonly principal?: TrustedPrincipal
}

export interface Runtime {
  /** @internal Execution shared by managed operations, HTTP adapters and the background runner. */
  readonly execution: ReturnType<typeof createExecutionScope<ApplicationExecution>>
  readonly content: ContentAPI
  search(input: ContentSearchInput): Promise<ContentSearchResult>
  readonly config: Config
  readonly fields: FieldRegistry
  readonly models: ModelRegistry
  readonly modules: ModuleRegistry
  /** Canonical capability metadata contributed by Core and registered modules. */
  readonly permissions: PermissionRegistry
  readonly accessManagement: AccessManagementAPI
  /** Provider-independent service for direct transactional messages. */
  readonly email: EmailService
  readonly blocks: BlockRegistry
  readonly schema: CompiledSchema
  readonly richText: RichTextFeatureRegistry
  readonly database?: DatabaseAdapter
  readonly hierarchy: {
    snapshot(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<import('./database/types.js').HierarchySnapshot>
    save(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly placements?: readonly import('./database/types.js').HierarchyPlacement[]; readonly icon?: { readonly id: string; readonly value: string | null }; readonly context?: import('../../modules/native/content/types.js').OperationContext }): Promise<import('./database/types.js').HierarchySnapshot>
    setMode(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly mode: import('./database/types.js').HierarchyMode; readonly referenceLocale?: string; readonly context?: import('../../modules/native/content/types.js').OperationContext }): Promise<import('./database/types.js').HierarchySnapshot>
    relatedIds(input: { readonly model: string; readonly id: string; readonly locale?: string; readonly sourceLocale?: string; readonly stage?: 'draft' | 'published'; readonly scope: 'direct' | 'subtree'; readonly sourceModel: string; readonly field: string }): Promise<readonly string[]>
    createChild(input: import('../../modules/native/content/types.js').CreateInput & { readonly parentId: string | null }): Promise<LocalDocument>
  }
  readonly ordering: {
    sources(input: { readonly model: string }): Promise<import('./database/types.js').OrderingSourcesSnapshot>
    configureSources(input: { readonly model: string; readonly enabled: readonly string[]; readonly globalEnabled: boolean; readonly expectedVersion: number }): Promise<import('./database/types.js').OrderingSourcesSnapshot>
    contexts(input: import('./database/types.js').OrderingIdentity & { readonly search?: string; readonly offset: number; readonly limit: number }): Promise<{ readonly contexts: readonly import('./database/types.js').OrderingContext[]; readonly total: number }>
    snapshot(input: import('./database/types.js').OrderingIdentity & { readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly search?: string; readonly offset: number; readonly limit: number }): Promise<import('./database/types.js').OrderingSnapshot>
    save(input: import('./database/types.js').OrderingIdentity & { readonly locale?: string; readonly expectedVersion: number; readonly placements: readonly { readonly id: string; readonly beforeId?: string; readonly afterId?: string }[] }): Promise<import('./database/types.js').OrderingSnapshot>
    setMode(input: import('./database/types.js').OrderingIdentity & { readonly locale?: string; readonly mode: import('./database/types.js').HierarchyMode; readonly expectedVersion: number; readonly referenceLocale?: string }): Promise<import('./database/types.js').OrderingSnapshot>
  }
  readonly project: ProjectAPI & ConfigurationAPI
  readonly translation: TranslationAPI
  readonly jobs: import('../../modules/native/jobs/jobs.js').JobsAPI
  readonly publicationSchedules: PublicationScheduleAPI
  readonly contentReleases: ContentReleaseAPI
  /** Available only when the optional `content-transfer` module is registered. Bounded synchronous transfer service. */
  readonly transfer?: ContentTransferAPI
  /** Available when native Jobs, artifact persistence and explicitly private durable storage are configured. */
  readonly transferBackground?: ContentTransferBackgroundAPI
  readonly api: LocalAPI
  readonly media: MediaAPI
  readonly redirects?: RedirectAPI
  readonly notifications: NotificationAPI
  /** Application-supplied structured logger; silent when none was configured. */
  readonly logger: Logger
  /** Aborted as soon as `close()` begins. Pass it to `database.outbox.process({ signal })` so shutdown stops new deliveries. */
  readonly signal: AbortSignal
  /** Bounded readiness evidence: database reachable and schema readable. An uninitialized project is ready for first-run setup. */
  ready(): Promise<Readiness>
  /** Bounded, read-only operational evidence for protected diagnostics. */
  diagnostics(): Promise<RuntimeDiagnostics>
  /**
   * Stops new outbox work, then closes the database connections this runtime opened. Safe to call more than once.
   * In-flight deliveries are left leased and are recovered by the lease expiry, so their outcomes stay uncertain, never lost.
   * The runtime installs no process signal handlers; the hosting application decides when to call it.
   */
  close(): Promise<void>
}

function compileRuntime(config: Omit<Config, 'database'>) {
  validateConfig(config)
  validateTranslationConfig(config.translation)
  const orderedModules = resolveModules(config.modules)
  const jobNames = new Set<string>()
  for (const job of orderedModules.flatMap(module => module.jobs ?? [])) {
    if (jobNames.has(job.name)) throw new OperationError('INVALID_CONFIG', `Duplicate job definition "${job.name}".`)
    jobNames.add(job.name)
  }
  // Validate serializable Dashboard resources before opening the database.
  resolveDashboardI18n(config.dashboard?.i18n, orderedModules)
  const fields = new FieldRegistry()
  registerBuiltinFields(fields)
  for (const module of orderedModules) for (const field of module.fields ?? []) fields.register(field, `module "${module.id}"`, module.id)
  const blocks = new BlockRegistry()
  for (const module of orderedModules) for (const block of module.blocks ?? []) blocks.register(block, module.id, fields)
  const richText = new RichTextFeatureRegistry(orderedModules)
  const notifications = new NotificationRegistry([...nativeNotificationTypes, ...orderedModules.flatMap(module => module.notifications ?? [])])
  const models = new ModelRegistry(config.models, orderedModules, fields)
  const permissions = new PermissionRegistry(orderedModules, models.getAll())
  validateModuleContributions(orderedModules, models)
  const schema = compileLogicalSchema({ ...config, modules: orderedModules }, models, fields, blocks, richText.featureNames.filter(name => name !== 'table' && name !== 'taskList'))
  for (const module of orderedModules) if (module.redirects !== undefined) {
    if (module.id !== 'redirects') throw new OperationError('INVALID_CONFIG', 'Redirects configuration must belong to the "redirects" module.')
    validateRedirectConfiguration(module.redirects, new Map(schema.models.map(model => [model.id, model])))
  }
  if (orderedModules.some(module => module.initializeContentTransfer && module.id !== 'content-transfer')) {
    throw new OperationError('INVALID_CONFIG', 'Content Transfer implementations must belong to the "content-transfer" module.')
  }
  const userFields = compileAccessUserFields(config.accessManagement?.userFields ?? [], fields, blocks)
  return { orderedModules, permissions, fields, blocks, richText, models, schema, userFields, notifications }
}

export function compileApplicationSchema(config: Omit<Config, 'database'>): CompiledSchema {
  return compileRuntime(config).schema
}

export async function createRuntime(config: Config): Promise<Runtime> {
  const compiled = compileRuntime(config)
  const email = createEmailService(config.email, config.logger)
  const database = config.database ? await config.database.initialize(compiled.schema) : undefined
  try {
    return await assembleRuntime(config, compiled, email, database)
  } catch (error) {
    try { await database?.close() } catch { /* Preserve the initialization failure. */ }
    throw error
  }
}

async function assembleRuntime(config: Config, compiled: ReturnType<typeof compileRuntime>, email: EmailService, database: DatabaseAdapter | undefined): Promise<Runtime> {
  const { orderedModules, permissions, fields, blocks, richText, models, schema, userFields, notifications } = compiled
  const project = await initializeProject(database, schema, config)
  const redirectsModule = orderedModules.find(module => module.id === 'redirects')
  const redirectsEnabled = redirectsModule?.redirects !== undefined
  const content = createContentAPI(schema, database?.content, config.contentAPI, richText.definitions, database?.localization, database?.redirects, redirectsEnabled)
  const redirects = database ? createRedirectAPI(database, redirectsEnabled, redirectsModule?.redirects) : undefined
  let cleanupMedia: ((model: string, id: string) => Promise<void>) | undefined
  const { api, withTransaction } = createLocalAPI(schema, orderedModules, database, richText, async (model, id) => {
    await cleanupMedia?.(model, id)
  }, fields, config.contentAPI, email)
  const normalized: Config = {
    models: config.models.map(copyModel),
    ...(config.dashboard ? { dashboard: structuredClone(config.dashboard) } : {}),
    ...(config.accessManagement ? { accessManagement: { userFields: structuredClone(config.accessManagement.userFields ?? []) } } : {}),
    ...(schema.translationDrift ? { translationDrift: schema.translationDrift } : {}),
    modules: orderedModules.map(copyModule),
    ...(config.database ? { database: config.database } : {}),
    ...(config.storage?.length ? { storage: [...config.storage] } : {}),
    ...(config.defaultStorage ? { defaultStorage: config.defaultStorage } : {}),
    ...(config.serverMediaProcessor ? { serverMediaProcessor: config.serverMediaProcessor } : {}),
    ...(config.uploadTransport ? { uploadTransport: config.uploadTransport } : {}),
    ...(config.email ? { email: config.email } : {}),
  }
  const storage = normalized.storage ?? []
  const logger: Logger = config.logger ?? (() => undefined)
  const lifecycle = new AbortController()
  const execution = createExecutionScope<ApplicationExecution>()
  const accessManagement = createAccessManagementAPI(database, permissions, { userFields, fieldTypes: fields, richText })
  const notificationAPI = createNotificationAPI(notifications, database?.documents.notifications,
    database ? callback => database.transaction(callback) : undefined)
  let jobs!: import('../../modules/native/jobs/jobs.js').JobsAPI
  const initializeTransfer = orderedModules.find(module => module.id === 'content-transfer')?.initializeContentTransfer
  const transfer = initializeTransfer?.({
    api, schema, accessManagement,
    options: { richText, locales: async model => effectiveModelLocales(model, await project.get()),
      validateCustomField: (field, value, path) => fields.validateValue(field.type, value, { field, path }) },
    ...(database?.transferArtifacts && database.jobs ? { background: {
      storage, artifacts: database.transferArtifacts, databaseJobs: database.jobs, jobs: () => jobs,
      onCleanupError: error => logger({ level: 'warn', component: 'content-transfer', event: 'artifact.cleanup.failed',
        error: error instanceof Error ? error.name : 'unknown' }),
    } } : {}),
  })
  const transferBackground = transfer?.background
  const publicationScheduling = createPublicationScheduling({ api, database, accessManagement, models: schema.models, getJobs: () => jobs })
  const registeredJobs = orderedModules.flatMap(module => module.jobs ?? [])
  const contentReleases = createContentReleases({ api, database: database?.contentReleases, accessManagement, models: schema.models, getJobs: () => jobs })
  const reservedJobs = [publicationScheduling.job, contentReleases.job]
  const transferJobs = transferBackground?.jobs ?? []
  for (const reserved of [...reservedJobs, ...transferJobs]) if (registeredJobs.some(job => job.name === reserved.name)) throw new OperationError('INVALID_CONFIG', `Job name "${reserved.name}" is reserved by a native CMS feature.`)
  jobs = createJobsAPI([...registeredJobs, ...transferJobs, ...reservedJobs] as import('../../modules/native/jobs/jobs.js').JobDefinition[], database, lifecycle.signal, logger, async (record, actor, run) => {
    const context: OperationContext = actor.type === 'user' && actor.id
      ? await activeUserOperationContext(accessManagement, actor.id, record.id)
      : Object.freeze({ source: 'system', actor: Object.freeze({ type: 'system' }), correlationId: record.id })
    return execution.run({ context }, run)
  }, async (job, status) => {
    if (!database?.documents.notifications || job.actorType !== 'user' || !job.actorId) return
    const recipient = job.actorId.startsWith('user:') ? job.actorId : `user:${job.actorId}`
    await notificationAPI.send({ type: `job.${status}`, recipients: [recipient], data: {},
      idempotencyKey: `job:${job.id}:${job.attempts}:${status}` })
  }, async () => { await transferBackground?.api.cleanupExpired() })
  let closing: Promise<void> | undefined
  const health = { database, storageConfigured: storage.length > 0, translationConfigured: config.translation !== undefined }
  logger({ level: 'info', component: 'runtime', event: 'started', models: schema.models.length, database: database ? database.id : 'none' })
  const { media, cleanup } = createMediaAPI(schema, api, storage, withTransaction, database, config.contentAPI, config.serverMediaProcessor, config.uploadTransport)
  cleanupMedia = cleanup
  return {
    config: normalized,
    execution,
    fields,
    models,
    modules: new ModuleRegistry(orderedModules),
    permissions,
    accessManagement,
    email,
    blocks,
    schema,
    richText,
    api,
    project,
    translation: createTranslationAPI({ config: config.translation, schema, project, api, richText, validateCustomField: (field, value, path) => fields.validateValue(field.type, value, { field, path }) }),
    jobs,
    publicationSchedules: publicationScheduling.api,
    contentReleases: contentReleases.api,
    ...(transfer ? { transfer: transfer.api } : {}),
    ...(transferBackground ? { transferBackground: transferBackground.api } : {}),
    content,
    search: createContentSearch(schema, database?.search, database?.localization),
    media,
    ...(redirects ? { redirects } : {}),
    notifications: notificationAPI,
    hierarchy: createHierarchyAPI(database, api),
    ordering: createOrderingAPI(database, schema),
    ...(database ? { database } : {}),
    logger,
    signal: lifecycle.signal,
    ready: () => checkReadiness(health),
    diagnostics: () => collectDiagnostics(health),
    close() {
      closing ??= (async () => {
        const started = Date.now()
        lifecycle.abort()
        try { await jobs.drain(5000) }
        finally {
          try { await database?.close() }
          finally { logger({ level: 'info', component: 'runtime', event: 'stopped', durationMs: Date.now() - started }) }
        }
      })()
      return closing
    },
  }
}

/** @deprecated Use Runtime. */
export type CMS = Runtime

/** @deprecated Use createRuntime. */
export const createCMS = createRuntime

function copyModel(model: Model): Model {
  return { ...model, ...(model.search ? { search: structuredClone(model.search) } : {}), ...(model.admin ? { admin: structuredClone(model.admin) } : {}), ...(model.content ? { content: { ...model.content } } : {}), fields: model.fields.map(copyField) }
}

function copyModule(module: Module): Module {
  return {
    ...module,
    ...(module.dashboardTranslations ? { dashboardTranslations: structuredClone(module.dashboardTranslations) } : {}),
    ...(module.dependencies ? { dependencies: [...module.dependencies] } : {}),
    ...(module.models ? { models: module.models.map(copyModel) } : {}),
    ...(module.fields ? { fields: module.fields.map(field => ({ ...field })) } : {}),
    ...(module.extensions ? { extensions: module.extensions.map(extension => ({ model: extension.model, fields: extension.fields.map(copyField) })) } : {}),
    ...(module.blocks ? { blocks: module.blocks.map(block => ({ ...block, ...(block.summary ? { summary: [...block.summary] } : {}), fields: block.fields.map(copyField) })) } : {}),
    ...(module.richTextFeatures ? { richTextFeatures: [...module.richTextFeatures] } : {}),
    ...(module.searchableFields ? { searchableFields: module.searchableFields.map(item => ({ model: item.model, fields: [...item.fields] })) } : {}),
    ...(module.qualityRules ? { qualityRules: module.qualityRules.map(rule => ({ ...rule })) } : {}),
    ...(module.permissions ? { permissions: module.permissions.map(permission => ({ ...permission, label: typeof permission.label === 'string' ? permission.label : { ...permission.label } })) } : {}),
    ...(module.hooks ? { hooks: module.hooks.map(hook => ({ ...hook })) } : {}),
    ...(module.jobs ? { jobs: [...module.jobs] } : {}),
    ...(module.notifications ? { notifications: module.notifications.map(definition => ({ ...definition, channels: [...definition.channels] })) } : {}),
  }
}

function copyField(field: Field): Field {
  const adminProperty = field.admin ? { admin: structuredClone(field.admin) } : {}
  if (isGroupField(field) || isArrayField(field)) return { ...field, ...adminProperty, fields: field.fields.map(copyField) }
  if (isBlocksField(field)) return { ...field, ...adminProperty, blocks: field.blocks.map(block => typeof block === 'string' ? block : ({ ...block, ...(block.summary ? { summary: [...block.summary] } : {}), fields: block.fields.map(copyField) })) }
  if (isSelectField(field)) return { ...field, ...adminProperty, ...(field.options ? { options: field.options.map(option => ({ ...option })) } : {}), ...(field.optionsFrom ? { optionsFrom: { field: field.optionsFrom.field, choices: Object.fromEntries(Object.entries(field.optionsFrom.choices).map(([key, options]) => [key, options.map(option => ({ ...option }))])) } } : {}) }
  if (field.type === 'color') return { ...field, ...adminProperty, ...(field.palette ? { palette: [...field.palette] } : {}) }
  return { ...field, ...adminProperty }
}

function isGroupField(field: Field): field is GroupField { return field.type === 'group' && 'fields' in field }
function isArrayField(field: Field): field is ArrayField { return field.type === 'array' && 'fields' in field }
function isBlocksField(field: Field): field is BlocksField { return field.type === 'blocks' && 'blocks' in field }
function isSelectField(field: Field): field is SelectField { return field.type === 'select' && 'options' in field }

export { localeFlagUrl } from './schema.js'
export { commentAnchorKey } from '../../modules/native/notifications/comments/types.js'
export type { CommentAnchor, CommentEntry, CommentIdentity, CommentPage, CommentPart, CommentScope, CommentStatus, CommentThread, CommentThreadView } from '../../modules/native/notifications/comments/types.js'

export type { ImpactInput, ImpactResult, IntegrityIssue, IntegrityOperation, IntegrityTarget, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from '../../modules/native/content/integrity-types.js'
export type { Dependency } from '../../modules/native/content/integrity.js'

export type { LinkField } from './types.js'
export type { PermissionDefinition } from './types.js'

export { resolveDashboardI18n, resolveDashboardText } from './i18n.js'
export type { LocalizedDashboardText, TranslationMessages, DashboardI18nConfig, DashboardI18nResources } from './i18n.js'

export { publicQuerySchema } from '../../modules/native/content/public/query-presets.js'
export type { PresetLibrary, PresetStore, PublicQueryField, PublicQuerySchema } from '../../modules/native/content/public/query-presets.js'

export { identifier } from '../../modules/native/content/identifier.js'
export type { IdentifierOptions } from '../../modules/native/content/identifier.js'
export type { IdentifierField } from './types.js'

export { canReadLocalComputation } from '../../modules/native/content/computation.js'

import { resolveDashboardI18n } from './i18n.js'
import { validateConfig, validateModuleContributions, resolveModules, registerBuiltinFields, BlockRegistry, FieldRegistry, ModelRegistry, ModuleRegistry } from './registry.js'
import { compileAccessUserFields, compileLogicalSchema } from './schema.js'
import type { ArrayField, BlocksField, Config, Field, GroupField, MediaAPI, Model, Module, SelectField } from './types.js'
import type { DatabaseAdapter, DatabaseTransaction } from './database/types.js'
import type { CompiledSchema } from './schema.js'
import type { RunLocalTransaction } from './operations/local-api.js'
import { createLocalAPI } from './operations/local-api.js'
import type { LocalAPI, LocalDocument } from './operations/types.js'
import { RichTextFeatureRegistry } from './rich-text/features.js'
import { PermissionRegistry, authorizeRoleFieldWrite, roleHasEveryFieldGrant } from './permissions.js'
import { createAccessManagementAPI } from './access-management.js'
import { createPublicationScheduling } from './publication-scheduling.js'
import type { PublicationScheduleAPI } from './publication-scheduling.js'
import { createContentReleases } from './content-releases.js'
import type { ContentReleaseAPI } from './content-releases.js'
import { activeUserOperationContext } from './access-management.js'
import type { AccessManagementAPI } from './access-management.js'
import { fieldPermissionId } from './permissions.js'
import { createMediaAPI } from './media/api.js'
import { localStorage } from './storage/local.js'
import type { StorageAdapter } from './storage/types.js'
import { createContentSearch } from './search.js'
import type { ContentSearchInput, ContentSearchResult } from './search.js'
import { createContentAPI } from './content/index.js'
import type { ContentAPI } from './content/index.js'
import { backfillLegacyLocalization, createProjectAPI, effectiveModelLocales } from './localization.js'
import { createConfigurationAPI } from './configuration.js'
import { createTranslationAPI, validateTranslationConfig } from './translation.js'
import { checkReadiness, collectDiagnostics } from './health.js'
import type { Readiness, RuntimeDiagnostics } from './health.js'
import type { Logger } from './logging.js'
import { createEmailService } from './email.js'
import type { EmailService } from './email.js'
import type { TranslationAPI } from './translation.js'
import { createContentTransferAPI, createContentTransferBackgroundAPI } from './content-transfer.js'
import type { ContentTransferAPI, ContentTransferBackgroundAPI, TransferAuthorization, TransferExportInput } from './content-transfer.js'
import type { ConfigurationAPI } from './configuration.js'
import { createJobsAPI } from './jobs-runtime.js'
import { createRedirectAPI, redirectsModule, validateRedirectConfiguration } from './redirects.js'
import type { RedirectAPI } from './redirects.js'
import { NotificationRegistry, createNotificationAPI } from './notifications/registry.js'
import type { NotificationAPI } from './notifications/registry.js'
import type { NotificationDefinition } from './notifications/types.js'
const nativeNotificationTypes: readonly NotificationDefinition[] = [
  { name: 'comment.mentioned', category: 'collaboration.mentions', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.commentMentioned', validate: isEmptyNotification },
  { name: 'comment.reply', category: 'collaboration.replies', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.commentReply', validate: isEmptyNotification },
  { name: 'job.succeeded', category: 'jobs.executions', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.jobSucceeded', validate: isEmptyNotification },
  { name: 'job.failed', category: 'jobs.executions', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.jobFailed', validate: isEmptyNotification },
]
function isNotificationObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isEmptyNotification(value: unknown): value is Readonly<Record<string, never>> {
  return isNotificationObject(value) && Object.keys(value).length === 0
}
export type { CmsConfiguration, ConfigurationAPI, ConfigurationApplyResult, ConfigurationBlocker, ConfigurationChange, ConfigurationLocale, ConfigurationPlan, ConfigurationTarget, ConfigurationUnchanged } from './configuration.js'
export type { TranslationAdapter, TranslationAPI, TranslationConfig, TranslationFieldResult, TranslationLimits, TranslationProvider, TranslationRequest, TranslationResult, TranslationSkipReason, TranslationStatus, TranslationSuggestion, TranslationTarget, TranslationUnit } from './translation.js'
export { deeplTranslationProvider, deterministicTranslationProvider } from './translation-providers.js'
export type { DeepLTranslationOptions } from './translation-providers.js'
export { principalActor } from './principal.js'
export { andRecordAccess, matchesRecordCondition, mergeRecordPatch, orRecordAccess, recordAccessContext, resolveRecordAccessRule } from './record-access.js'
export type { ModelRecordAccess, RecordAccessContext, RecordAccessOperation, RecordAccessResult, RecordAccessRule, RecordAccessUser } from './record-access.js'
export type { DelegatedPrincipal, HumanPrincipal, MachinePrincipal, RestrictedPrincipal, TrustedPrincipal } from './principal.js'
export { authorizeAccess, authorizeHumanPermissions, isPermission, permissions } from './authorization.js'
export type { AccessContext, AccessDecision, AccessRule, MachineAccess, Permission, PublishableFieldGrant, PublishableModelGrant, PublishableOperation, SecretFieldGrant } from './authorization.js'
export { PermissionRegistry, authorizeModuleAccess, corePermissions, fieldPermissionId, authorizeRoleFieldWrite, roleHasEveryFieldGrant } from './permissions.js'
export { createAccessManagementAPI } from './access-management.js'
export type { AccessManagementAPI, AccessManagementOptions, EffectiveUserAccess } from './access-management.js'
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
import type { ProjectAPI } from './localization.js'

export { ContentError, CONTENT_QUERY_LIMITS } from './content/types.js'
export { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH, createContentRequestHandler } from './content/http.js'
export { orderingChangedEvent } from './content/outbox.js'
export type { ContentAPI } from './content/index.js'
export type { ContentDraftGrant, ContentErrorCode, ContentExecutionContext, ContentOperation, ContentPagination, ContentQueryRequest, ContentSelect, ContentSubquery, ContentWhere } from './content/types.js'
export type { ContentAPIOptions, ContentFieldAccess, ContentFilterOperator, ContentMediaField } from './types.js'

export type { ContentSearchInput, ContentSearchResult, ContentSearchHit, ModelSearch, SearchGrant, SearchWeight } from './search.js'
export { searchFilename } from './search.js'

export { validateValue as validateContentFieldValue } from './operations/validation.js'
export { table } from './types.js'
export { defineJob, JobError } from './jobs.js'
export type { JobAttempt, JobDefinition, JobEnqueueOptions, JobExecution, JobHandlerContext, JobInputSchema, JobProgress, JobRecurrence, JobSchedule, JobScheduleInput, JobTransactionAPI, JobsAPI, JobStatus } from './jobs.js'
export type { PublicationSchedule, PublicationScheduleAPI, PublicationScheduleInput } from './publication-scheduling.js'
export type { PublicationScheduleStatus } from './database/types.js'
export type { ContentRelease, ContentReleaseAPI, ContentReleaseInput } from './content-releases.js'
export type { ContentReleaseExecutionRecord, ContentReleaseStatus, StoredContentRelease, StoredContentReleaseEntry } from './database/types.js'
export type { AddressField, AdminTabConfig, AlignmentField, AssetUsageField, BigIntegerField, Block, BlockIcon, ButtonGroupField, CardSelectField, CheckboxField, CheckboxGroupField, CodeField, ColorField, Collection, CollectionColumnConfig, Config, ComputationExpression, ComputationResultType, ComputedField, CountryField, CurrencyField, DateField, DateRangeField, DateTimeRangeField, DecimalField, DecimalRangeField, DictionaryField, DurationField, DynamicOptionsSource, EmailField, ExactRoundingMode, ExternalReferenceField, Field, FieldAdminConfig, FieldTypeDefinition, FieldValueValidationContext, GeolocationField, IconField, IntegerField, JsonValue, LanguageField, LifecycleOperation, LocalizationMode, LocaleField, LocaleMetadata, MarkdownField, ModelAdminConfig, MoneyField, MultiSelectField, NumberField, NumberRangeField, OptionField, PercentageField, PolymorphicRelationshipField, PrimitiveListField, PublicationCompleteness, RelationshipFilter, LogicalDataType, MediaAPI, MediaReconcileReport, MediaUploadInput, MediaFramingField, Model, ModelExtension, Module, OperationHook, OperationHookContext, OperationHookRegistration, OperationName, PublicContentChange, PublicContentChangeHook, QualityFinding, QualityRule, QualityRuleContext, RadioGroupField, RatingField, RichTextFeatureDefinition, RichTextField, SearchableFieldContribution, SelectField, SelectOption, SegmentedControlField, SliderField, Singleton, SlugField, TagsField, TableColumnField, TableColumnType, TableField, TelephoneField, TimeField, TimeRangeField, TimezoneField, URLField, UnionField, UserReferenceField, UploadOptions } from './types.js'
export { addDecimals, compareDecimals, normalizeBigInteger, normalizeDecimal } from './exact-number.js'
export type { FieldIssue, FieldValidation, OperationErrorOptions, OperationErrorReason, OperationMessage, OperationParameter, OperationParameters } from './errors.js'
export { OperationError } from './errors.js'
/** @deprecated Use OperationError. */
export { OperationError as CMSError } from './errors.js'
export { createArrayItemId, createBlockInstanceId, createDocumentId, createLocalizedDocumentId, createOperationId, createOperationRecordId, createRevisionId, createTableColumnId, createTableRowId, isDocumentId } from './identity.js'
export { hierarchySegment } from './hierarchy.js'
export { compareRanks, rankBetween, rebalanceRanks, ORDERABLE_RANK_GAP, ORDERABLE_RANK_MIN, ORDERABLE_RANK_MAX, ORDERABLE_RANK_MAX_DIGITS } from './orderable.js'
export type { ArrayItemId, BlockInstanceId, DocumentId, LocalizedDocumentId, OperationId, OperationRecordId, RevisionId, TableColumnId, TableRowId } from './identity.js'
export { FieldRegistry, ModelRegistry, ModuleRegistry }
export { BlockRegistry }
export { compileLogicalSchema }
export type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from './schema.js'
export type { DatabaseAdapter, DatabaseAdapterConfig, DatabaseCapabilities, DatabaseConnectionContext, DatabaseFindResult, DatabaseOperations, DatabasePredicate, DatabasePredicateCondition, DatabasePredicateGroup, DatabaseSort, DatabaseTransaction, DatabaseValue, DocumentData, DocumentReference, LocalizedDocumentReference, QueryOperator, StoredDocument, StoredDocumentResult, StoredLocalizedDocument, StoredTranslationCount, StoredTranslationDetails, PublicationScheduleDatabaseOperations, StoredPublicationSchedule } from './database/types.js'
export type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput, RedirectScopeInput, RedirectScopeRecord } from './database/types.js'
export { redirectsModule, normalizeRedirectSourcePath, normalizeRelativeRedirectPath, redirectRequestKey, MAX_REDIRECT_CHAIN_HOPS } from './redirects.js'
export type { RedirectAPI, RedirectResolveResult, RedirectScopeAPI } from './redirects.js'
export type { RedirectPathOptions, RedirectModelPathOptions, RedirectsConfiguration } from './types.js'
export { defineNotification } from './notifications/index.js'
export type { NotificationAPI } from './notifications/index.js'
export type { NotificationChannel, NotificationDefinition, NotificationPage, NotificationPreference, NotificationQuery, NotificationRecord, NotificationResource, NotificationSendInput, NotificationTypeInfo } from './notifications/index.js'
export type { HierarchyDatabaseOperations, HierarchyMode, HierarchyNode, HierarchyPlacement, HierarchySnapshot } from './database/types.js'
export type { OrderingContext, OrderingDatabaseOperations, OrderingIdentity, OrderingItem, OrderingSnapshot, OrderingSource, OrderingSourcesSnapshot } from './database/types.js'
export type { ContentLocale, LocalizationDatabaseOperations, ModelLocalePolicy, PersistedModelLocaleSelection, ProjectLocalizationState } from './database/types.js'
export { canonicalLocaleCode, defaultLocaleLabel, effectiveModelLocales, inferDirection, modelLocalePolicy, prepareContentLocale } from './localization.js'
export type { ContentLocaleInput, ModelLocalePolicyEntry, ModelLocalePolicyResult, ProjectAPI } from './localization.js'
export type { ActivityFindResult, ActivityQueryInput, ActivityRecord, CreateInput, CreateLocaleInput, DeleteLocaleInput, FieldCondition, FindByIdInput, FindInput, FindResult, LifecycleInput, LifecycleLocaleMetadata, LifecycleMetadata, LifecycleStatus, LocalAPI, LocalDocument, LocalTransactionAPI, OperationContext, PublishAllInput, PublishAllResult, RecordAccessCheckInput, RecordActivityInput, RestoreRevisionInput, RevisionCheckpoint, RevisionReference, RevisionDocument, RevisionFindResult, RevisionQueryInput, SingletonUpdateInput, LocalizationWorkspace, LocalizationVariant, TranslationReviewState, TranslationReviewInput, TranslationFilter, TranslationCounts, TranslationDetails, UpdateInput, Where } from './operations/types.js'
export { diffContent } from './operations/diff.js'
export type { ContentChange, ContentDiff, DiffPathSegment, DiffValue } from './operations/diff.js'
export { contentTransferModule, executeContentImport, exportContentTransfer, parseContentTransferJson, parseTransferCsv, serializeContentTransferJson, serializeTransferCsv } from './content-transfer.js'
export type { ContentTransferAPI, ContentTransferBackgroundAPI, ContentTransferDocument, ContentTransferFile, ImportItemResult, ImportOptions, ImportResult, TransferAuthorization, TransferExportInput, TransferIssue, TransferLimits, TransferMode } from './content-transfer.js'
export { RichTextFeatureRegistry } from './rich-text/features.js'
export type { StorageAdapter, StorageCapabilities, StorageGetInput, StorageObjectBody, StorageObjectMetadata, StorageProvider, StoragePutInput } from './storage/types.js'
export { localStorage } from './storage/local.js'
export type { LocalStorageOptions } from './storage/local.js'
export { mediaCropStyle, normalizeMediaFraming, resolveMediaCrop } from './media/framing.js'
export type { MediaCrop, MediaFocalPoint, MediaFraming } from './media/framing.js'

export interface Runtime {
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
    save(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly placements?: readonly import('./database/types.js').HierarchyPlacement[]; readonly icon?: { readonly id: string; readonly value: string | null }; readonly context?: import('./operations/types.js').OperationContext }): Promise<import('./database/types.js').HierarchySnapshot>
    setMode(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly mode: import('./database/types.js').HierarchyMode; readonly referenceLocale?: string; readonly context?: import('./operations/types.js').OperationContext }): Promise<import('./database/types.js').HierarchySnapshot>
    relatedIds(input: { readonly model: string; readonly id: string; readonly locale?: string; readonly sourceLocale?: string; readonly stage?: 'draft' | 'published'; readonly scope: 'direct' | 'subtree'; readonly sourceModel: string; readonly field: string }): Promise<readonly string[]>
    createChild(input: import('./operations/types.js').CreateInput & { readonly parentId: string | null }): Promise<LocalDocument>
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
  readonly jobs: import('./jobs.js').JobsAPI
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
  const userFields = compileAccessUserFields(config.accessManagement?.userFields ?? [], fields, blocks)
  return { orderedModules, permissions, fields, blocks, richText, models, schema, userFields, notifications }
}

export function compileApplicationSchema(config: Omit<Config, 'database'>): CompiledSchema {
  return compileRuntime(config).schema
}

export async function createRuntime(config: Config): Promise<Runtime> {
  const { orderedModules, permissions, fields, blocks, richText, models, schema, userFields, notifications } = compileRuntime(config)
  const email = createEmailService(config.email, config.logger)
  let database: DatabaseAdapter | undefined
  let api: LocalAPI
  let withTransaction: RunLocalTransaction
  let cleanupMedia: ((model: string, id: string) => Promise<void>) | undefined
  let content: ContentAPI
  let redirects: RedirectAPI | undefined
  let project: ProjectAPI & ConfigurationAPI
  try {
    database = config.database ? await config.database.initialize(schema) : undefined
    project = { ...createProjectAPI(database, { models: schema.models, protectedLocales: schema.translationDrift ? [schema.translationDrift.sourceLocale] : [] }), ...createConfigurationAPI(database, schema.models) }
    if (config.localization) await backfillLegacyLocalization(database, {
      ...(config.initialization?.projectName ? { projectName: config.initialization.projectName } : {}),
      locales: config.localization.locales,
      defaultLocale: config.localization.defaultLocale,
      ...(config.localization.localeMetadata === undefined ? {} : { localeMetadata: config.localization.localeMetadata }),
    })
    if (config.initialization?.locale) {
      if (!database?.localization) throw new OperationError('DATABASE_ADAPTER_ERROR', 'Config.initialization requires a database adapter with the project locale registry.')
      if (!(await database.localization.read()).initialized) {
        await project.initialize({ projectName: config.initialization.projectName ?? 'aonida.', locale: config.initialization.locale })
      }
    }
    if (database?.localization) {
      const state = await database.localization.read()
      if (state.initialized) {
        const unregistered = await database.transaction(async tx => {
          await tx.localization!.lockConfiguration(false)
          const current = await tx.localization!.read()
          return tx.localization!.findUnregisteredStoredLocale(current.locales.map(locale => locale.code))
        })
        if (unregistered) throw new OperationError('DATABASE_MIGRATION_ERROR', `Stored content uses locale "${unregistered}" which is not present in the runtime locale registry. Preserve the legacy locale identity and add it through the documented migration/backfill path before starting the CMS.`)
      }
    }
    const redirectsEnabled = orderedModules.some(module => module.id === 'redirects' && module.redirects !== undefined)
    content = createContentAPI(schema, database?.content, config.contentAPI, richText.definitions, database?.localization, database?.redirects, redirectsEnabled)
    redirects = database ? createRedirectAPI(database, redirectsEnabled, orderedModules.find(module => module.id === 'redirects')?.redirects) : undefined
    ;({ api, withTransaction } = createLocalAPI(schema, orderedModules, database, richText, async (model, id) => { await cleanupMedia?.(model, id) }, fields, config.contentAPI, email))
  } catch (error) {
    await database?.close()
    throw error
  }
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
  const uploadEnabled = schema.models.some(model => model.upload)
  const configured = normalized.storage ?? []
  const needsLocal = schema.models.some(model => model.upload?.storage === 'local')
  const storage: readonly StorageAdapter[] = needsLocal && !configured.some(adapter => adapter.id === 'local')
    ? [...configured, localStorage()]
    : configured.length ? configured : uploadEnabled ? [localStorage()] : []
  const logger: Logger = config.logger ?? (() => undefined)
  const lifecycle = new AbortController()
  const accessManagement = createAccessManagementAPI(database, permissions, { userFields, fieldTypes: fields, richText })
  const notificationAPI = createNotificationAPI(notifications, database?.documents.notifications,
    database ? callback => database.transaction(callback) : undefined)
  let jobs!: import('./jobs.js').JobsAPI
  const transferEnabled = orderedModules.some(module => module.id === 'content-transfer')
  const transfer = transferEnabled
    ? createContentTransferAPI(api, schema, { richText, locales: async model => effectiveModelLocales(model, await project.get()),
      validateCustomField: (field, value, path) => fields.validateValue(field.type, value, { field, path }) })
    : undefined
  const backgroundStorageAvailable = storage.some(adapter => adapter.durable === true && adapter.capabilities.publiclyReadable === false)
  const transferBackground = transfer && database?.transferArtifacts && database.jobs && backgroundStorageAvailable
    ? createContentTransferBackgroundAPI(transfer, {
      storage, artifacts: database.transferArtifacts, databaseJobs: database.jobs, jobs: () => jobs,
      authorize: (ownerId, modelId, locale, stage, operation, queryFields) => currentTransferAuthorization(
        accessManagement, api, schema, ownerId, modelId, locale, stage, operation, queryFields),
      onCleanupError: error => logger({ level: 'warn', component: 'content-transfer', event: 'artifact.cleanup.failed',
        error: error instanceof Error ? error.name : 'unknown' }),
    })
    : undefined
  const publicationScheduling = createPublicationScheduling({ api, database, accessManagement, models: schema.models, getJobs: () => jobs })
  const registeredJobs = orderedModules.flatMap(module => module.jobs ?? [])
  const contentReleases = createContentReleases({ api, database: database?.contentReleases, accessManagement, models: schema.models, getJobs: () => jobs })
  const reservedJobs = [publicationScheduling.job, contentReleases.job]
  const transferJobs = transferBackground?.jobs ?? []
  for (const reserved of [...reservedJobs, ...transferJobs]) if (registeredJobs.some(job => job.name === reserved.name)) throw new OperationError('INVALID_CONFIG', `Job name "${reserved.name}" is reserved by a native CMS feature.`)
  jobs = createJobsAPI([...registeredJobs, ...transferJobs, ...reservedJobs] as import('./jobs.js').JobDefinition[], database, lifecycle.signal, logger, async (job, status) => {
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
  const hierarchy = {
    snapshot(input: { model: string; locale?: string; stage?: 'draft' | 'published' }) {
      return requireHierarchy(database).snapshot(input)
    },
    save(input: Parameters<NonNullable<DatabaseAdapter['hierarchy']>['save']>[0] & { context?: import('./operations/types.js').OperationContext }) {
      return requireHierarchy(database).save(input)
    },
    async setMode(input: Omit<Parameters<NonNullable<DatabaseAdapter['hierarchy']>['setMode']>[0], 'locales'>) {
      const state = await database?.localization?.read()
      return requireHierarchy(database).setMode({ ...input, locales: state?.locales.map(locale => locale.code) ?? [] })
    },
    relatedIds(input: Parameters<NonNullable<DatabaseAdapter['hierarchy']>['relatedIds']>[0]) {
      return requireHierarchy(database).relatedIds(input)
    },
    createChild(input: import('./operations/types.js').CreateInput & { readonly parentId: string | null }) {
      return api.create(input)
    },
  }
  const ordering = {
    sources(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['sources']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      return requireOrdering(database).sources(input)
    },
    configureSources(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['configureSources']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      return requireOrdering(database).configureSources(input)
    },
    contexts(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['contexts']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      return requireOrdering(database).contexts(input)
    },
    async snapshot(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['snapshot']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      await assertOrderingLocale(model, input.locale)
      return requireOrdering(database).snapshot(input)
    },
    async save(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['save']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      await assertOrderingLocale(model, input.locale)
      return requireOrdering(database).save(input)
    },
    async setMode(input: Omit<Parameters<NonNullable<DatabaseAdapter['ordering']>['setMode']>[0], 'locales'>) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      await assertOrderingLocale(model, input.locale)
      const state = await database?.localization?.read()
      const locales = state ? effectiveModelLocales(model, state) : []
      return requireOrdering(database).setMode({ ...input, locales })
    },
  }
  async function assertOrderingLocale(model: CompiledSchema['models'][number], locale?: string): Promise<void> {
    if (model.localization === 'none') {
      if (locale !== undefined) throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" is not localized.`)
      return
    }
    if (!locale) throw new OperationError('INVALID_LOCALIZATION', 'Choose an eligible locale to manage this ranking.')
    const state = await database?.localization?.read()
    if (!state?.locales.some(item => item.code === locale) || !effectiveModelLocales(model, state).includes(locale)) {
      throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not available for model "${model.id}".`)
    }
  }
  return {
    config: normalized,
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
    ...(transfer ? { transfer } : {}),
    ...(transferBackground ? { transferBackground: transferBackground.api } : {}),
    content,
    search: createContentSearch(schema, database?.search, database?.localization),
    media,
    ...(redirects ? { redirects } : {}),
    notifications: notificationAPI,
    hierarchy,
    ordering,
    ...(database ? { database } : {}),
    logger,
    signal: lifecycle.signal,
    ready: () => checkReadiness(health),
    diagnostics: () => collectDiagnostics(health),
    close() {
      closing ??= (async () => {
        const started = Date.now()
        lifecycle.abort()
        try { await jobs.drain(5000); await database?.close() }
        finally { logger({ level: 'info', component: 'runtime', event: 'stopped', durationMs: Date.now() - started }) }
      })()
      return closing
    },
  }
}

function requireHierarchy(source: DatabaseAdapter | DatabaseTransaction | undefined): NonNullable<DatabaseAdapter['hierarchy']> {
  const hierarchy = source && 'hierarchy' in source ? source.hierarchy : undefined
  if (!hierarchy) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support hierarchy.')
  return hierarchy
}

function requireOrdering(source: DatabaseAdapter | DatabaseTransaction | undefined): NonNullable<DatabaseAdapter['ordering']> {
  const ordering = source && 'ordering' in source ? source.ordering : undefined
  if (!ordering) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support ordering.')
  return ordering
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

async function currentTransferAuthorization(
  access: AccessManagementAPI,
  api: LocalAPI,
  schema: CompiledSchema,
  userId: string,
  modelId: string,
  locale: string | undefined,
  stage: 'draft' | 'published',
  operation: 'import' | 'export',
  queryFields: readonly string[] = [],
): Promise<TransferAuthorization> {
  const user = await access.resolveUser(userId)
  if (!user || user.status !== 'active') throw new OperationError('TRANSFER_ACCESS_DENIED', 'The initiating user is no longer active.')
  const model = schema.models.find(candidate => candidate.id === modelId)
  if (!model) throw new OperationError('TRANSFER_ACCESS_DENIED', 'The transfer model is no longer available.')
  const context = await activeUserOperationContext(access, userId, 'content-transfer:' + operation)
  function deny(): never { throw new OperationError('TRANSFER_ACCESS_DENIED', 'Current permissions do not allow this content transfer.') }
  const has = (permission: string) => user.owner || user.permissions.includes(permission)
  const modelSegment = (id: string) => {
    let segment = id.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    if (!/^[a-z]/.test(segment)) segment = 'x-' + segment
    return segment
  }
  const allFields = (definitions: readonly CompiledSchema['models'][number]['fields'][number][]): readonly CompiledSchema['models'][number]['fields'][number][] =>
    definitions.flatMap(field => [field, ...(field.fields ? allFields(field.fields) : []),
      ...(field.blocks?.flatMap(block => allFields(block.fields)) ?? [])])
  const action = operation === 'export' ? 'read' : 'write'
  const requireBase = (needed: 'read' | 'write') => {
    if (!has('transfer:' + operation) || !has(needed === 'read' ? 'documents:read' : 'documents:write')) deny()
  }
  const requireModel = (target: CompiledSchema['models'][number], action: 'read' | 'create' | 'update') => {
    if (!has('model.' + modelSegment(target.id) + ':' + action)) deny()
  }
  const requireModelWrite = (target: CompiledSchema['models'][number]) => {
    if (!has('model.' + modelSegment(target.id) + ':create') && !has('model.' + modelSegment(target.id) + ':update')) deny()
  }
  const requireField = (target: CompiledSchema['models'][number], path: string, action: 'read' | 'write', seen = new Set<string>()) => {
    if (user.owner) return
    const field = allFields(target.fields).find(candidate => candidate.path === path)
    if (!field) deny()
    const blockId = path.match(/\{([^}]+)\}/)?.[1]
    const logicalPath = path.replace(/\{[^}]+\}/g, '').replace(/\[\]/g, '')
    const prefixes = logicalPath.split('.')
    const blockStart = path.indexOf('{')
    const splitAt = blockStart < 0 ? prefixes.length : path.slice(0, blockStart).replace(/\[\]/g, '').split('.').filter(Boolean).length
    for (let index = 0; index < prefixes.length; index++) {
      const currentPath = prefixes.slice(0, index + 1).join('.')
      const inBlock = blockId && index >= splitAt
      if (!user.owner && !user.permissions.includes(fieldPermissionId(target.id, currentPath, action, inBlock ? blockId : undefined))) deny()
    }
    if (action !== 'read' || !field.relationTo) return
    const targetModel = schema.models.find(candidate => candidate.id === field.relationTo)
    if (!targetModel) deny()
    if (seen.has(targetModel.id)) return
    seen.add(targetModel.id)
    requireModel(targetModel, 'read')
    for (const related of allFields(targetModel.fields)) {
      if (related.type === 'generated' || related.type === 'computed' || related.readOnly) continue
      requireField(targetModel, related.path, 'read', seen)
    }
  }
  requireBase(action)
  if (action === 'read') requireModel(model, 'read')
  else requireModelWrite(model)
  if (operation === 'export') for (const path of queryFields) requireField(model, path, 'read')
  return {
    context,
    assertModel(input) {
      if (input.model !== modelId || input.locale && locale && input.locale !== locale) deny()
      requireBase(input.operation === 'read' ? 'read' : 'write')
      if (input.operation === 'read') requireModel(model, 'read')
      if (input.operation === 'create') requireModel(model, 'create')
      if (input.operation === 'update') requireModel(model, 'update')
    },
    async assertDocument(input) {
      if (input.model !== modelId) deny()
      requireBase(input.operation === 'read' ? 'read' : 'write')
      requireModel(model, input.operation === 'read' ? 'read' : 'update')
      await api.assertRecordAccess({ ...input, stage: input.stage ?? stage, context })
    },
    assertFields(input) {
      if (input.model !== modelId || input.locale && locale && input.locale !== locale && operation === 'import') deny()
      requireBase(input.operation === 'read' ? 'read' : 'write')
      for (const path of input.fields) {
        const field = model.fields.find(candidate => candidate.name === path) ?? allFields(model.fields).find(candidate => candidate.path === path)
        if (!field) deny()
        const blockId = path.match(/\{([^}]+)\}/)?.[1]
        if (input.operation === 'read') {
          requireField(model, path, 'read')
          if (!user.owner && !roleHasEveryFieldGrant(model.id, [field], user.permissions, 'read', path.split('.').slice(0, -1).join('.'))) deny()
          for (const nested of allFields([field]).slice(1)) requireField(model, nested.path, 'read')
        }
        else if (!authorizeRoleFieldWrite(model.id, field, input.values?.[path], user.permissions, field.name, blockId)) deny()
      }
    },
  }
}

export { localeFlagUrl } from './schema.js'
export { commentAnchorKey } from './comments/types.js'
export type { CommentAnchor, CommentEntry, CommentIdentity, CommentPage, CommentPart, CommentScope, CommentStatus, CommentThread, CommentThreadView } from './comments/types.js'

export type { ImpactInput, ImpactResult, IntegrityIssue, IntegrityOperation, IntegrityTarget, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from './operations/integrity-types.js'
export type { Dependency } from './operations/integrity.js'

export type { LinkField } from './types.js'
export type { PermissionDefinition } from './types.js'

export { resolveDashboardI18n, resolveDashboardText } from './i18n.js'
export type { LocalizedDashboardText, TranslationMessages, DashboardI18nConfig, DashboardI18nResources } from './i18n.js'

export { publicQuerySchema } from './content/query-presets.js'
export type { PresetLibrary, PresetStore, PublicQueryField, PublicQuerySchema } from './content/query-presets.js'

export { identifier } from './identifier.js'
export type { IdentifierOptions } from './identifier.js'
export type { IdentifierField } from './types.js'

export { canReadLocalComputation } from './computation.js'

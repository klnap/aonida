import { security } from './security.js'
import { withinApp } from './runtime.js'
import { protection } from '../encryption.js'
import { asFunction, asValue } from 'awilix'
import { rateLimiter } from './rate-limit.js'
import { createModuleLifecycle } from './module-lifecycle.js'
import { createServiceContainer } from './service-container.js'
import { createTags } from '../../../modules/content/tags.js'
import { createWorkflows } from '../../../modules/workflows/runtime.js'
import { createExecutionScope } from '../execution/scope.js'
import type { TrustedActor } from '../contracts/actor.js'
import type { OperationContext } from "../../../modules/content/types.js"
import { createHierarchyAPI } from "../../../modules/taxonomy/operations.js"
import { createOrderingAPI } from "../../../modules/ordering/operations.js"
import { resolveDashboardI18n } from '../models/i18n.js'
import { validateOwnership } from "../models/module-ownership.js"
import { resolveContributions } from '../models/module-extensions.js'
import { validateConfig, validateModuleContributions, resolveModules, registerBuiltinFields, BlockRegistry, FieldRegistry, ModelRegistry, ModuleRegistry } from "../models/registry.js"
import { compileAccessUserFields, compileLogicalSchema } from "../models/schema.js"
import type { ArrayField, BlocksField, AppDefinition, Field, GroupField, Model, Module, SelectField } from "../models/types.js"
import { paginationLimits } from '../models/pagination.js'
import type { MediaAPI } from "../../../modules/media/api.js"
import type { DatabaseAdapter } from '../database/types.js'
import type { CompiledSchema } from "../models/schema.js"
import { enqueuePublicChanges, snapshotPublicContent } from '../../../modules/content/public/outbox.js'
import { createModelOperations } from '../execution/model-operations.js'
import type { LocalAPI, LocalDocument, LocalTransactionAPI } from "../../../modules/content/types.js"
import { RichTextFeatureRegistry } from "../../../modules/content/rich-text/features.js"
import { PermissionRegistry } from "../../../modules/auth/permissions.js"
import { isDocumentId } from '../models/identity.js'
import { canReadEditorialDocument } from '../../../modules/auth/authorization.js'
import { matchesRecordCondition, recordAccessContext, resolveRecordAccessRule } from "../../../modules/auth/record-access.js"
import { createPublicationScheduling } from "../../../modules/content/publication/publication-scheduling.js"
import type { PublicationScheduleAPI } from "../../../modules/content/publication/publication-scheduling.js"
import { assertCampaignReviews } from '../../../modules/editorial/release-review.js'
import { createContentReleases } from "../../../modules/content/publication/content-releases.js"
import type { ContentReleaseAPI } from "../../../modules/content/publication/content-releases.js"
import type { AccessManagementAPI } from "../../../modules/auth/access-management.js"
import { createMediaAPI, storedSourceVersion } from "../../../modules/media/api.js"
import { authorizeApplicationDocument } from '../../../modules/auth/application-documents.js'
import { searchModels } from '../models/identity.js'
import type { ApplicationSearchInput } from '../../../modules/content/search.js'
import { administrativeFields, createContentSearch } from "../../../modules/content/search.js"
import type { ContentSearchInput, ContentSearchResult } from "../../../modules/content/search.js"
import { applicationCaching, type ApplicationCache } from '../providers/cache/application.js'
import { withCachePool } from '../providers/cache/postgres.js'
import { poolBinding } from '../database/postgres/owned-pool.js'
import { transactionActive } from '../execution/scope.js'
import { cacheSettings } from '../providers/cache/coordinator.js'
import { createContentCache } from '../../../modules/content/public/cache.js'
import { createContentAPI } from "../../../modules/content/public/index.js"
import type { ContentAPI } from "../../../modules/content/public/index.js"
import { canonicalLocaleCode, effectiveModelLocales } from "../../../modules/localization/localization.js"
import { initializeProject } from "../../../modules/localization/project.js"
import { createTranslationAPI, validateTranslationConfig } from "../../../modules/localization/translation.js"
import { checkReadiness, collectDiagnostics, moduleDependencyChecks } from '../execution/health.js'
import { developmentStatus } from './development-status.js'
import type { DevelopmentDiagnosticStatus, DiagnosticCheck } from '../contracts/dashboard/diagnostics.js'
import type { Readiness, AppDiagnostics } from '../execution/health.js'
import { createTelemetry } from '../telemetry.js'
import { operationalLogger, type Logger } from '../logging.js'
import { createEmailService } from '../providers/email/index.js'
import type { EmailService } from '../providers/email/index.js'
import type { TranslationAPI } from "../../../modules/localization/translation.js"
import type { ImportExportAPI, ImportExportBackgroundAPI } from "../../../modules/content-transfer/contracts.js"
import type { ConfigurationAPI } from "../../../modules/localization/configuration.js"
import { Job } from '../../../modules/jobs/jobs.js'
import { checkKeys, unknownDeclaration } from '../declaration-checks.js'
import { createJobsAPI, createJobTransactionAPI } from "../../../modules/jobs/jobs-runtime.js"
import { createRedirectAPI, persistPublicationRedirects, validateRedirectConfiguration } from "../../../modules/redirects/redirects.js"
import type { RedirectAPI } from "../../../modules/redirects/redirects.js"
import type { NotificationResource as DeliveryResource } from '../../../modules/notifications/types.js'
import { NotificationRegistry, createNotificationAPI } from "../../../modules/notifications/registry.js"
import { canDeliverCommentEmail, channelJob, createNotificationEmailDelivery, createNotificationEmailJob } from "../../../modules/notifications/email-delivery.js"
import type { NotificationAPI } from "../../../modules/notifications/registry.js"
import { nativeModules } from './native-modules.js'
import { referenceIndexFingerprint } from '../../../modules/content/integrity.js'
import { mayReference } from '../../../modules/content/references.js'
export type { AppConfiguration, ConfigurationAPI, ConfigurationApplyResult, ConfigurationBlocker, ConfigurationChange, ConfigurationLocale, ConfigurationPlan, ConfigurationTarget, ConfigurationUnchanged } from "../../../modules/localization/configuration.js"
export type { TranslationAdapter, TranslationAPI, TranslationConfig, TranslationFieldResult, TranslationLimits, TranslationProvider, TranslationRequest, TranslationResult, TranslationSkipReason, TranslationStatus, TranslationSuggestion, TranslationTarget, TranslationUnit } from "../../../modules/localization/translation.js"
export { deterministicTranslationProvider } from "../../../modules/localization/providers/translation-providers.js"
export { actorFor } from '../contracts/actor.js'
export { andRecordAccess, matchesRecordCondition, mergeRecordPatch, orRecordAccess, recordAccessContext, resolveRecordAccessRule } from "../../../modules/auth/record-access.js"
export type { ModelRecordAccess, RecordAccessContext, RecordAccessOperation, RecordAccessResult, RecordAccessRule, RecordAccessUser } from "../../../modules/auth/record-access.js"
export type { DelegatedActor, HumanActor, MachineActor, RestrictedActor, TrustedActor } from '../contracts/actor.js'
export { authorizeAccess, authorizeHumanPermissions, isPermission, permissions } from "../../../modules/auth/authorization.js"
export type { AccessContext, AccessDecision, AccessRule, MachineAccess, Permission, PublishableFieldGrant, PublishableModelGrant, PublishableOperation, SecretFieldGrant } from "../../../modules/auth/authorization.js"
export { PermissionRegistry, authorizeModuleAccess, corePermissions, fieldPermissionId, authorizeRoleFieldWrite, roleHasEveryFieldGrant } from "../../../modules/auth/permissions.js"
export type { AccessManagementAPI, AccessManagementOptions, EffectiveUserAccess } from "../../../modules/auth/access-management.js"
export type { ActiveAccessUser } from '../database/types.js'
export { consoleEmailAdapter, createEmailService } from '../providers/email/index.js'
export type { EmailAdapter, EmailAdapterResult, EmailAddress, EmailAttachment, EmailConfig, EmailInput, EmailMessage, EmailService, EmailTemplateContent } from '../providers/email/index.js'
export { managementOperations, matchManagementOperation } from "../contracts/management/management-operations.js"
export type { ManagementOperation } from "../contracts/management/management-operations.js"
export { createHealthHandler } from '../execution/health.js'
export type { DiagnosticCheck, DiagnosticStatus, Readiness, AppDiagnostics } from '../execution/health.js'
export { jsonLogger } from '../logging.js'
export type { LogEntry, Logger } from '../logging.js'
import { OperationError, isOperationError } from "../errors.js"
import type { ProjectAPI } from "../../../modules/localization/localization.js"

export { ContentError, CONTENT_QUERY_LIMITS } from "../../../modules/content/public/types.js"
export { orderingChangedEvent } from "../../../modules/content/public/outbox.js"
export type { ContentAPI } from "../../../modules/content/public/index.js"
export type { ContentDraftGrant, ContentErrorCode, ContentExecutionContext, ContentOperation, ContentPagination, ContentQueryRequest, ContentSelect, ContentSubquery, ContentWhere } from "../../../modules/content/public/types.js"
export type { ContentAPIOptions, ContentFieldAccess, ContentFilterOperator, ContentMediaField } from "../../../modules/content/public/types.js"

export type { ContentSearchInput, ContentSearchResult, ContentSearchHit, ModelSearch, SearchGrant, SearchWeight } from "../../../modules/content/search.js"
export { searchFilename } from "../../../modules/content/search.js"

export { validateValue as validateContentFieldValue } from "../../../modules/content/validation.js"
export { Job, JobError } from "../../../modules/jobs/jobs.js"
export type { JobAttempt, JobDefinition, JobEnqueueOptions, JobExecution, JobHandlerContext, JobInputSchema, JobProgress, JobRecurrence, JobSchedule, JobScheduleInput, JobTransactionAPI, JobsAPI, JobStatus } from "../../../modules/jobs/jobs.js"
export type { PublicationSchedule, PublicationScheduleAPI, PublicationScheduleInput } from "../../../modules/content/publication/publication-scheduling.js"
export type { PublicationScheduleStatus } from '../database/types.js'
export type { ContentRelease, ContentReleaseAPI, ContentReleaseInput } from "../../../modules/content/publication/content-releases.js"
export type { ContentReleaseExecutionRecord, ContentReleaseStatus, StoredContentRelease, StoredContentReleaseEntry } from '../database/types.js'
export type { AddressField, AdminTabConfig, AlignmentField, AssetUsageField, BigIntegerField, Block, BlockIcon, ButtonGroupField, CardSelectField, CheckboxField, CheckboxGroupField, CodeField, ColorField, Collection, CollectionColumnConfig, AppDefinition, ComputationExpression, ComputationResultType, ComputedField, CountryField, CurrencyField, DateField, DateRangeField, DateTimeRangeField, DecimalField, DecimalRangeField, DictionaryField, DurationField, DynamicOptionsSource, EmailField, ExactRoundingMode, ExternalReferenceField, Field, FieldAdminConfig, FieldTypeDefinition, FieldValueValidationContext, GeolocationField, IconField, IntegerField, JsonValue, LanguageField, LifecycleOperation, LocalizationMode, LocaleField, LocaleMetadata, MarkdownField, ModelAdminConfig, MoneyField, MultiSelectField, NumberField, NumberRangeField, OptionField, PercentageField, PolymorphicRelationshipField, PrimitiveListField, PublicationCompleteness, RelationshipFilter, LogicalDataType, MediaFramingField, Model, ModelExtension, Module, ModuleSetupContext, OperationHook, OperationHookContext, OperationHookRegistration, OperationName, PublicContentChange, PublicContentChangeHook, QualityFinding, QualityRule, QualityRuleContext, RadioGroupField, RatingField, RichTextFeatureDefinition, RichTextField, SearchableFieldContribution, SelectField, SelectOption, SegmentedControlField, SliderField, Singleton, SlugField, TagsField, TableColumnField, TableColumnType, TableField, TelephoneField, TimeField, TimeRangeField, TimezoneField, URLField, UnionField, UserReferenceField, UploadOptions } from "../models/types.js"
export type { MediaAPI, MediaReconcileReport, MediaStorageMigrationEntry, MediaStorageMigrationInput, MediaStorageMigrationResult, MediaUploadInput } from "../../../modules/media/api.js"
export { addDecimals, compareDecimals, normalizeBigInteger, normalizeDecimal } from "../models/exact-number.js"
export type { FieldIssue, FieldValidation, OperationErrorOptions, OperationErrorReason, OperationMessage, OperationParameter, OperationParameters } from "../errors.js"
export { OperationError } from "../errors.js"
/** @deprecated Use OperationError. */
export { createArrayItemId, createBlockInstanceId, createDocumentId, createLocalizedDocumentId, createOperationId, createOperationRecordId, createRevisionId, createTableColumnId, createTableRowId, isDocumentId } from "../models/identity.js"
export { hierarchySegment } from "../../../modules/taxonomy/hierarchy.js"
export { compareRanks, rankBetween, rebalanceRanks, ORDERABLE_RANK_GAP, ORDERABLE_RANK_MIN, ORDERABLE_RANK_MAX, ORDERABLE_RANK_MAX_DIGITS } from "../../../modules/ordering/orderable.js"
export type { ArrayItemId, BlockInstanceId, DocumentId, LocalizedDocumentId, OperationId, OperationRecordId, RevisionId, TableColumnId, TableRowId } from "../models/identity.js"
export { FieldRegistry, ModelRegistry, ModuleRegistry }
export { BlockRegistry }
export { compileLogicalSchema }
export type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from "../models/schema.js"
export type { DatabaseAdapter, DatabaseAdapterConfig, DatabaseCapabilities, DatabaseConnectionContext, DatabaseFindResult, DatabaseOperations, DatabasePredicate, DatabasePredicateCondition, DatabasePredicateGroup, DatabaseSort, DatabaseTransaction, DatabaseValue, DocumentData, DocumentReference, LocalizedDocumentReference, QueryOperator, StoredDocument, StoredDocumentResult, StoredLocalizedDocument, StoredTranslationCount, StoredTranslationDetails, PublicationScheduleDatabaseOperations, StoredPublicationSchedule } from '../database/types.js'
export type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput, RedirectScopeInput, RedirectScopeRecord } from '../database/types.js'
export { normalizeRedirectSourcePath, normalizeRelativeRedirectPath, redirectRequestKey, MAX_REDIRECT_CHAIN_HOPS } from "../../../modules/redirects/redirects.js"
export type { RedirectAPI, RedirectResolveResult, RedirectScopeAPI } from "../../../modules/redirects/redirects.js"
export type { RedirectPathOptions, RedirectModelPathOptions, RedirectsConfiguration } from "../../../modules/redirects/redirects.js"
export { Notification } from "../../../modules/notifications/index.js"
export type { NotificationAPI } from "../../../modules/notifications/index.js"
export type { NotificationChannel, NotificationDefinition, NotificationPage, NotificationPreference, NotificationQuery, NotificationRecord, NotificationResource, NotificationSendInput, NotificationTypeInfo } from "../../../modules/notifications/index.js"
export type { HierarchyDatabaseOperations, HierarchyMode, HierarchyNode, HierarchyPlacement, HierarchySnapshot } from '../database/types.js'
export type { OrderingContext, OrderingDatabaseOperations, OrderingIdentity, OrderingItem, OrderingSnapshot, OrderingSource, OrderingSourcesSnapshot } from '../database/types.js'
export type { ContentLocale, LocalizationDatabaseOperations, ModelLocalePolicy, PersistedModelLocaleSelection, ProjectLocalizationState } from '../database/types.js'
export { canonicalLocaleCode, defaultLocaleLabel, effectiveModelLocales, inferDirection, modelLocalePolicy, prepareContentLocale } from "../../../modules/localization/localization.js"
export type { ContentLocaleInput, ModelLocalePolicyEntry, ModelLocalePolicyResult, ProjectAPI } from "../../../modules/localization/localization.js"
export type { ActivityFindResult, ActivityQueryInput, ActivityRecord, CreateInput, CreateLocaleInput, DeleteLocaleInput, FieldCondition, FindByIdInput, FindInput, FindResult, LifecycleInput, LifecycleLocaleMetadata, LifecycleMetadata, LifecycleStatus, LocalAPI, LocalDocument, LocalTransactionAPI, OperationContext, PublishAllInput, PublishAllResult, RecordAccessCheckInput, RecordActivityInput, RestoreRevisionInput, RevisionCheckpoint, RevisionReference, RevisionDocument, RevisionFindResult, RevisionQueryInput, SingletonUpdateInput, LocalizationWorkspace, LocalizationVariant, TranslationReviewState, TranslationReviewInput, TranslationFilter, TranslationCounts, TranslationDetails, UpdateInput, Where } from "../../../modules/content/types.js"
export { diffContent } from "../../../modules/content/diff.js"
export type { ContentChange, ContentDiff, DiffPathSegment, DiffValue } from "../../../modules/content/diff.js"
export type { ImportExportAPI, ImportExportBackgroundAPI, ImportExportDocument, ImportExportFile, ImportItemResult, ImportOptions, ImportResult, ImportExportAuthorization, ExportInput, ImportExportFormat, ImportExportIssue, ImportExportLimits, ImportExportInspection, ImportFieldMapping, ImportMode, ImportValidationResult } from "../../../modules/content-transfer/contracts.js"
export { RichTextFeatureRegistry } from "../../../modules/content/rich-text/features.js"
export type { StorageAdapter, StorageCapabilities, StorageGetInput, StorageMultipartOperations, StorageMultipartPart, StorageObjectBody, StorageObjectMetadata, StorageProvider, StoragePutInput } from '../providers/storage/types.js'
export { mediaCropStyle, normalizeMediaFraming, resolveMediaCrop } from "../../../modules/media/framing.js"
export type { MediaCrop, MediaFocalPoint, MediaFraming } from "../../../modules/media/framing.js"

interface AppExecution {
  readonly worker?: Readonly<{ type: 'worker'; id: string; initiatedBy?: string }>
  readonly operation?: string
  readonly view?: import('./instance.js').App
  readonly request?: Request
  readonly tagTransaction?: LocalAPI['transaction']
  readonly locale?: string
  readonly workflow?: true
  readonly signal?: AbortSignal
  readonly context: OperationContext
  readonly actor?: TrustedActor
  readonly transaction?: LocalTransactionAPI
  readonly operationDatabase?: import('../database/types.js').DatabaseTransaction
  readonly receipts?: import('../database/types.js').DatabaseTransaction['receipts']
  readonly outbox?: import('../../../modules/content/public/outbox.js').TransactionalOutbox
  readonly isActive?: () => boolean
}

export interface AppServices {
  readonly protection: import('../encryption.js').Protection | undefined
  readonly staticJSON?: ReturnType<typeof createContentCache>['staticJSON']
  readonly cache: ApplicationCache
  readonly moduleLifecycle: ReturnType<typeof createModuleLifecycle>
  /** @internal Execution shared by managed operations, HTTP adapters and the background runner. */
  readonly fieldRuntime: () => import('../models/validation.js').ValidationRuntime | undefined
  readonly execution: ReturnType<typeof createExecutionScope<AppExecution>>
  readonly content: ContentAPI
  search(input: ContentSearchInput): Promise<ContentSearchResult>
  authorizedSearch(input: ApplicationSearchInput, options?: Pick<ContentSearchInput, 'scope' | 'allLocales'>): Promise<ContentSearchResult>
  readonly config: AppDefinition
  readonly fields: FieldRegistry
  readonly models: ModelRegistry
  readonly modules: ModuleRegistry
  /** Canonical capability metadata contributed by Framework and registered modules. */
  readonly permissions: PermissionRegistry
  readonly accessManagement: AccessManagementAPI
  /** Provider-independent service for direct transactional messages. */
  readonly email: EmailService
  readonly blocks: BlockRegistry
  readonly schema: CompiledSchema
  readonly richText: RichTextFeatureRegistry
  readonly database?: DatabaseAdapter
  readonly tags: ReturnType<typeof createTags>
  readonly hierarchy: {
    snapshot(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly context?: import('../../../modules/content/types.js').OperationContext }): Promise<import('../database/types.js').HierarchySnapshot>
    save(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly placements?: readonly import('../database/types.js').HierarchyPlacement[]; readonly icon?: { readonly id: string; readonly value: string | null }; readonly context?: import("../../../modules/content/types.js").OperationContext }): Promise<import('../database/types.js').HierarchySnapshot>
    setMode(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly mode: import('../database/types.js').HierarchyMode; readonly referenceLocale?: string; readonly context?: import("../../../modules/content/types.js").OperationContext }): Promise<import('../database/types.js').HierarchySnapshot>
    relatedIds(input: { readonly model: string; readonly id: string; readonly locale?: string; readonly sourceLocale?: string; readonly stage?: 'draft' | 'published'; readonly scope: 'direct' | 'subtree'; readonly sourceModel: string; readonly field: string }): Promise<readonly string[]>
    createChild(input: import("../../../modules/content/types.js").CreateInput & { readonly parentId: string | null }): Promise<LocalDocument>
  }
  readonly ordering: {
    sources(input: { readonly model: string }): Promise<import('../database/types.js').OrderingSourcesSnapshot>
    configureSources(input: { readonly model: string; readonly enabled: readonly string[]; readonly globalEnabled: boolean; readonly expectedVersion: number }): Promise<import('../database/types.js').OrderingSourcesSnapshot>
    contexts(input: import('../database/types.js').OrderingIdentity & { readonly search?: string; readonly offset: number; readonly limit: number }): Promise<{ readonly contexts: readonly import('../database/types.js').OrderingContext[]; readonly total: number }>
    snapshot(input: import('../database/types.js').OrderingIdentity & { readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly search?: string; readonly offset: number; readonly limit: number }): Promise<import('../database/types.js').OrderingSnapshot>
    save(input: import('../database/types.js').OrderingIdentity & { readonly locale?: string; readonly expectedVersion: number; readonly placements: readonly { readonly id: string; readonly beforeId?: string; readonly afterId?: string }[] }): Promise<import('../database/types.js').OrderingSnapshot>
    setMode(input: import('../database/types.js').OrderingIdentity & { readonly locale?: string; readonly mode: import('../database/types.js').HierarchyMode; readonly expectedVersion: number; readonly referenceLocale?: string }): Promise<import('../database/types.js').OrderingSnapshot>
  }
  readonly project: ProjectAPI & ConfigurationAPI
  readonly translation: TranslationAPI
  readonly workflowRuntime: ReturnType<typeof createWorkflows>
  readonly jobs: import("../../../modules/jobs/jobs.js").JobsAPI
  readonly publicationSchedules: PublicationScheduleAPI
  readonly contentReleases: ContentReleaseAPI
  /** Available only when the optional `content-transfer` module is registered. Bounded synchronous transfer service. */
  readonly importExport?: ImportExportAPI
  /** Available when native Jobs, artifact persistence and explicitly private durable storage are configured. */
  readonly importExportBackground?: ImportExportBackgroundAPI
  readonly readDocuments: LocalAPI['transaction']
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
  diagnostics(): Promise<AppDiagnostics & { telemetry?: ReturnType<ReturnType<typeof createTelemetry>['stats']>; cache?: import('../../../modules/content/public/cache.js').ContentCacheStats }>
  /**
   * Stops new outbox work, then closes the database connections this app opened. Safe to call more than once.
   * In-flight deliveries are left leased and are recovered by the lease expiry, so their outcomes stay uncertain, never lost.
   * The app installs no process signal handlers; the hosting application decides when to call it.
   */
  close(): Promise<void>
}

function compileAppDefinition(config: Omit<AppDefinition, 'database'>) {
  validateConfig(config)
  const encryption = config.encryption === undefined ? undefined : protection(config.encryption)
  if (config.providers?.cache !== undefined) cacheSettings(config.providers.cache)
  validateTranslationConfig(config.providers?.translation, config.translation)
  if (config.extensions !== undefined && !Array.isArray(config.extensions))
    throw new OperationError('INVALID_CONFIG', 'Config.extensions must be an array.')
  const orderedModules = resolveContributions(resolveModules([...nativeModules, ...config.modules ?? []].sort((a, b) =>
    a?.name < b?.name ? -1 : a?.name > b?.name ? 1 : 0)), config.extensions?.filter(item => item?.kind === 'module') ?? [])
  // Validate named operation contributions before opening database connections.
  if (!encryption?.stableIndex && orderedModules.some(module => module.operations?.some(op => op.idempotent)))
    throw new OperationError('INVALID_CONFIG', 'Idempotent operations require encryption with stable index material.')
  const moduleRegistry = new ModuleRegistry(orderedModules, config.modules?.filter(module => module.enabled === false))
  const jobNames = new Set<string>()
  for (const job of orderedModules.flatMap(module => module.jobs ?? [])) {
    checkKeys(job, job?.name ?? 'job', { name: true, input: true, result: true, maxAttempts: true, manualRetry: true,
      timeoutMs: true, dashboard: true, authorize: true, run: true })
    try { Job(job) }
    catch (cause) { throw new OperationError('INVALID_CONFIG', 'Invalid background job declaration.', { cause }) }
    if (jobNames.has(job.name)) throw new OperationError('INVALID_CONFIG', `Duplicate job definition "${job.name}".`)
    jobNames.add(job.name)
  }
  // Validate serializable Dashboard resources before opening the database.
  resolveDashboardI18n(config.dashboard?.i18n, orderedModules)
  const fields = new FieldRegistry()
  registerBuiltinFields(fields)
  for (const module of orderedModules) for (const field of module.fields ?? []) fields.register(field, `module "${module.name}"`, module.name)
  const blocks = new BlockRegistry()
  for (const module of orderedModules) for (const block of module.blocks ?? []) blocks.register(block, module.name, fields)
  const richText = new RichTextFeatureRegistry(orderedModules)
  const notifications = new NotificationRegistry(orderedModules.flatMap(module =>
    (module.notifications ?? []).map(definition => ({ ...definition, owner: module.name }))),
    orderedModules.flatMap(module => (module.notificationChannels ?? []).map(channel => ({ owner: module.name, channel }))),
    orderedModules.flatMap(module => (module.notificationOverrides ?? []).map(override => ({ source: module.name, override }))))
  const models = new ModelRegistry(config.models, orderedModules, fields, config)
  const permissions = new security.rbac.catalog(orderedModules, models.getAll())
  const events = new Set(orderedModules.flatMap(module => module.events ?? []))
  for (const workflow of orderedModules.flatMap(module => module.workflows ?? [])) {
    if (workflow.signals?.some(signal => !events.has(signal.event)) ||
      workflow.system?.event && !events.has(workflow.system.event))
      throw new OperationError('INVALID_CONFIG', 'Register every durable workflow event in this App.')
    if (workflow.system?.access.permissions.some(permission => !permissions.has(permission) || permissions.get(permission)?.protected))
      throw new OperationError('INVALID_CONFIG', 'Workflow system grants require registered, unprotected permissions.')
  }
  for (const operation of orderedModules.flatMap(module => [...module.operations ?? [], ...module.workflows ?? []])) {
    const required = [operation.access.permission, ...(operation.access.additionalPermissions ?? [])].filter(permission => permission !== 'human')
    for (const permission of required) if (!permissions.has(permission)) {
      const key = permission === operation.access.permission ? 'permission' : 'additionalPermissions'
      unknownDeclaration('INVALID_CONFIG', `Application operation "${operation.name}" requires unregistered permission "${permission}".`,
        `operations.${operation.name}.access.${key}`, permission, permissions.all().map(entry => entry.id))
    }
  }
  validateOwnership(orderedModules, id => permissions.ownerOf(id))
  validateModuleContributions(orderedModules, models)
  const schema = compileLogicalSchema({ ...config, modules: orderedModules, inactiveModules: config.modules?.filter(module => module.enabled === false) ?? [] }, models, fields, blocks, richText.featureNames.filter(name => name !== 'table' && name !== 'taskList'))
  const protectedModels = [...schema.models, ...schema.retainedModels ?? []].filter(model => model.encryptedPaths)
  if (protectedModels.length) {
    if (!encryption) throw new OperationError('INVALID_CONFIG', 'Encrypted fields require Config.encryption.')
    const indexed = (field: import('../models/schema.js').CompiledField): boolean =>
      Boolean(field.exact || field.fields?.some(indexed))
    for (const model of protectedModels)
      Object.assign(model, { indexKeyId: encryption.indexId })
    if (!encryption.stableIndex && protectedModels.some(model => model.publishing || model.fields.some(indexed)))
      throw new OperationError('INVALID_CONFIG', 'Supply a stable encryption.indexKey for rotation with indexes or drafts.')
  }
  for (const module of orderedModules) if (module.redirects !== undefined) {
    if (module.name !== 'redirects') throw new OperationError('INVALID_CONFIG', 'Redirects configuration must belong to the "redirects" module.')
    validateRedirectConfiguration(module.redirects, new Map(schema.models.map(model => [model.id, model])))
  }
  if (orderedModules.some(module => module.initializeImportExport && module.name !== 'content-transfer')) {
    throw new OperationError('INVALID_CONFIG', 'Import/export implementations must belong to the "content-transfer" module.')
  }
  const userFields = compileAccessUserFields(config.accessManagement?.userFields ?? [], fields, blocks)
  return { encryption, orderedModules, moduleRegistry, permissions, fields, blocks, richText, models, schema, userFields, notifications }
}

export function searchRequested(config: Pick<AppDefinition, 'models' | 'modules'>) {
  return config.models.some(model => Boolean(model.search)) ||
    Boolean(config.modules?.some(module => module.enabled !== false &&
      (module.searchableFields?.length || module.models?.some(model => Boolean(model.search)))))
}

export function referenceIndexProbe(schema: CompiledSchema, database: DatabaseAdapter | undefined) {
  const sources = schema.models.filter(source => schema.models.some(target => mayReference(source.fields, target.id)))
  return async () => {
    if (!sources.length) return { status: 'disabled' } as const
    const integrity = database?.documents.integrity
    if (!integrity) return { status: 'unavailable' } as const
    for (const model of sources) {
      if (!await integrity.referenceIndexReady(model.id, referenceIndexFingerprint(model)))
        return { status: 'degraded', model: model.id } as const
    }
    return { status: 'healthy' } as const
  }
}

export function compileAppSchema(config: Omit<AppDefinition, 'database'>): CompiledSchema {
  return compileAppDefinition(config).schema
}

export async function createAppServices(config: AppDefinition, getApp?: () => import('./instance.js').App, projectRoot?: string, developmentChecks: readonly DiagnosticCheck[] = []): Promise<AppServices> {
  const root = createServiceContainer()
  const telemetry = config.telemetry && createTelemetry(config.telemetry)
  const log = operationalLogger(telemetry ? entry => {
    telemetry.record(entry)
    return config.logger?.(entry)
  } : config.logger)
  let email: EmailService | undefined
  let database: DatabaseAdapter | undefined
  try {
    const compiled = compileAppDefinition(config)
    const execution = createExecutionScope<AppExecution>(getApp
      ? (scope, work) => withinApp(getApp(), work, scope.view, scope.isActive)
      : undefined)
    email = createEmailService(config.providers?.email, entry => {
      const correlationId = execution.current()?.context.correlationId
      log(correlationId ? { ...entry, correlationId } : entry)
    })
    database = config.database ? await config.database.initialize(compiled.schema, compiled.encryption) : undefined
    return await assembleAppServices(root, config, compiled, email, database, execution, log, telemetry, getApp, projectRoot, developmentChecks)
  } catch (error) {
    const cleanup = await Promise.allSettled([
      root.dispose(),
      ...(database ? [database.close()] : []),
      closeConfiguredProviders(config, log),
    ])
    for (const result of cleanup) if (result.status === 'rejected') {
      log({ level: 'error', component: 'runtime', event: 'provider.cleanup.failed', code: 'PROVIDER_CLEANUP_FAILED' })
    }
    await telemetry?.close()
    throw error
  }
}

/** Close only configured provider instances owned by this runtime, once each. */
async function closeConfiguredProviders(config: AppDefinition, logger?: Logger): Promise<void> {
  const configuredEmail = config.providers?.email
  const email = configuredEmail && typeof configuredEmail === 'object'
    ? 'send' in configuredEmail ? configuredEmail : configuredEmail.adapter
    : undefined
  const candidates: unknown[] = [email, ...Object.values(config.providers?.storage ?? {}), config.providers?.translation,
    config.media?.serverProcessor]
  const seen = new Set<object>()
  const pending: Promise<void>[] = []
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || seen.has(candidate)) continue
    seen.add(candidate)
    const close = (candidate as { close?: unknown }).close
    if (typeof close !== 'function') continue
    const identity = 'id' in candidate && typeof candidate.id === 'string' ? candidate.id
      : 'name' in candidate && typeof candidate.name === 'string' ? candidate.name : 'configured'
    pending.push(Promise.resolve().then(() => Reflect.apply(close, candidate, [])).catch(error => {
      logger?.({ level: 'error', component: 'providers', event: 'provider.close.failed', provider: identity,
        error: error instanceof Error ? error.name : 'unknown' })
      throw new Error(`Provider "${identity}" failed to close.`)
    }))
  }
  const results = await Promise.allSettled(pending)
  if (results.some(result => result.status === 'rejected')) throw new Error('One or more providers failed to close.')
}

async function assembleAppServices(root: ReturnType<typeof createServiceContainer>, config: AppDefinition, compiled: ReturnType<typeof compileAppDefinition>, email: EmailService, database: DatabaseAdapter | undefined, execution: AppServices['execution'], log: Logger, telemetry: ReturnType<typeof createTelemetry> | undefined, getApp?: () => import('./instance.js').App, projectRoot?: string, developmentChecks: readonly DiagnosticCheck[] = []): Promise<AppServices> {
  const { orderedModules, permissions, fields, blocks, richText, models, schema, userFields, notifications } = compiled
  const project = await initializeProject(database, schema, config)
  const redirectsModule = orderedModules.find(module => module.name === 'redirects')
  const redirectsEnabled = redirectsModule?.redirects !== undefined
  const logger = operationalLogger(log, () => execution.current()?.context.correlationId)
  const provider = config.providers?.cache && await withCachePool(config.providers.cache, poolBinding(database))
  const services = root.register({
    database: asValue(database),
    schema: asValue(schema),
    cache: asFunction(() => provider && createContentCache(provider, schema, compiled.encryption, telemetry ? logger : undefined))
      .singleton().disposer(cache => cache?.close()),
    ordering: asFunction(({ database, schema }) => createOrderingAPI(database, schema)).singleton(),
  })
  const cache = services.cradle.cache
  const scopes = cache ?? applicationCaching()
  const restricted = () => execution.entered() || transactionActive()
  const moduleLifecycle = createModuleLifecycle(root, config.modules?.filter(module => module.enabled === false).map(module => module.name),
    owner => scopes.scope('module:' + owner, restricted), owner => rateLimiter(database, config.encryption?.namespace, 'module:' + owner))
  const runOwned = <T>(owner: string, work: () => T, signal?: AbortSignal) =>
    getApp ? withinApp(getApp(), work, moduleLifecycle.view(owner), signal && (() => !signal.aborted)) : work()
  const contentOptions = { ...config.contentAPI, pagination: paginationLimits(config.pagination) }
  const content = createContentAPI(schema, database?.content, contentOptions, richText.definitions, database?.localization, database?.redirects, redirectsEnabled, cache, telemetry ? logger : undefined)
  const redirects = database ? createRedirectAPI(database, redirectsEnabled, redirectsModule?.redirects, contentOptions) : undefined

  const fieldRuntime: AppServices['fieldRuntime'] = () => {
    const current = execution.current()
    if (!current) return
    const ownerFor = (model: string, field?: string) => {
      const rootName = field?.split(/[.[]/)[0]
      if (config.extensions?.some(extension => extension.kind === 'model' && extension.model === model &&
        extension.fields.some(item => item.name === rootName))) return
      return orderedModules.find(module => module.extensions?.some(extension =>
        extension.model === model && extension.fields.some(item => item.name === rootName))) ??
        orderedModules.find(module => module.models?.some(item => item.id === model))
    }
    return {
      actor: current.context.actor, signal: current.signal,
      modulesFor(model, field) {
        if (!getApp || current.isActive?.() === false || field?.includes('{')) return
        const owner = ownerFor(model, field)
        return owner ? moduleLifecycle.view(owner.name).modules : getApp().modules
      },
      runFor(model, field, work) {
        const owner = ownerFor(model, field)
        return owner ? runOwned(owner.name, work) : work()
      },
    }
  }
  const hookJobs = orderedModules.flatMap(module => module.jobs ?? [])
  const { api, withTransaction, readDocuments } = createModelOperations(schema, orderedModules, database, richText, async (model, id) => {
    await root.resolve<ReturnType<typeof createMediaAPI>>('mediaRuntime').cleanup(model, id)
  }, fields, {
    options: contentOptions,
    storedSourceVersion: (provider, key) => storedSourceVersion(storage, provider, key),
    ...(telemetry && { trace: logger }),
    hookJobs: (store, after) => createJobTransactionAPI(hookJobs, store, executionId => {
      after.push(async () => logger({ level: 'info', component: 'jobs', event: 'enqueued', executionId }))
    }),
    snapshot: (db, model, id) => snapshotPublicContent(db, schema, model, id, contentOptions, richText.definitions, async () => {
      const registry = await db.localization?.read()
      if (!registry?.initialized || !registry.defaultLocale) {
        throw new OperationError('PROJECT_NOT_INITIALIZED', 'Project localization must be initialized before publishing public localized content.')
      }
      return effectiveModelLocales(model, registry)
    }),
    enqueue: enqueuePublicChanges,
    persistRedirects: (db, model, transitions) => persistPublicationRedirects(redirectsModule?.redirects, db, model, transitions),
  }, email, getApp ? moduleLifecycle.view : undefined, fieldRuntime, runOwned)
  const search = createContentSearch(schema, database?.search, database?.localization, contentOptions)
  const authorizedSearch: AppServices['authorizedSearch'] = async (input, options) => {
    const current = execution.current()
    const actor = current?.actor
    if (!actor || current.transaction) throw new OperationError('RECORD_ACCESS_DENIED', 'Search requires an authenticated actor outside a document transaction.')
    if (actor.type === 'user' && !actor.superAdmin && !actor.permissions.includes('documents:read'))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Document search requires read access.')
    const models = searchModels(input, 512)
    if (models === null || models?.some(name => !schema.models.some(model => model.id === name)))
      throw new OperationError('QUERY_VALIDATION_ERROR', 'Select registered models for search.')
    const stage = input.stage ?? 'draft'
    const grants = schema.models.flatMap(model => {
      if (!model.adminSearch || (models && !models.includes(model.id))) return []
      const privileged = actor.type === 'user' && actor.superAdmin
      // Per-document predicates require the native candidate relation supplied by find.
      if (!privileged && (model.access?.read !== undefined || model.upload || model.singleton)) return []
      if (!privileged) {
        try {
          authorizeApplicationDocument('find', { model: model.id, stage, allLocales: options?.allLocales,
            ...(model.localization !== 'none' && input.locale ? { locale: input.locale } : {}) }, actor, schema.models)
        } catch (error) {
          if (isOperationError(error) && error.code === 'RECORD_ACCESS_DENIED') return []
          throw error
        }
      }
      const fields = administrativeFields(model, schema.models, current.context)
      return [{ model: model.id, fields, ids: 'all' as const, matchIdentity: true }]
    })
    return search({ query: input.query, stage, ...options, visibility: { grants, ...(current.context.actor && { actor: current.context.actor }), ...(current.context.authorization && { authorization: current.context.authorization }) },
      ...(input.locale !== undefined ? { locale: input.locale } : {}), ...(input.pagination !== undefined ? { pagination: input.pagination } : {}),
      ...(input.signal ? { signal: input.signal } : {}) })
  }
  const normalized: AppDefinition = {
    ...(config.presentation && { presentation: structuredClone(config.presentation) }),
    pagination: contentOptions.pagination,
    ...(config.extensions && { extensions: config.extensions }),
    ...(config.defaults && { defaults: structuredClone(config.defaults) }),
    models: config.models.map(copyModel),
    ...(config.dashboard ? { dashboard: structuredClone(config.dashboard) } : {}),
    ...(config.accessManagement ? { accessManagement: { userFields: structuredClone(config.accessManagement.userFields ?? []) } } : {}),
    ...(schema.translationDrift ? { translationDrift: schema.translationDrift } : {}),
    modules: orderedModules.map(copyModule),
    ...(config.database ? { database: config.database } : {}),
    ...(config.providers ? { providers: { ...config.providers, ...(config.providers.storage ? { storage: { ...config.providers.storage } } : {}) } } : {}),
    ...(config.media ? { media: { ...config.media } } : {}),
    ...(config.translation ? { translation: { ...config.translation } } : {}),
  }
  const storage = normalized.providers?.storage ?? {}
  const artifactStorage = storage.private
  const lifecycle = new AbortController()
  const accessManagement = security.rbac.open(database, permissions, { logger, userFields, fieldTypes: fields, richText })
  const notificationEmailDelivery = email.deliveryAvailable && database?.jobs && database.documents.notifications
    ? createNotificationEmailDelivery() : undefined
  const notificationStore = database?.documents.notifications
  const resolveRecipient = async (userId: string, category: string, resource: DeliveryResource | null) => {
    if (!database || !notificationStore) return null
    let profile
    try { profile = await accessManagement.getOwnProfile(userId) }
    catch (error) {
      if (error instanceof OperationError && error.code === 'OPERATION_NOT_FOUND') return null
      throw error
    }
    if (!profile) return null
    if (resource) {
      const { kind, id, stage } = resource
      const model = schema.models.find(item => item.id === resource.model)
      // Other resource kinds need their own visibility check before rendering.
      if ((kind !== 'document' && kind !== 'document.comment') || !model || !isDocumentId(id) || (stage !== 'draft' && stage !== 'published') ||
          (stage === 'published' && !model.publishing)) return null
      const context = await accessManagement.operationContext(userId, crypto.randomUUID())
      if (!context.authorization) return null
      const actor = { type: 'user' as const, id: 'user:' + userId, name: profile.name, email: profile.email, ...context.authorization }
      if (!canReadEditorialDocument(actor, model, stage)) return null
      if (kind === 'document.comment' && !await canDeliverCommentEmail(database.documents.comments, actor, model, resource)) return null
      const state = await project.get()
      const locale = model.localization === 'none' ? undefined : resource.locale ?? state.defaultLocale
      if (model.localization === 'none' ? resource.locale !== undefined : !locale || !effectiveModelLocales(model, state).includes(locale)) return null
      const visible = await api.find({ model: model.id, stage, context, ...(locale && { locale }),
        where: { id: { eq: id } }, pagination: { limit: 1 } })
      if (!visible.results.some(record => record.id === id)) return null
    }
    const preferences = await notificationStore.preferences(userId)
    return {
      email: profile.email,
      ...(typeof profile.profile.locale === 'string' && { locale: profile.profile.locale }),
      emailEnabled: preferences.some(preference => preference.category === category && preference.channel === 'email' && preference.enabled),
    }
  }
  const notificationEmailJob = notificationEmailDelivery ? createNotificationEmailJob(notifications, resolveRecipient, notificationStore?.deliveries) : undefined
  if (notifications.hasExtensions && (!notificationStore?.deliveries || !database?.jobs))
    throw new OperationError('INVALID_CONFIG', 'Notification channel extensions require durable notification and job storage.')
  const extensionJob = notifications.hasExtensions && notificationStore?.deliveries
    ? channelJob(notifications, notificationStore, notificationStore.deliveries, resolveRecipient) : undefined
  const notificationAPI = createNotificationAPI(notifications, database?.documents.notifications,
    database ? callback => database.transaction(callback) : undefined, notificationEmailDelivery)
  // These factories contribute handlers to Jobs. Resolve Jobs only when a handler runs.
  const getJobs = () => root.resolve<AppServices['jobs']>('jobs')
  // Transfer owners and release managers authorize their own stored execution IDs.
  // Keep this cancellation capability private to those domain services.
  const getDomainJobs = () => {
    const jobs = getJobs()
    const store = database?.jobs
    return store ? { ...jobs, cancel: (id: string) => store.requestCancel(id) } : jobs
  }
  const initializeImportExport = orderedModules.find(module => module.name === 'content-transfer')?.initializeImportExport
  const importExport = initializeImportExport?.({
    api, schema, accessManagement,
    options: { richText, locales: async model => effectiveModelLocales(model, await project.get()),
      validateCustomField: (field, value, path) => fields.validateValue(field.type, value, { field, path }) },
    ...(database?.importExportArtifacts && database.jobs ? { background: {
      ...(artifactStorage ? { storage: artifactStorage } : {}), artifacts: database.importExportArtifacts, databaseJobs: database.jobs, jobs: getDomainJobs,
      onCleanupError: error => logger({ level: 'warn', component: 'content-transfer', event: 'artifact.cleanup.failed',
        error: error instanceof Error ? error.name : 'unknown' }),
    } } : {}),
  })
  const importExportBackground = importExport?.background
  const publicationScheduling = createPublicationScheduling({ contentOptions, api, database, accessManagement, models: schema.models, getJobs })
  const registeredJobs = orderedModules.flatMap(module => (module.jobs ?? []).map(job => ({
    ...job,
    ...(job.authorize && { authorize: (args: Parameters<typeof job.authorize>[0]) =>
      runOwned(module.name, () => job.authorize!(args)) }),
    run: (args: Parameters<typeof job.run>[0]) => runOwned(module.name, () => job.run({
      input: args.input, ctx: args.ctx, get app() { return moduleLifecycle.view(module.name) },
    }), args.ctx.signal),
  })))
  const contentReleases = createContentReleases({
    ...(orderedModules.some(module => module.name === 'reviews') && { assertCampaignReviews }),
    canonicalLocaleCode, locales: async model => effectiveModelLocales(model, await project.get()),
    allowsRecord(input, model, values) {
      const rule = resolveRecordAccessRule(model.access?.[input.operation], recordAccessContext(input))
      return rule !== false && (typeof rule !== 'object' || matchesRecordCondition(values, rule))
    },
    contentOptions, api, database: database?.contentReleases, accessManagement, models: schema.models, getJobs: getDomainJobs })
  const workflowRuntime = createWorkflows({ runOwned, api, execution, accessManagement, permissions, modules: compiled.moduleRegistry,
    getApp: () => { if (!getApp) throw new OperationError('INVALID_CONFIG', 'Workflow needs an application host.'); return getApp() },
  },logger)
  if (database) await workflowRuntime.checkActivation()
  const reservedJobs = [...workflowRuntime.jobs,publicationScheduling.job, contentReleases.job, ...(notificationEmailJob ? [notificationEmailJob] : []), ...(extensionJob ? [extensionJob] : [])]
  const importExportJobs = importExportBackground?.jobs ?? []
  for (const reserved of [...reservedJobs, ...importExportJobs]) if (registeredJobs.some(job => job.name === reserved.name)) throw new OperationError('INVALID_CONFIG', `Job name "${reserved.name}" is reserved by a native feature.`)
  const buildJobs = () => createJobsAPI([...registeredJobs, ...importExportJobs, ...reservedJobs] as import("../../../modules/jobs/jobs.js").JobDefinition[], database, lifecycle.signal, logger, async (record, actor, run) => {
    const context: OperationContext = actor.type === 'user' && actor.id
      ? await accessManagement.operationContext(actor.id, record.id)
      : Object.freeze({ source: 'system', actor: Object.freeze({ type: 'system' }), correlationId: record.id })
    const worker = Object.freeze({ type: 'worker' as const, id: 'job:' + record.id,
      ...(context.actor?.id && { initiatedBy: context.actor.id }) })
    return execution.run({ context, worker }, run)
  }, async (job, status) => {
    if (!database?.documents.notifications || job.actorType !== 'user' || !job.actorId) return
    const recipient = job.actorId.startsWith('user:') ? job.actorId : `user:${job.actorId}`
    await notificationAPI.send({ type: `job.${status}`, recipients: [recipient], data: {},
      idempotencyKey: `job:${job.id}:${job.attempts}:${status}` })
  }, async () => { await workflowRuntime.maintain(); await importExportBackground?.api.cleanupExpired() }, getApp, contentOptions, () => {
    const scope = execution.current()
    if (!scope) return undefined
    const actor = scope.actor
    if (actor?.type !== 'user' || !actor.superAdmin || scope.isActive?.() === false)
      throw new OperationError('RECORD_ACCESS_DENIED', 'Job administration requires an active administrator.')
    return actor.id.replace(/^user:/, '')
  })
  let closing: Promise<void> | undefined
  const health = { database, searchRequested: searchRequested(config), referenceIndexes: referenceIndexProbe(schema, database),
    storageConfigured: Object.keys(storage).length > 0, storagePurposes: Object.keys(storage), translationConfigured: config.providers?.translation !== undefined, emailDeliveryAvailable: email.deliveryAvailable,
    mediaProcessingConfigured: config.media?.serverProcessor !== undefined, uploadTransportConfigured: config.providers?.upload !== undefined, registeredModules: orderedModules.length,
    registeredJobs: [...registeredJobs, ...importExportJobs, ...reservedJobs].map(job => job.name),
    moduleChecks: moduleDependencyChecks(orderedModules),
    registeredWorkflows: orderedModules.flatMap(module => module.workflows ?? []).length,
    importExportConfigured: importExport !== undefined, backgroundImportExportConfigured: importExportBackground !== undefined }
  logger({ level: 'info', component: 'runtime', event: 'started', models: schema.models.length, database: database ? database.id : 'none' })
  const domain = services.register({
    api: asValue(api),
    accessManagement: asValue(accessManagement),
    jobs: asFunction(buildJobs).singleton(),
    mediaRuntime: asFunction(() => createMediaAPI(schema, api, storage, withTransaction,
      (model, context) => resolveRecordAccessRule(model.access?.read, recordAccessContext({ operation: 'read', model: model.id, context })),
      database, contentOptions, config.media?.serverProcessor, config.providers?.upload)).singleton(),
    hierarchy: asFunction(({ database, api, schema }) => createHierarchyAPI(database, api, schema.models)).singleton(),
    tags: asFunction(({ api, schema, accessManagement }) => createTags(api, schema.models, accessManagement, contentOptions)).singleton(),
  }).cradle
  // Register and validate all native job definitions before admitting work.
  const jobs = domain.jobs
  return {
    moduleLifecycle,
    fieldRuntime,
    ...(cache && { staticJSON: cache.staticJSON }),
    protection: compiled.encryption,
    cache: scopes.scope('application', restricted),
    config: normalized,
    execution,
    fields,
    models,
    modules: compiled.moduleRegistry,
    permissions,
    accessManagement,
    email,
    blocks,
    schema,
    richText,
    api, readDocuments,
    project,
    translation: createTranslationAPI({ provider: config.providers?.translation, config: config.translation, schema, project, api, richText, validateCustomField: (field, value, path) => fields.validateValue(field.type, value, { field, path }) }),
    jobs, workflowRuntime,
    publicationSchedules: publicationScheduling.api,
    contentReleases: contentReleases.api,
    ...(importExport ? { importExport: importExport.api } : {}),
    ...(importExportBackground ? { importExportBackground: importExportBackground.api } : {}),
    content,
    search, authorizedSearch,
    get media() { return domain.mediaRuntime.media },
    ...(redirects ? { redirects } : {}),
    notifications: notificationAPI,
    get tags() { return domain.tags },
    get hierarchy() { return domain.hierarchy },
    get ordering() { return domain.ordering },
    ...(database ? { database } : {}),
    logger,
    signal: lifecycle.signal,
    ready: () => checkReadiness(health),
    diagnostics: async () => {
      const development = projectRoot && process.env.NODE_ENV !== 'production' && process.env.AONIDA_DEV_SUPERVISOR
        ? await developmentStatus(projectRoot)
        : undefined
      const report = await collectDiagnostics(health)
      return { ...report, ...(development ? { checks: [...report.checks, ...developmentChecks], development: {
        status: development.status as DevelopmentDiagnosticStatus['status'],
        ...('phase' in development ? { phase: development.phase } : {}),
        ...('diagnostic' in development && development.diagnostic ? { diagnostic: development.diagnostic } : {}),
      } } : {}), ...(cache && { cache: cache.stats() }), ...(telemetry && { telemetry: telemetry.stats() }) }
    },
    close() {
      closing ??= (async () => {
        const started = Date.now()
        lifecycle.abort()
        const results = await Promise.allSettled([jobs.drain(5000)])
        results.push(...await Promise.allSettled([
          ...(database ? [database.close()] : []),
          closeConfiguredProviders(config, logger),
          root.dispose(),
        ]))
        logger({ level: 'info', component: 'runtime', event: 'stopped', durationMs: Date.now() - started })
        await telemetry?.close()
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failure) throw failure.reason
      })()
      return closing
    },
  }
}

function copyModel(model: Model): Model {
  return { ...model, ...(model.search ? { search: structuredClone(model.search) } : {}), ...(model.admin ? { admin: structuredClone(model.admin) } : {}), ...(model.content ? { content: { ...model.content } } : {}), fields: model.fields.map(copyField) }
}

function copyModule(module: Module): Module {
  return {
    ...module,
    ...(module.dashboardTranslations ? { dashboardTranslations: structuredClone(module.dashboardTranslations) } : {}),
    ...(module.modules ? { modules: structuredClone(module.modules) } : {}),
    ...(module.models ? { models: module.models.map(copyModel) } : {}),
    ...(module.fields ? { fields: module.fields.map(field => ({ ...field })) } : {}),
    ...(module.extensions ? { extensions: module.extensions.map(extension => ({ model: extension.model, fields: extension.fields.map(copyField) })) } : {}),
    ...(module.blocks ? { blocks: module.blocks.map(block => ({ ...block, ...(block.summary ? { summary: [...block.summary] } : {}), fields: block.fields.map(copyField) })) } : {}),
    ...(module.richTextFeatures ? { richTextFeatures: [...module.richTextFeatures] } : {}),
    ...(module.searchableFields ? { searchableFields: module.searchableFields.map(item => ({ model: item.model, fields: [...item.fields] })) } : {}),
    ...(module.qualityRules ? { qualityRules: module.qualityRules.map(rule => ({ ...rule })) } : {}),
    ...(module.permissions ? { permissions: structuredClone(module.permissions) } : {}),
    ...(module.hooks ? { hooks: module.hooks.map(hook => ({ ...hook })) } : {}),
    ...(module.workflows ? { workflows: [...module.workflows] } : {}),
    ...(module.jobs ? { jobs: [...module.jobs] } : {}),
    ...(module.operations ? { operations: [...module.operations] } : {}),
    ...(module.notificationOverrides ? { notificationOverrides: [...module.notificationOverrides] } : {}),
    ...(module.notificationChannels ? { notificationChannels: [...module.notificationChannels] } : {}),
    ...(module.notifications ? { notifications: module.notifications.map(definition => ({ ...definition, channels: [...definition.channels] })) } : {}),
    ...(module.subscriptions ? { subscriptions: [...module.subscriptions] } : {}),
    ...(module.events ? { events: [...module.events] } : {}),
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

export { localeFlagUrl } from "../models/schema.js"
export { commentAnchorKey } from "../../../modules/comments/types.js"
export type { CommentAnchor, CommentEntry, CommentIdentity, CommentPage, CommentPart, CommentScope, CommentStatus, CommentThread, CommentThreadView } from "../../../modules/comments/types.js"

export type { ImpactInput, ImpactResult, IntegrityIssue, IntegrityOperation, IntegrityTarget, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from "../../../modules/content/integrity-types.js"
export type { Dependency } from "../../../modules/content/integrity.js"

export type { LinkField } from "../models/types.js"
export type { PermissionDefinition } from "../models/types.js"

export { resolveDashboardI18n, resolveDashboardText } from '../models/i18n.js'
export type { LocalizedDashboardText, TranslationMessages, DashboardI18nConfig, DashboardI18nResources } from '../models/i18n.js'

export { publicQuerySchema } from "../../../modules/content/public/query-presets.js"
export type { PresetLibrary, PresetStore, PublicQueryField, PublicQuerySchema } from "../../../modules/content/public/query-presets.js"

export { identifier } from "../../../modules/content/identifier.js"
export type { IdentifierOptions } from "../../../modules/content/identifier.js"
export type { IdentifierField } from "../models/types.js"

export { canReadLocalComputation } from "../../../modules/content/computation.js"

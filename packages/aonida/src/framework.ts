export type { AppConfiguration, ConfigurationAPI, ConfigurationApplyResult, ConfigurationBlocker, ConfigurationChange, ConfigurationLocale, ConfigurationPlan, ConfigurationTarget, ConfigurationUnchanged } from "../../modules/localization/configuration.js"
export type { TranslationAdapter, TranslationAPI, TranslationConfig, TranslationFieldResult, TranslationLimits, TranslationProvider, TranslationRequest, TranslationResult, TranslationSkipReason, TranslationStatus, TranslationSuggestion, TranslationTarget, TranslationUnit } from "../../modules/localization/translation.js"
export { deterministicTranslationProvider } from "../../modules/localization/providers/translation-providers.js"
export { andRecordAccess, matchesRecordCondition, mergeRecordPatch, orRecordAccess, recordAccessContext, resolveRecordAccessRule } from "../../modules/auth/record-access.js"
export type { ModelRecordAccess, RecordAccessContext, RecordAccessOperation, RecordAccessResult, RecordAccessRule, RecordAccessUser } from "../../modules/auth/record-access.js"
export type { DelegatedActor, HumanActor, MachineActor, RestrictedActor } from './contracts/actor.js'
export { authorizeAccess, authorizeHumanPermissions, isPermission, permissions } from "../../modules/auth/authorization.js"
export type { AccessContext, AccessDecision, AccessRule, MachineAccess, Permission, PublishableFieldGrant, PublishableModelGrant, PublishableOperation, SecretFieldGrant } from "../../modules/auth/authorization.js"
export { PermissionRegistry, authorizeModuleAccess, corePermissions, fieldPermissionId, authorizeRoleFieldWrite, roleHasEveryFieldGrant } from "../../modules/auth/permissions.js"
export { createAccessManagementAPI } from "../../modules/auth/access-management.js"
export type { AccessManagementAPI, AccessManagementOptions, EffectiveUserAccess } from "../../modules/auth/access-management.js"
export type { ActiveAccessUser } from './database/types.js'
export { consoleEmailAdapter, createEmailService } from './providers/email/index.js'
export type { EmailAdapter, EmailAdapterResult, EmailAddress, EmailAttachment, EmailConfig, EmailInput, EmailMessage, EmailService, EmailTemplateContent } from './providers/email/index.js'
export { managementOperations, matchManagementOperation } from "./contracts/management/management-operations.js"
export type { ManagementOperation } from "./contracts/management/management-operations.js"
export { createHealthHandler } from './execution/health.js'
export type { DiagnosticCheck, DiagnosticStatus, DevelopmentDiagnosticStatus, Readiness, AppDiagnostics } from './execution/health.js'
export { jsonLogger } from './logging.js'
export type { LogEntry, Logger } from './logging.js'
export type { TelemetrySink } from './telemetry.js'
export { ContentError, CONTENT_QUERY_LIMITS } from "../../modules/content/public/types.js"
export { orderingChangedEvent } from "../../modules/content/public/outbox.js"
export type { ContentAPI } from "../../modules/content/public/index.js"
export type { ContentDraftGrant, ContentErrorCode, ContentExecutionContext, ContentOperation, ContentPagination, ContentQueryRequest, ContentSelect, ContentSubquery, ContentWhere } from "../../modules/content/public/types.js"
export type { ContentAPIOptions, ContentFieldAccess, ContentFilterOperator, ContentMediaField } from "../../modules/content/public/types.js"
export type { ContentSearchInput, ContentSearchResult, ContentSearchHit, ModelSearch, SearchGrant, SearchWeight } from "../../modules/content/search.js"
export { searchFilename } from "../../modules/content/search.js"
export { validateValue as validateContentFieldValue } from "../../modules/content/validation.js"
export { Model, FieldType } from './models/declarations.js'
export type { ModelDashboardConfig, ModelDeclaration, Reference } from './models/declarations.js'
export type { LocalDocument as Document } from '../../modules/content/types.js'
export type { TrustedActor as Actor } from './contracts/actor.js'
export { Job, JobError } from "../../modules/jobs/jobs.js"
export type { JobAttempt, JobBatch, JobChain, JobEnqueueOptions, JobExecution, JobHandlerContext, JobInputSchema, JobProgress, JobRecurrence, JobSchedule, JobScheduleInput, JobTransactionAPI, JobsAPI, JobStatus } from "../../modules/jobs/jobs.js"
export type { PublicationSchedule, PublicationScheduleAPI, PublicationScheduleInput } from "../../modules/content/publication/publication-scheduling.js"
export type { PublicationScheduleStatus } from './database/types.js'
export type { ContentRelease, ContentReleaseAPI, ContentReleaseInput } from "../../modules/content/publication/content-releases.js"
export type { ContentReleaseExecutionRecord, ContentReleaseStatus, StoredContentRelease, StoredContentReleaseEntry } from './database/types.js'
export type { AddressField, AdminTabConfig as DashboardTabConfig, AlignmentField, AssetUsageField, BigIntegerField, Block, BlockIcon, ButtonGroupField, CardSelectField, CheckboxField, CheckboxGroupField, CodeField, ColorField, CollectionColumnConfig as ModelColumnConfig, ComputationExpression, ComputationResultType, ComputedField, CountryField, CurrencyField, DateField, DateRangeField, DateTimeRangeField, DecimalField, DecimalRangeField, DictionaryField, DurationField, DynamicOptionsSource, EmailField, ExactRoundingMode, ExternalReferenceField, Field, FieldAdminConfig as FieldDashboardConfig, FieldTypeDefinition, FieldValueValidationContext, GeolocationField, IconField, IntegerField, JsonValue, LanguageField, LifecycleOperation, LocalizationMode, LocaleField, LocaleMetadata, MarkdownField, MoneyField, MultiSelectField, NumberField, NumberRangeField, OptionField, PercentageField, PolymorphicRelationshipField, PrimitiveListField, PublicationCompleteness, RelationshipFilter, LogicalDataType, MediaFramingField, ModelExtension, ModuleSetupContext, OperationHook, OperationHookContext, OperationHookRegistration, OperationName, PublicContentChange, PublicContentChangeHook, QualityFinding, QualityRule, QualityRuleContext, RadioGroupField, RatingField, RichTextFeatureDefinition, RichTextField, SearchableFieldContribution, SelectField, SelectOption, SegmentedControlField, SliderField, SlugField, TagsField, TableColumnField, TableColumnType, TableField, TelephoneField, TimeField, TimeRangeField, TimezoneField, URLField, UnionField, UserReferenceField, UploadOptions } from "./models/types.js"
export type { Media, MediaUploadInput } from './application/instance.js'
export type { StorageAPI as Storage } from './providers/storage/types.js'
export type { MediaReconcileReport } from "../../modules/media/api.js"
export { addDecimals, compareDecimals, normalizeBigInteger, normalizeDecimal } from "./models/exact-number.js"
export type { ErrorCode, OperationOutcome, ModuleErrorCode, FieldIssue, FieldValidation, OperationErrorOptions, OperationErrorReason, OperationMessage, OperationParameter, OperationParameters, ValidationIssue } from "./errors.js"
export { OperationError, errorCategory, isOperationError } from "./errors.js"
export { ConfigurationError, ModelNotFoundError, ValidationError } from './errors.js'
export { createArrayItemId, createBlockInstanceId, createDocumentId, createLocalizedDocumentId, createOperationId, createOperationRecordId, createRevisionId, createTableColumnId, createTableRowId, isDocumentId } from "./models/identity.js"
export { hierarchySegment } from "../../modules/taxonomy/hierarchy.js"
export { compareRanks, rankBetween, rebalanceRanks, ORDERABLE_RANK_GAP, ORDERABLE_RANK_MIN, ORDERABLE_RANK_MAX, ORDERABLE_RANK_MAX_DIGITS } from "../../modules/ordering/orderable.js"
export type { ArrayItemId, BlockInstanceId, DocumentId, LocalizedDocumentId, OperationId, OperationRecordId, RevisionId, TableColumnId, TableRowId } from "./models/identity.js"
export { FieldRegistry, ModelRegistry, ModuleRegistry } from "./models/registry.js"
export { BlockRegistry } from "./models/registry.js"
export { compileLogicalSchema } from "./models/schema.js"
export type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from "./models/schema.js"
export type { DatabaseAdapter, DatabaseAdapterConfig, DatabaseCapabilities, DatabaseConnectionContext, DatabaseFindResult, DatabaseOperations, DatabasePredicate, DatabasePredicateCondition, DatabasePredicateGroup, DatabaseSort, DatabaseTransaction, DatabaseValue, DocumentData, DocumentReference, LocalizedDocumentReference, QueryOperator, StoredDocument, StoredDocumentResult, StoredLocalizedDocument, StoredTranslationCount, StoredTranslationDetails, PublicationScheduleDatabaseOperations, StoredPublicationSchedule } from './database/types.js'
export type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput, RedirectScopeInput, RedirectScopeRecord } from './database/types.js'
export { normalizeRedirectSourcePath, normalizeRelativeRedirectPath, redirectRequestKey, MAX_REDIRECT_CHAIN_HOPS } from "../../modules/redirects/redirects.js"
export type { RedirectAPI, RedirectResolveResult, RedirectScopeAPI } from "../../modules/redirects/redirects.js"
export type { RedirectPathOptions, RedirectModelPathOptions, RedirectsConfiguration } from "../../modules/redirects/redirects.js"
export { Notification } from "../../modules/notifications/index.js"
export type { NotificationAPI, ChannelDefinition as NotificationChannelDefinition, DeliveryAttempt as NotificationDeliveryAttempt, DeliveryIdentity as NotificationDeliveryIdentity, DeliveryStatus as NotificationDeliveryStatus } from "../../modules/notifications/index.js"
export type { NotificationChannel, NotificationDefinition, NotificationPage, NotificationPreference, NotificationQuery, NotificationRecord, NotificationResource, NotificationSendInput, NotificationTypeInfo } from "../../modules/notifications/index.js"
export type { HierarchyDatabaseOperations, HierarchyMode, HierarchyNode, HierarchyPlacement, HierarchySnapshot } from './database/types.js'
export type { OrderingContext, OrderingDatabaseOperations, OrderingIdentity, OrderingItem, OrderingSnapshot, OrderingSource, OrderingSourcesSnapshot } from './database/types.js'
export type { ContentLocale, LocalizationDatabaseOperations, ModelLocalePolicy, PersistedModelLocaleSelection, ProjectLocalizationState } from './database/types.js'
export { canonicalLocaleCode, defaultLocaleLabel, effectiveModelLocales, inferDirection, modelLocalePolicy, prepareContentLocale } from "../../modules/localization/localization.js"
export type { ContentLocaleInput, ModelLocalePolicyEntry, ModelLocalePolicyResult, ProjectAPI } from "../../modules/localization/localization.js"
export type { ActivityFindResult, ActivityQueryInput, ActivityRecord, CreateInput, CreateLocaleInput, DeleteLocaleInput, FieldCondition, FindByIdInput, FindInput, FindResult, LifecycleInput, LifecycleLocaleMetadata, LifecycleMetadata, LifecycleStatus, LocalAPI, LocalTransactionAPI, OperationContext, PublishAllInput, PublishAllResult, RecordAccessCheckInput, RecordActivityInput, RestoreRevisionInput, RevisionCheckpoint, RevisionReference, RevisionDocument, RevisionFindResult, RevisionQueryInput, SingletonUpdateInput as SingleUpdateInput, LocalizationWorkspace, LocalizationVariant, TranslationReviewState, TranslationReviewInput, TranslationFilter, TranslationCounts, TranslationDetails, UpdateInput, Where } from "../../modules/content/types.js"
export { diffContent } from "../../modules/content/diff.js"
export type { ContentChange, ContentDiff, DiffPathSegment, DiffValue } from "../../modules/content/diff.js"
export type { ImportExportAPI, ImportExportBackgroundAPI, ImportExportDocument, ImportExportFile, ImportItemResult, ImportOptions, ImportResult, ImportExportAuthorization, ExportInput, ImportExportFormat, ImportExportIssue, ImportExportLimits, ImportExportInspection, ImportFieldMapping, ImportMode, ImportValidationResult } from "../../modules/content-transfer/contracts.js"
export { RichTextFeatureRegistry } from "../../modules/content/rich-text/features.js"
export type { StorageAdapter, StorageCapabilities, StorageGetInput, StorageInstances, StorageMultipartOperations, StorageMultipartPart, StorageObjectBody, StorageObjectMetadata, StorageProvider, StoragePutInput } from './providers/storage/types.js'
export { mediaCropStyle, normalizeMediaFraming, resolveMediaCrop } from "../../modules/media/framing.js"
export type { MediaCrop, MediaFocalPoint, MediaFraming } from "../../modules/media/framing.js"
export { compileAppSchema } from './application/app-services.js'
export { localeFlagUrl } from "./models/schema.js"
export { commentAnchorKey } from "../../modules/comments/types.js"
export type { CommentAnchor, CommentEntry, CommentIdentity, CommentPage, CommentPart, CommentScope, CommentStatus, CommentThread, CommentThreadView } from "../../modules/comments/types.js"
export type { ImpactInput, ImpactResult, IntegrityIssue, IntegrityOperation, IntegrityTarget, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from "../../modules/content/integrity-types.js"
export type { Dependency } from "../../modules/content/integrity.js"
export type { LinkField } from "./models/types.js"
export type { PermissionDefinition } from "./models/types.js"
export { resolveDashboardI18n, resolveDashboardText } from './models/i18n.js'
export type { LocalizedDashboardText, TranslationMessages, DashboardI18nConfig, DashboardI18nResources } from './models/i18n.js'
export { parseMessages, resolveConfiguredLanguage } from './models/i18n.js'
export { publicQuerySchema } from "../../modules/content/public/query-presets.js"
export type { PresetLibrary, PresetStore, PublicQueryField, PublicQuerySchema } from "../../modules/content/public/query-presets.js"
export type { IdentifierField } from "./models/types.js"
export { canReadLocalComputation } from "../../modules/content/computation.js"

export { Module } from './models/types.js'

type Registration<D> = D extends (...args: never[]) => infer Registered ? Registered : D

/** Type-only contracts for direct module dependencies, including configurable providers. */
export type ModulePeers<D extends { readonly name: string }> = {
  [Peer in Registration<D> as Peer extends { readonly name: infer Name extends string } ? Name : never]:
    import('./models/module-definition.js').ModuleAPIOf<Peer>
}
export type { UploadTransport } from "../../modules/media/upload-transport.js"

export type { Tag, TagCommand, TagFilter, TagResult } from './contracts/dashboard/tags.js'
export { normalizePagination, pageMetadata, paginationLimits } from './models/pagination.js'
export type { NormalizedPagination, PageEvidence } from './models/pagination.js'
export type { PaginationConfig, PaginationInput, PaginationResult, Paginated } from '@aonida/sdk/contracts'

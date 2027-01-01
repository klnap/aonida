/** Browser-safe domain logic and types shared with the Dashboard. Server runtime and database code never belong here. */
export { permissions } from "./auth/authorization.js"
export type { Permission, PublishableFieldGrant, PublishableModelGrant, PublishableOperation, SecretFieldGrant } from "./auth/authorization.js"
export { commentAnchorKey } from "./comments/types.js"
export type { CommentAnchor, CommentEntry, CommentHighlight, CommentIdentity, CommentPage, CommentPart, CommentScope, CommentStatus, CommentThreadView, EditorPresence } from "./comments/types.js"
export type { Preset, PresetGroup, PresetLibrary, PublicQueryField, PublicQuerySchema, QueryPlaygroundData } from "./content/public/query-presets.js"
export { CONTENT_QUERY_LIMITS, CONTENT_QUERY_PATH } from "./content/public/types.js"
export type { ContentLocale, ModelLocalePolicy, ProjectLocalizationState } from "aonida/database"
export type { EditorialFeedEntry, EditorialFeedMode } from "./content/editorial-feed.js"
export { OperationError, fieldValidationReasons, operationErrorReasons } from "aonida/errors"
export type { ErrorCode, FieldIssue, FieldIssueReason, FieldValidation, OperationErrorReason, OperationMessage, OperationParameters, ValidationIssue } from "aonida/errors"
export { parseMessages, resolveConfiguredLanguage, resolveDashboardI18n, resolveDashboardText } from 'aonida/models/i18n'
export type { DashboardI18nConfig, DashboardI18nResources, LocalizedDashboardText, TranslationMessages } from 'aonida/models/i18n'
export { isDocumentId } from 'aonida/models/identity'
export { createTableColumnId, createTableRowId } from 'aonida/models/identity'
export type { DocumentId } from 'aonida/models/identity'
export { canonicalLocaleCode, defaultLocaleLabel, inferDirection } from "./localization/localization.js"
export type { ContentLocaleInput, ModelLocalePolicyEntry, ModelLocalePolicyResult } from "./localization/localization.js"
export { mediaKinds, mediaSorts } from "./media/catalog.js"
export type { MediaCatalogEntry, MediaCatalogPage, MediaCatalogQuery, MediaDeleteResult, MediaIdentity, MediaKind, MediaRetirementReview,
  MediaRetirementRevalidation, MediaRetirementRevalidationInput, MediaRetirementConfirmationInput, MediaRetirementConfirmation,
  MediaRetirementStatus, MediaSort, MediaUsagePage } from "./media/catalog.js"
export type { UploadTransfer } from "./media/upload-transport.js"
export { extractMediaFrame } from "./media/extract-frame.js"
export { extractMediaFilmstrip, extractMediaWaveform } from "./media/previews.js"
export { processAudioInBrowser, processVideoInBrowser } from "./media/av-processing.js"
export { normalizeMediaFraming, resolveMediaCrop } from "./media/framing.js"
export type { MediaCrop, MediaFraming } from "./media/framing.js"
export { mediaGeometry } from "./media/render.js"
export { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE, normalizeAssetUsage } from "./media/usage.js"
export type { AssetUsage } from "./media/usage.js"
export { diffContent, equalContent } from "./content/diff.js"
export type { ContentChange, DiffPathSegment } from "./content/diff.js"
export { matchesCondition } from "./content/field-condition.js"
export { splitAndValidateDocument } from "./content/validation.js"
export type { Dependency } from "./content/integrity.js"
export type { OrderingIdentity, OrderingItem, OrderingSnapshot } from "aonida/database"
export type { OrderingContext, OrderingSource, OrderingSourcesSnapshot } from "aonida/database"
export type { NotificationChannel, NotificationPage, NotificationPreference, NotificationQuery, NotificationRecord, NotificationResource, NotificationTypeInfo } from "./notifications/types.js"
export type { ImpactInput, ImpactResult, IntegrityIssue, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from "./content/integrity-types.js"
export type { LocalizationVariant, LocalizationWorkspace, PublishAllResult, TranslationFilter, TranslationReviewState } from "./content/types.js"
export { RichTextFeatureRegistry } from "./content/rich-text/features.js"
export { extractTableOfContents, normalizeHeadingAnchors } from "./content/rich-text/heading-anchors.js"
export type { TableOfContentsItem } from "./content/rich-text/heading-anchors.js"
export { validateRichText } from "./content/rich-text/index.js"
export { formatContentLink, isSafeRichTextUrl, parseContentLink } from "./content/rich-text/url.js"
export type { CompiledField } from "aonida/models/schema"
export type { TranslationSuggestion } from "./localization/translation.js"
export type { ImportItemResult, ImportResult, ImportFieldMapping, ImportExportFormat, ImportExportInspection, ImportExportIssue, ImportExportLimits, ImportMode, ImportValidationResult } from "./content-transfer/contracts.js"
export type { BlockIcon, LogicalDataType, RichTextFeatureDefinition, TableColumnType } from 'aonida/models/types'
export type { JsonValue } from 'aonida/models'

export { mediaFilterComparison, mediaFilterOperators, parseMediaFilterExpression } from "./media/catalog.js"

export type { ManagementApplication, ManagementApplicationListResponse, ManagementApplicationRegisterInput, ManagementApplicationRegisterResponse, ManagementCredential, ManagementCredentialCreateInput, ManagementCredentialCreateResponse, ManagementCredentialListResponse, ManagementCredentialRotateResponse, ManagementCredentialUpdateInput, ManagementCredentialUpdateResponse } from './auth/management-contracts.js'
export { editorialText, glossaryAdvice } from './localization/glossary.js'
export { isNotificationTransport } from './notifications/channel-types.js'

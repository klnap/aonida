export type ErrorCode =
  | 'SEARCH_UNAVAILABLE' | 'SEARCH_INCOMPLETE' | 'SEARCH_INDEX_INCOMPLETE' | 'SEARCH_TIMEOUT'
  | 'COMMENT_ACCESS_DENIED'
  | 'RECORD_ACCESS_DENIED'
  | 'TRANSFER_ACCESS_DENIED'
  | 'INVALID_CONFIG' | 'DUPLICATE_MODULE' | 'MISSING_DEPENDENCY' | 'MODULE_CYCLE'
  | 'DUPLICATE_MODEL' | 'INVALID_MODEL' | 'UNKNOWN_FIELD_TYPE'
  | 'DUPLICATE_FIELD' | 'RESERVED_FIELD' | 'UNKNOWN_EXTENSION_TARGET'
  | 'FIELD_EXTENSION_CONFLICT' | 'INVALID_FIELD' | 'INVALID_LOCALIZATION'
  | 'UNSUPPORTED_FIELD_STORAGE' | 'PHYSICAL_NAME_COLLISION'
  | 'DATABASE_ADAPTER_ERROR' | 'UNSUPPORTED_DATABASE_CAPABILITY'
  | 'DATABASE_CONNECTION_ERROR' | 'DATABASE_OPERATION_ERROR'
  | 'DATABASE_TRANSACTION_ERROR' | 'DATABASE_MIGRATION_ERROR'
  | 'DUPLICATE_DOCUMENT_LOCALE' | 'SINGLETON_CONFLICT'
  | 'PROJECT_NOT_INITIALIZED' | 'PROJECT_ALREADY_INITIALIZED' | 'DUPLICATE_LOCALE' | 'LOCALE_IN_USE' | 'DEFAULT_LOCALE_REQUIRED'
  | 'INVALID_DOCUMENT_ID' | 'INVALID_OPERATION' | 'OPERATION_NOT_FOUND'
  | 'QUERY_VALIDATION_ERROR' | 'UNIQUE_CONFLICT' | 'RELATIONSHIP_CONFLICT'
  | 'CONCURRENCY_CONFLICT' | 'IMPACT_CHANGED' | 'REFERENCE_BUSY' | 'PUBLISHING_DISABLED' | 'PUBLICATION_VALIDATION_ERROR'
  | 'REVISION_NOT_FOUND' | 'INVALID_REVISION' | 'DRAFT_NOT_DISCARDABLE'
  | 'UPLOAD_TOO_LARGE' | 'UPLOAD_FAILED'
  | 'TRANSLATION_UNAVAILABLE' | 'TRANSLATION_FAILED'
  | 'JOB_RESULT_VALIDATION_ERROR'

export type FieldIssueReason = 'NO_LOCALE_CHANGES' | 'NO_LOCALE_DRAFT' | 'PURGE_UNSUPPORTED' | 'PURGE_PUBLISHED'
  | 'OPAQUE_REFERENCES' | 'TRASH_REFERENCED' | 'STORED_REFERENCE_UNSUPPORTED' | 'INCOMING_LIMIT' | 'HISTORICAL_REFERENCES'
  | 'TRASH_UNSUPPORTED' | 'TRASH_PUBLISHED' | 'UNPUBLISH_NO_VERSION' | 'UNPUBLISH_REFERENCED' | 'INCOMING_UNKNOWN'
  | 'PUBLISHED_LOCALE_UNCONFIGURED' | 'STORED_LOCALE_UNCONFIGURED' | 'SAVED_CONTENT_INVALID'
  | 'TRANSLATION_NOT_STARTED' | 'TRANSLATION_EXCLUDED' | 'HISTORICAL_SCAN_LIMIT' | 'HISTORICAL_CONTENT_UNSUPPORTED'
  | 'HISTORICAL_REFERENCES_UNSUPPORTED'

/** Safe scalar interpolation values carried with structured operation feedback. */
export type OperationParameter = string | number | boolean
export type OperationParameters = Readonly<Record<string, OperationParameter>>

/** A consumer/module-owned message. Keys must live below `modules.<module-id>`. */
export interface OperationMessage {
  readonly key: `modules.${string}`
  readonly params?: OperationParameters
}

/** Stable first-party meaning for failures whose legacy ErrorCode is intentionally broad. */
export const operationErrorReasons = [
  'localeNotSupported', 'localeRequired', 'translationAlreadyExists', 'translationContentRequired',
  'unpublishBeforeTrash', 'trashBlockedByPublishedLocales', 'translationUnpublishRequired',
  'documentChanged', 'staleOperationImpact', 'referenceIntegrityBlocked', 'referenceAnalysisUnavailable',
  'publicationNeedsSharedConfirmation', 'publicationValidation',
  'permanentDeletionReviewRequired', 'permanentDeletionUnsupported', 'trashUnavailable',
  'revisionUnavailable', 'revisionCannotBeNamed', 'checkpointNameInvalid',
  'mediaCollectionUnavailable', 'mediaSearchInvalid', 'mediaRangeReadUnavailable',
  'mediaTypeNotAllowed', 'mediaFormatInvalid', 'mediaActiveContentBlocked', 'mediaTypeUnsupported',
  'mediaImageDimensionsInvalid', 'mediaPreviewDimensionsExceeded', 'mediaUploadReservationUnavailable',
  'mediaUploadTransportUnavailable', 'mediaUploadIntentUnavailable', 'mediaUploadIntentExpired',
  'mediaUploadCompletionInvalid', 'mediaUploadOutcomeUnknown',
  'mediaFileNameInvalid', 'mediaDateRangeInvalid', 'mediaSizeRangeInvalid', 'mediaSelectionCountInvalid', 'mediaServerProcessingUnavailable',
  'mediaDuplicateSelection', 'mediaAssetUnavailable', 'mediaPosterRequiresVideo',
  'mediaDeleteReferences', 'mediaDeleteOutcomeUnknown', 'mediaDeleteFailed',
  'emptyUpload', 'uploadTooLarge', 'mediaReferenceIndexUnavailable', 'mediaIdentityReserved',
  'imageExportBusy', 'imageExportSourceSize', 'imageExportInvalidSource', 'imageExportUnsupportedType', 'imageExportPixelLimit',
  'bulkRequiresDrafts',
  'bulkSelectionLimit',
  'bulkDestructiveLimit',
  'bulkFieldUnavailable',
  'bulkReplaceInvalid',
  'bulkValueInvalid',
  'manualOrderingUnavailable',
  'manualOrderingAdjacent',
  'manualOrderingRanks',
  'revisionLocaleMismatch',
  'revisionScopeMismatch',
  'revisionSharedConfirmation',
  'revisionUnpublishCannotRestore',
  'singletonTrashUnsupported',
  'commentRequired',
  'commentLength',
  'commentCharacterUnsupported',
  'commentMentionUnavailable',
  'commentContentUnsupported',
  'commentFieldUnavailable',
  'localeTranslationSourceProtected',
  'localeDefaultCannotDelete',
  'localeFinalCannotDelete',
  'localeSelectedByModel',
  'localeHasProtectedUsage',
] as const
export type OperationErrorReason = typeof operationErrorReasons[number]

export interface FieldIssue {
  readonly documentId: string
  readonly field: string
  readonly locale?: string
  readonly scope: 'shared' | 'localized'
  readonly code: 'REQUIRED_FIELD' | 'INVALID_FIELD' | 'REFERENCE_UNAVAILABLE' | 'REFERENCE_NOT_PUBLISHED' | 'REFERENCE_UNSUPPORTED' | 'MEDIA_UNAVAILABLE' | 'TRANSLATION_MISSING' | 'TRANSLATION_REVIEW_NEEDED' | 'QUALITY_RULE'
  readonly reason?: FieldIssueReason
  readonly validation?: FieldValidation
  readonly params?: OperationParameters
  readonly presentation?: OperationMessage
  readonly errorReason?: OperationErrorReason
  readonly message: string
}

export const fieldValidationReasons = [
  'required', 'invalid', 'invalidLink', 'invalidOption', 'invalidDate', 'invalidDateTime', 'invalidJson',
  'wrongScope',
  'invalidObject',
  'invalidList',
  'duplicateItem',
  'invalidBlock',
  'expectedText',
  'expectedNumber',
  'expectedBoolean',
  'invalidMediaUsage',
  'invalidMediaFraming',
  'invalidRichText',
  'invalidReferenceShape',
  'duplicateReference',
  'unknownField',
  'invalidIdentity',
  'invalidIdentifier',
  'identifierSourceMissing',
  'duplicateIdentifier',
  'unsupportedValue',
  'maxColumns',
  'payloadTooLarge',
  'invalidColumnType',
  'invalidColumnLabel',
  'invalidColumnConfig',
] as const

export type FieldValidation = (
  | { readonly path: string; readonly reason: typeof fieldValidationReasons[number] }
  | { readonly path: string; readonly reason: 'minLength' | 'maxLength' | 'minValue' | 'maxValue' | 'minRows' | 'maxRows' | 'maxColumns'; readonly limit: number }
  ) & {
  readonly presentation?: OperationMessage
  /** Explicit consumer-authored text used when a translated presentation is unavailable. */
  readonly literalMessage?: string
}

export interface OperationErrorOptions extends ErrorOptions {
  readonly issues?: readonly FieldIssue[]
  readonly validation?: FieldValidation
  readonly params?: OperationParameters
  readonly presentation?: OperationMessage
  readonly errorReason?: OperationErrorReason
}

export class OperationError extends Error {
  readonly issues: readonly FieldIssue[] | undefined
  readonly validation: FieldValidation | undefined
  readonly params: OperationParameters | undefined
  readonly presentation: OperationMessage | undefined
  readonly errorReason: OperationErrorReason | undefined
  constructor(readonly code: ErrorCode, message: string, options?: OperationErrorOptions) {
    super(`[${code}] ${message}`, options)
    // Preserve the name observed by consumers of the original constructor.
    this.name = 'CMSError'
    this.issues = options?.issues
    this.validation = options?.validation
    this.params = normalizeParameters(options?.params)
    this.presentation = normalizeOperationMessage(options?.presentation)
    this.errorReason = options?.errorReason
  }
}

function normalizeParameters(value: OperationParameters | undefined): OperationParameters | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length > 32) return undefined
  const normalized: Record<string, OperationParameter> = Object.create(null) as Record<string, OperationParameter>
  for (const [key, item] of entries) {
    if (!/^[\w-]{1,64}$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) return undefined
    if (typeof item === 'string') {
      if (item.length > 2000) return undefined
      normalized[key] = item
    } else if (typeof item === 'number' && Number.isFinite(item)) normalized[key] = item
    else if (typeof item === 'boolean') normalized[key] = item
    else return undefined
  }
  return Object.freeze(normalized)
}

function normalizeOperationMessage(value: OperationMessage | undefined): OperationMessage | undefined {
  if (value === undefined || typeof value !== 'object' || value === null || typeof value.key !== 'string') return undefined
  const parts = value.key.split('.')
  if (parts.length < 3 || parts[0] !== 'modules' || parts.slice(1).some(part =>
    !/^[\w-]{1,64}$/.test(part) || ['__proto__', 'prototype', 'constructor'].includes(part))) return undefined
  const params = normalizeParameters(value.params)
  if (value.params !== undefined && params === undefined) return undefined
  return Object.freeze({ key: value.key, ...(params ? { params } : {}) })
}

export function isValidOperationMessage(value: unknown): value is OperationMessage {
  return normalizeOperationMessage(value as OperationMessage | undefined) !== undefined
}

export function fail(code: ErrorCode, message: string): never {
  throw new OperationError(code, message)
}

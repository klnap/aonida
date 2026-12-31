export type ErrorCode =
  | 'INVALID_PAGINATION' | 'INVALID_CURSOR' | 'UNPAGINATED_RESULT_LIMIT_EXCEEDED'
  | 'CANCELLED' | 'PROVIDER_FAILED' | 'OUTCOME_UNKNOWN' | 'AFTER_COMMIT_FAILED' | 'OPERATION_FAILED'
  | 'SEARCH_UNAVAILABLE' | 'SEARCH_INCOMPLETE' | 'SEARCH_INDEX_INCOMPLETE' | 'SEARCH_TIMEOUT'
  | 'COMMENT_ACCESS_DENIED'
  | 'RECORD_ACCESS_DENIED'
  | 'TRANSFER_ACCESS_DENIED'
  | 'INVALID_CONFIG' | 'DUPLICATE_MODULE' | 'DUPLICATE_OPERATION' | 'MISSING_DEPENDENCY' | 'MODULE_CYCLE'
  | 'MODULE_DISABLED' | 'MODULE_NOT_FOUND' | 'MODULE_NOT_INITIALIZED' | 'MODULE_DEPENDENCY_NOT_DECLARED' | 'MODULE_INITIALIZATION_FAILED'
  | 'MODEL_NOT_FOUND' | 'VALIDATION_FAILED' | 'QUEUE_NOT_CONFIGURED'
  | 'DUPLICATE_MODEL' | 'INVALID_MODEL' | 'UNKNOWN_FIELD_TYPE'
  | 'DUPLICATE_FIELD' | 'RESERVED_FIELD' | 'UNKNOWN_EXTENSION_TARGET'
  | 'FIELD_EXTENSION_CONFLICT' | 'INVALID_FIELD' | 'INVALID_LOCALIZATION'
  | 'UNSUPPORTED_FIELD_STORAGE' | 'PHYSICAL_NAME_COLLISION'
  | 'DATABASE_ADAPTER_ERROR' | 'UNSUPPORTED_DATABASE_CAPABILITY' | 'UNSUPPORTED_STORAGE_CAPABILITY'
  | 'DATABASE_CONNECTION_ERROR' | 'DATABASE_OPERATION_ERROR'
  | 'DATABASE_TRANSACTION_ERROR' | 'DATABASE_MIGRATION_ERROR'
  | 'DUPLICATE_DOCUMENT_LOCALE' | 'SINGLETON_CONFLICT'
  | 'PROJECT_NOT_INITIALIZED' | 'PROJECT_ALREADY_INITIALIZED' | 'DUPLICATE_LOCALE' | 'LOCALE_IN_USE' | 'DEFAULT_LOCALE_REQUIRED'
  | 'INVALID_DOCUMENT_ID' | 'INVALID_OPERATION' | 'OPERATION_NOT_FOUND'
  | 'RATE_LIMITED' | 'LIMIT_UNAVAILABLE' | 'IDEMPOTENCY_CONFLICT' | 'OPERATION_IN_PROGRESS' | 'BUSINESS_CONFLICT'
  | 'INVALID_OPERATION_OUTPUT'
  | 'QUERY_VALIDATION_ERROR' | 'UNIQUE_CONFLICT' | 'RELATIONSHIP_CONFLICT'
  | 'CONCURRENCY_CONFLICT' | 'IMPACT_CHANGED' | 'REFERENCE_BUSY' | 'LIFECYCLE_ACTION_DISABLED' | 'PUBLISHING_DISABLED' | 'PUBLICATION_VALIDATION_ERROR'
  | 'REVISION_NOT_FOUND' | 'INVALID_REVISION' | 'DRAFT_NOT_DISCARDABLE'
  | 'UPLOAD_TOO_LARGE' | 'UPLOAD_FAILED'
  | 'TRANSLATION_UNAVAILABLE' | 'TRANSLATION_FAILED'
  | 'JOB_RESULT_VALIDATION_ERROR'

export type FieldIssueReason = 'NO_LOCALE_CHANGES' | 'NO_LOCALE_DRAFT' | 'PURGE_UNSUPPORTED' | 'PURGE_PUBLISHED'
  | 'OPAQUE_REFERENCES' | 'TRASH_REFERENCED' | 'STORED_REFERENCE_UNSUPPORTED' | 'INCOMING_LIMIT' | 'HISTORICAL_REFERENCES' | 'ACTIVE_RELEASE_REFERENCE'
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
  'commentSelectionStale',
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

/** Safe, transport-neutral validation feedback from a Zod-backed contract. */
export interface ValidationIssue {
  readonly path: string
  readonly code: string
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

export type OperationOutcome = 'not_started' | 'rolled_back' | 'committed' | 'unknown'
export type ModuleErrorCode = `${string}.${string}`

export function errorCategory(code: string) {
  if (code === 'UNAUTHENTICATED' || code === 'API_KEY_REQUIRED') return 'authentication'
  if (code === 'RATE_LIMITED' || code === 'TOO_MANY_REQUESTS') return 'rate_limit'
  if (code === 'CANCELLED') return 'cancelled'
  if (code === 'OUTCOME_UNKNOWN') return 'unknown_outcome'
  if (/^(MODULE_DISABLED|MODULE_NOT_INITIALIZED|MODULE_DEPENDENCY_NOT_DECLARED|MODULE_INITIALIZATION_FAILED|INVALID_CONFIG|MISSING_DEPENDENCY|MODULE_CYCLE|DUPLICATE_MODULE|DUPLICATE_OPERATION|QUEUE_NOT_CONFIGURED)$/.test(code)) return 'configuration'
  if (/^(DUPLICATE_MODEL|INVALID_MODEL|UNKNOWN_FIELD_TYPE|DUPLICATE_FIELD|RESERVED_FIELD|UNKNOWN_EXTENSION_TARGET|FIELD_EXTENSION_CONFLICT|INVALID_FIELD|INVALID_LOCALIZATION|UNSUPPORTED_FIELD_STORAGE|PHYSICAL_NAME_COLLISION)$/.test(code)) return 'schema'
  if (code.endsWith('_ACCESS_DENIED') || code === 'FORBIDDEN' || code === 'CONTENT_KEY_FORBIDDEN') return 'authorization'
  if (code.endsWith('_NOT_FOUND')) return 'not_found'
  if (code === 'UNIQUE_CONFLICT' || code === 'RELATIONSHIP_CONFLICT') return 'integrity'
  if (code.endsWith('_CONFLICT') || code === 'IMPACT_CHANGED' || code === 'REFERENCE_BUSY') return 'conflict'
  if (code === 'PROVIDER_FAILED' || code === 'TRANSLATION_FAILED' || code === 'UPLOAD_FAILED') return 'provider'
  if (code.endsWith('_UNAVAILABLE') || code === 'DATABASE_CONNECTION_ERROR') return 'unavailable'
  if (code === 'DATABASE_MIGRATION_ERROR') return 'migration'
  if (code.startsWith('DATABASE_')) return 'persistence'
  if (code === 'VALIDATION_FAILED' || code === 'PUBLICATION_VALIDATION_ERROR') return 'validation'
  if (code === 'INVALID_OPERATION_OUTPUT') return 'unexpected'
  if (code.startsWith('INVALID_') || code === 'QUERY_VALIDATION_ERROR') return 'invalid_input'
  return 'unexpected'
}

export interface OperationErrorOptions extends ErrorOptions {
  readonly outcome?: OperationOutcome
  readonly operation?: string
  /** Stable module-owned reason, independent of the framework status code. */
  readonly domainCode?: ModuleErrorCode
  readonly issues?: readonly FieldIssue[]
  readonly validationIssues?: readonly ValidationIssue[]
  readonly validation?: FieldValidation
  readonly params?: OperationParameters
  readonly presentation?: OperationMessage
  readonly errorReason?: OperationErrorReason
}

const operationErrorBrand = Symbol.for('aonida.OperationError')

export class OperationError extends Error {
  readonly outcome?: OperationOutcome
  readonly operation?: string
  readonly domainCode?: ModuleErrorCode
  get category() { return errorCategory(this.code) }
  // Errors can contain sensitive local context. Never implicitly serialize messages or causes.
  toJSON() {
    return { code: this.code, category: this.category, outcome: this.outcome, operation: this.operation, domainCode: this.domainCode }
  }
  readonly issues: readonly FieldIssue[] | undefined
  readonly validationIssues: readonly ValidationIssue[] | undefined
  readonly validation: FieldValidation | undefined
  readonly params: OperationParameters | undefined
  readonly presentation: OperationMessage | undefined
  readonly errorReason: OperationErrorReason | undefined
  constructor(readonly code: ErrorCode, message: string, options?: OperationErrorOptions) {
    super(`[${code}] ${message}`, options)
    Object.defineProperty(this, operationErrorBrand, { value: true })
    // Preserve the name observed by consumers of the original constructor.
    this.name = 'OperationError'
    if (options?.outcome) this.outcome = options.outcome
    const identifier = /^[a-z][\w-]*(?:\.[a-zA-Z][\w-]*)+$/
    if (options?.operation && options.operation.length <= 160 && identifier.test(options.operation)) this.operation = options.operation
    if (options?.domainCode && options.domainCode.length <= 160 && identifier.test(options.domainCode)) this.domainCode = options.domainCode
    this.issues = options?.issues
    this.validationIssues = options?.validationIssues?.slice(0, 50).map(issue => ({
      path: issue.path.slice(0, 500), code: issue.code.slice(0, 80), message: issue.message.slice(0, 2000),
    }))
    this.validation = options?.validation
    this.params = normalizeParameters(options?.params)
    this.presentation = normalizeOperationMessage(options?.presentation)
    this.errorReason = options?.errorReason
  }
}

/** Converts Zod's standard issue list without forwarding input values or arbitrary issue metadata. */
export function validationIssuesFrom(error: unknown): readonly ValidationIssue[] {
  if (typeof error !== 'object' || error === null || !('issues' in error) || !Array.isArray(error.issues)) return []
  return error.issues.slice(0, 50).flatMap((issue): ValidationIssue[] => {
    if (typeof issue !== 'object' || issue === null) return []
    const value = issue as { code?: unknown; message?: unknown; path?: unknown }
    if (typeof value.code !== 'string' || typeof value.message !== 'string' || !Array.isArray(value.path)) return []
    let path = ''
    for (const segment of value.path) {
      if (typeof segment === 'string') path += `${path ? '.' : ''}${segment}`
      else if (typeof segment === 'number' && Number.isSafeInteger(segment)) path += `[${segment}]`
    }
    return [{ path, code: value.code, message: value.message }]
  })
}

export class ValidationError extends OperationError {
  constructor(message: string, options?: OperationErrorOptions) { super('VALIDATION_FAILED', message, options); this.name = 'ValidationError' }
}

export class ConfigurationError extends OperationError {
  constructor(message: string, options?: OperationErrorOptions) { super('INVALID_CONFIG', message, options); this.name = 'ConfigurationError' }
}

export class ModelNotFoundError extends OperationError {
  constructor(model: string) { super('MODEL_NOT_FOUND', `Model "${model}" was not found.`); this.name = 'ModelNotFoundError' }
}

/** Recognizes framework errors across the source and packed framework module identities. */
export function isOperationError(error: unknown): error is OperationError {
  return error instanceof OperationError || typeof error === 'object' && error !== null &&
    (error as Record<PropertyKey, unknown>)[operationErrorBrand] === true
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

import { OperationError } from 'aonida/errors'
import type { TFunction } from 'i18next'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { ErrorCode, FieldIssue, FieldValidation, FieldIssueReason, OperationErrorReason, OperationMessage, OperationParameters } from 'aonida/errors'
import type { DashboardMessageArguments, DashboardMessageKey } from './types.js'
import { en } from './translations/en.js'

type Key = `errors.${Exclude<keyof typeof en.errors, 'reasons'>}`
const messages = {
  RATE_LIMITED: 'errors.unavailable',
  LIMIT_UNAVAILABLE: 'errors.unavailable',
  IDEMPOTENCY_CONFLICT: 'errors.versionConflict',
  BUSINESS_CONFLICT: 'errors.versionConflict',
  OPERATION_IN_PROGRESS: 'errors.unknownOutcome',
  CANCELLED: 'errors.cancelled',
  OUTCOME_UNKNOWN: 'errors.unknownOutcome',
  AFTER_COMMIT_FAILED: 'errors.committed',
  PROVIDER_FAILED: 'errors.unavailable',
  OPERATION_FAILED: 'errors.unexpected',
  INTERNAL_ERROR: 'errors.unexpected',
  JOB_RESULT_VALIDATION_ERROR: 'errors.unexpected',
  SEARCH_DISABLED: 'errors.searchDisabled',
  SEARCH_UNAVAILABLE: 'errors.searchUnavailable',
  SEARCH_INCOMPLETE: 'errors.searchIncomplete',
  SEARCH_INDEX_INCOMPLETE: 'errors.searchIndexIncomplete',
  SEARCH_TIMEOUT: 'errors.searchTimeout',
  INVALID_CONFIG: 'errors.invalidSchema',
  DUPLICATE_MODULE: 'errors.invalidSchema',
  MISSING_DEPENDENCY: 'errors.invalidSchema',
  MODULE_CYCLE: 'errors.invalidSchema',
  MODULE_NOT_INITIALIZED: 'errors.unavailable',
  MODULE_DISABLED: 'errors.unavailable',
  MODULE_NOT_FOUND: 'errors.notFound',
  MODULE_DEPENDENCY_NOT_DECLARED: 'errors.invalidSchema',
  MODULE_INITIALIZATION_FAILED: 'errors.unavailable',
  DUPLICATE_MODEL: 'errors.invalidSchema',
  INVALID_MODEL: 'errors.invalidSchema',
  UNKNOWN_FIELD_TYPE: 'errors.invalidSchema',
  DUPLICATE_FIELD: 'errors.invalidSchema',
  UNKNOWN_EXTENSION_TARGET: 'errors.invalidSchema',
  FIELD_EXTENSION_CONFLICT: 'errors.invalidSchema',
  UNSUPPORTED_FIELD_STORAGE: 'errors.invalidSchema',
  PHYSICAL_NAME_COLLISION: 'errors.invalidSchema',
  DATABASE_MIGRATION_ERROR: 'errors.database',
  COMMENT_ACCESS_DENIED: 'errors.accessDenied',
  RECORD_ACCESS_DENIED: 'errors.accessDenied',
  CONTENT_KEY_FORBIDDEN: 'errors.accessDenied',
  MUTATIONS_DISABLED: 'errors.accessDenied',
  TRANSFER_ACCESS_DENIED: 'errors.accessDenied',
  PERSPECTIVE_READ_ONLY: 'errors.readOnly',
  OPERATION_NOT_FOUND: 'errors.notFound',
  CONCURRENCY_CONFLICT: 'errors.versionConflict',
  IMPACT_CHANGED: 'errors.impactChanged',
  REFERENCE_BUSY: 'errors.busyReference',
  UNIQUE_CONFLICT: 'errors.unique',
  RELATIONSHIP_CONFLICT: 'errors.relationship',
  INVALID_FIELD: 'errors.invalidRequest',
  INVALID_OPERATION: 'errors.invalidRequest',
  INVALID_PAGINATION: 'errors.invalidRequest',
  INVALID_CURSOR: 'errors.invalidRequest',
  UNPAGINATED_RESULT_LIMIT_EXCEEDED: 'errors.invalidRequest',
  QUERY_VALIDATION_ERROR: 'errors.invalidRequest',
  INVALID_DOCUMENT_ID: 'errors.invalidRequest',
  DATABASE_CONNECTION_ERROR: 'errors.database',
  DATABASE_ADAPTER_ERROR: 'errors.database',
  DATABASE_OPERATION_ERROR: 'errors.database',
  DATABASE_TRANSACTION_ERROR: 'errors.database',
  PROJECT_NOT_INITIALIZED: 'errors.invalidRequest',
  PROJECT_ALREADY_INITIALIZED: 'errors.invalidRequest',
  DUPLICATE_LOCALE: 'errors.invalidRequest',
  LOCALE_IN_USE: 'errors.relationship',
  DEFAULT_LOCALE_REQUIRED: 'errors.invalidLocale',
  PUBLICATION_VALIDATION_ERROR: 'errors.publishValidation',
  LIFECYCLE_ACTION_DISABLED: 'errors.methodUnavailable',
  PUBLISHING_DISABLED: 'errors.publishingDisabled',
  DUPLICATE_DOCUMENT_LOCALE: 'errors.localeExists',
  INVALID_LOCALIZATION: 'errors.invalidLocale',
  UPLOAD_TOO_LARGE: 'errors.uploadLimit',
  UPLOAD_FAILED: 'errors.uploadFailed',
  REVISION_NOT_FOUND: 'errors.revisionMissing',
  INVALID_REVISION: 'errors.invalidRevision',
  DRAFT_NOT_DISCARDABLE: 'errors.discardUnavailable',
  REQUEST_TOO_LARGE: 'errors.requestTooLarge',
  NETWORK_ERROR: 'errors.offline',
  ASSET_NOT_FOUND: 'errors.assetMissing',
  DOCUMENT_NOT_FOUND: 'errors.documentMissing',
  BODY_REQUIRED: 'errors.bodyRequired',
  JSON_REQUIRED: 'errors.jsonRequired',
  COLLECTION_REQUIRED: 'errors.collectionRequired',
  SINGLETON_REQUIRED: 'errors.singletonRequired',
  SINGLETON_CONFLICT: 'errors.singletonConflict',
  INVALID_FILENAME: 'errors.invalidFilename',
  INVALID_FILTER: 'errors.invalidFilter',
  INVALID_KIND: 'errors.invalidKind',
  INVALID_QUERY: 'errors.invalidQuery',
  INVALID_SCHEMA: 'errors.invalidSchema',
  LOCALIZATION_DISABLED: 'errors.localizationDisabled',
  LOCAL_ONLY: 'errors.localOnly',
  METHOD_NOT_ALLOWED: 'errors.methodUnavailable',
  ORIGIN_REJECTED: 'errors.originRejected',
  PERMANENT_DELETION_DISABLED: 'errors.permanentDeletionDisabled',
  SEARCH_UNSUPPORTED: 'errors.searchUnsupported',
  UPLOAD_DISABLED: 'errors.uploadDisabled',
  RESERVED_FIELD: 'errors.reservedField',
  INVALID_RESPONSE: 'errors.invalidResponse',
  HTTP_ERROR: 'errors.requestFailed',
  ORIGIN_REQUIRED: 'errors.originRejected',
  UNSUPPORTED_DATABASE_CAPABILITY: 'errors.methodUnavailable',
  UNSUPPORTED_STORAGE_CAPABILITY: 'errors.methodUnavailable',
  TRANSLATION_UNAVAILABLE: 'errors.translationUnavailable',
  TRANSLATION_FAILED: 'errors.translationFailed',
  MODEL_NOT_FOUND: 'errors.documentMissing',
  INVALID_OPERATION_OUTPUT: 'errors.unexpected',
  DUPLICATE_OPERATION: 'errors.unexpected',
  VALIDATION_FAILED: 'errors.unexpected',
  QUEUE_NOT_CONFIGURED: 'errors.unexpected',
} as const satisfies Record<ErrorCode, Key> & Record<string, Key>

export type StandaloneMessageKey = {
  [K in DashboardMessageKey]: keyof DashboardMessageArguments<K> extends never ? K : never
}[DashboardMessageKey]

const messageMarker = Symbol('dashboard message')
export type DashboardMessage = {
  readonly [messageMarker]: true
  readonly key: DashboardMessageKey
  readonly args?: Readonly<Record<string, string | number>>
}

export function message<K extends DashboardMessageKey>(
  key: K,
  ...[args]: keyof DashboardMessageArguments<K> extends never
    ? [args?: DashboardMessageArguments<K>]
    : [args: DashboardMessageArguments<K>]
): DashboardMessage {
  return { [messageMarker]: true, key, ...(args ? { args } : {}) }
}

export function messageText(t: TFunction<'dashboard'>, value: unknown): string {
  if (!isDashboardMessage(value)) return dashboardErrorMessage(t, value)
  const { key, args } = value
  return args ? t(key, args) : t(key)
}

export function isDashboardMessage(value: unknown): value is DashboardMessage {
  return typeof value === 'object' && value !== null && messageMarker in value
}

export class DashboardMessageError extends Error {
  constructor(readonly feedback: StandaloneMessageKey | DashboardMessage) {
    super(typeof feedback === 'string' ? feedback : feedback.key)
  }
}

export function dashboardErrorMessage(t: TFunction<'dashboard'>, error: unknown): string {
  if (error instanceof DashboardMessageError) return typeof error.feedback === 'string' ? t(error.feedback) : messageText(t, error.feedback)
  if (error instanceof DashboardRequestError || error instanceof OperationError) {
    if (error.outcome === 'unknown') return t('errors.unknownOutcome')
    if (error.outcome === 'committed') return t('errors.committed')
    let fallback: string
    if (error.validation) fallback = fieldValidationMessage(t, error.validation)
    else if (error.issues?.[0]) fallback = fieldIssueMessage(t, error.issues[0])
    else fallback = dashboardErrorReason(t, error.errorReason, error.params) ?? dashboardErrorCode(t, error.code) ?? (
      error instanceof DashboardRequestError && (error.status === 401 || error.status === 403) ? t('errors.accessDenied')
        : error instanceof DashboardRequestError && error.status === 404 ? t('errors.notFound') : t('errors.unexpected')
    )
    return operationMessageText(t, error.presentation, fallback)
  }
  return t('errors.unexpected')
}

export function operationMessageText(t: TFunction<'dashboard'>, presentation: OperationMessage | undefined, fallback: string): string {
  if (!presentation || typeof presentation.key !== 'string' || !/^modules(?:\.[\w-]{1,64}){2,16}$/.test(presentation.key) ||
      presentation.key.split('.').some(segment => segment === '__proto__' || segment === 'prototype' || segment === 'constructor')) {
    return fallback
  }
  const entries = Object.entries(presentation.params ?? {})
  if (entries.length > 32 || entries.some(([key, value]) => !/^[\w-]{1,64}$/.test(key) ||
    key === '__proto__' || key === 'prototype' || key === 'constructor' ||
    !(typeof value === 'string' && value.length <= 2000 || typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean'))) {
    return fallback
  }
  const replace = Object.fromEntries(entries)
  let missing = false
  const translated = t(presentation.key, {
    defaultValue: fallback,
    replace,
    ...(typeof replace.count === 'number' ? { count: replace.count } : {}),
    missingInterpolationHandler: () => { missing = true; return '' },
    nest: false,
  })
  return missing ? fallback : translated
}

export function dashboardErrorReason(t: TFunction<'dashboard'>, reason?: OperationErrorReason, params?: OperationParameters): string | undefined {
  if (!reason || !Object.hasOwn(en.errors.reasons, reason)) return undefined
  if (reason === 'mediaTypeNotAllowed' && typeof params?.mime === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(params.mime)) {
    return t('errors.uploadMimeNotAllowed', { mime: params.mime })
  }
  if (reason === 'bulkSelectionLimit' || reason === 'bulkDestructiveLimit') {
    const limit = params?.limit
    return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0
      ? t(`errors.reasons.${reason}`, { limit }) : t('errors.invalidRequest')
  }
  if (reason === 'uploadTooLarge') {
    const limit = params?.limit
    return typeof limit === 'number' && Number.isFinite(limit) && limit >= 0
      ? t('errors.reasons.uploadTooLarge', { limit }) : t('errors.uploadLimit')
  }
  if (reason === 'localeSelectedByModel') {
    const { locale, model } = params ?? {}
    return typeof locale === 'string' && typeof model === 'string'
      ? t('errors.reasons.localeSelectedByModel', { locale, model }) : t('settings.locales.protectedDeleteBlocker')
  }
  if (reason === 'localeTranslationSourceProtected' || reason === 'localeDefaultCannotDelete' ||
      reason === 'localeFinalCannotDelete' || reason === 'localeHasProtectedUsage') {
    const locale = params?.locale
    return typeof locale === 'string'
      ? t(`errors.reasons.${reason}`, { locale }) : t('settings.locales.protectedDeleteBlocker')
  }
  return t(`errors.reasons.${reason}`)
}

export function dashboardErrorCode(t: TFunction<'dashboard'>, code: string): string | undefined {
  return Object.hasOwn(messages, code) ? t(messages[code as keyof typeof messages]) : undefined
}

const issues = {
  REQUIRED_FIELD: 'validation.required',
  INVALID_FIELD: 'validation.invalid',
  REFERENCE_UNAVAILABLE: 'validation.referenceMissing',
  REFERENCE_NOT_PUBLISHED: 'validation.referenceNotPublished',
  REFERENCE_UNSUPPORTED: 'validation.referenceUnsupported',
  MEDIA_UNAVAILABLE: 'validation.mediaMissing',
  TRANSLATION_MISSING: 'validation.translationMissing',
  TRANSLATION_REVIEW_NEEDED: 'validation.translationReview',
  QUALITY_RULE: 'validation.customQualityRule',
} as const satisfies Record<FieldIssue['code'], `validation.${keyof typeof en.validation}`>

const reasons = {
  NO_LOCALE_CHANGES: 'integrity.reasons.noLocaleChanges',
  NO_LOCALE_DRAFT: 'integrity.reasons.noLocaleDraft',
  PURGE_UNSUPPORTED: 'integrity.reasons.purgeUnsupported',
  PURGE_PUBLISHED: 'integrity.reasons.purgePublished',
  OPAQUE_REFERENCES: 'integrity.reasons.opaqueReferences',
  TRASH_REFERENCED: 'integrity.reasons.trashReferenced',
  STORED_REFERENCE_UNSUPPORTED: 'integrity.reasons.unsupportedReference',
  INCOMING_LIMIT: 'integrity.reasons.incomingLimit',
  ACTIVE_RELEASE_REFERENCE: 'integrity.reasons.activeReleaseReference',
  HISTORICAL_REFERENCES: 'integrity.reasons.historicalReferences',
  TRASH_UNSUPPORTED: 'integrity.reasons.trashUnsupported',
  TRASH_PUBLISHED: 'integrity.reasons.trashPublished',
  UNPUBLISH_NO_VERSION: 'integrity.reasons.unpublishNoVersion',
  UNPUBLISH_REFERENCED: 'integrity.reasons.unpublishReferenced',
  INCOMING_UNKNOWN: 'integrity.reasons.incomingUnknown',
  PUBLISHED_LOCALE_UNCONFIGURED: 'integrity.reasons.unconfiguredPublishedLocale',
  SAVED_CONTENT_INVALID: 'integrity.reasons.invalidSavedContent',
  TRANSLATION_NOT_STARTED: 'integrity.reasons.translationNotStarted',
  TRANSLATION_EXCLUDED: 'integrity.reasons.translationExcluded',
  STORED_LOCALE_UNCONFIGURED: 'integrity.reasons.unconfiguredStoredLocale',
  HISTORICAL_SCAN_LIMIT: 'integrity.reasons.historicalScanLimit',
  HISTORICAL_CONTENT_UNSUPPORTED: 'integrity.reasons.historicalContentUnsupported',
  HISTORICAL_REFERENCES_UNSUPPORTED: 'integrity.reasons.historicalReferencesUnsupported',
} as const satisfies Record<FieldIssueReason, `integrity.reasons.${keyof typeof en.integrity.reasons}`>

export function fieldIssueMessage(t: TFunction<'dashboard'>, issue: Pick<FieldIssue, 'code' | 'reason' | 'validation' | 'presentation' | 'errorReason' | 'params'>): string {
  const fallback = issue.validation ? fieldValidationMessage(t, issue.validation)
    : issue.reason && Object.hasOwn(reasons, issue.reason) ? t(reasons[issue.reason])
      : dashboardErrorReason(t, issue.errorReason, issue.params) ?? (Object.hasOwn(issues, issue.code) ? t(issues[issue.code]) : t('errors.unexpected'))
  return operationMessageText(t, issue.presentation, fallback)
}

export function fieldValidationMessage(t: TFunction<'dashboard'>, problem: FieldValidation): string {
  const fallback = !('limit' in problem) ? t(`validation.${problem.reason}`)
    : problem.reason === 'minValue' || problem.reason === 'maxValue' ? t(`validation.${problem.reason}`, { limit: problem.limit })
      : t(`validation.${problem.reason}`, { count: problem.limit })
  const literal = problem.literalMessage
  return operationMessageText(t, problem.presentation,
    typeof literal === 'string' && literal.trim() && literal.length <= 2000 ? literal : fallback)
}

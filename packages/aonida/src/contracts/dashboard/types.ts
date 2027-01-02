import type { DashboardI18nResources, LocalizedDashboardText } from "../../models/i18n.js"
import type { ModelLocalePolicy, ProjectLocalizationState } from "../../database/types.js"

export type DashboardJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export interface DashboardJobAttempt {
  readonly attempt: number
  readonly startedAt: string
  readonly finishedAt?: string
  readonly status: 'running' | 'succeeded' | 'retrying' | 'failed' | 'cancelled' | 'lease_lost'
  readonly error?: { readonly code: string; readonly message: string }
}
export interface DashboardJobExecution {
  readonly priority?: number
  readonly id: string
  readonly name: string
  readonly status: DashboardJobStatus
  readonly scheduledAt: string
  readonly startedAt?: string
  readonly completedAt?: string
  readonly attempts: number
  readonly progress?: import("../../../../modules/jobs/jobs.js").JobProgress
  readonly result?: import("../../models/types.js").JsonValue
  readonly error?: { readonly code: string; readonly message: string }
  readonly retryAvailable?: boolean
  readonly attemptHistory?: readonly DashboardJobAttempt[]
}
export type DashboardJobRecurrence =
  | { readonly kind: 'interval'; readonly everyMs: number }
  | { readonly kind: 'calendar'; readonly cron: string }
export interface DashboardJobSchedule {
  readonly id: string
  readonly name: string
  readonly recurrence: DashboardJobRecurrence
  readonly everyMs?: number
  readonly cron?: string
  readonly timeZone: string
  readonly overlap: 'allow' | 'skip'
  readonly active: boolean
  readonly nextRunAt: string
  readonly lastRunAt?: string
}
export interface DashboardJobScheduleInput {
  readonly name: string
  readonly input: unknown
  readonly everyMs?: number
  readonly cron?: string
  readonly timeZone?: string
  readonly overlap?: 'allow' | 'skip'
}

export type DashboardPublicationScheduleStatus = 'scheduled' | 'publishing' | 'active' | 'unpublishing' | 'completed' | 'failed' | 'conflict' | 'expired' | 'cancelled' | 'modifying'
export interface DashboardPublicationSchedule {
  readonly id: string
  readonly model: string
  readonly documentId: string
  readonly locales: readonly string[]
  readonly action: 'publish' | 'unpublish'
  readonly startsAt: string
  readonly endsAt?: string
  readonly timeZone: string
  readonly expectedVersion: number
  readonly includeShared: boolean
  readonly status: DashboardPublicationScheduleStatus
  readonly createdBy: string
  readonly startExecution?: DashboardJobExecution
  readonly endExecution?: DashboardJobExecution
  readonly failure?: { readonly code: string; readonly message: string }
  readonly result?: import("../../models/types.js").JsonValue
  readonly createdAt: string
  readonly updatedAt: string
  readonly version: number
  readonly generation: number
}
export interface DashboardPublicationScheduleInput {
  readonly model: string
  readonly documentId: string
  readonly action: 'publish' | 'unpublish'
  readonly locales: readonly string[]
  readonly startsAt: string
  readonly endsAt?: string
  readonly timeZone: string
  readonly expectedVersion: number
  readonly includeShared: boolean
  readonly impactTokens: readonly { readonly locale?: string; readonly token: string }[]
}

export type DashboardContentReleaseStatus = 'draft' | 'scheduled' | 'executing' | 'completed' | 'failed' | 'conflict' | 'cancelled' | 'archived'
export interface DashboardContentReleaseEntry {
  readonly model: string
  readonly documentId: string
  readonly operation: 'publish' | 'unpublish'
  readonly locales: readonly string[]
  readonly expectedVersion: number
  readonly includeShared: boolean
  readonly revisionIds?: readonly string[]
}
export interface DashboardContentRelease {
  readonly campaignCount?: number
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly status: DashboardContentReleaseStatus
  readonly entries: readonly DashboardContentReleaseEntry[]
  readonly scheduledAt?: string
  readonly timeZone?: string
  readonly executionId?: string
  readonly createdBy: string
  readonly failure?: { readonly code: string; readonly message: string }
  readonly result?: import("../../models/types.js").JsonValue
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
  readonly execution?: DashboardJobExecution
  readonly history?: readonly { readonly id: string; readonly status: 'running' | 'succeeded' | 'failed' | 'conflict' | 'cancelled'; readonly startedAt: string; readonly completedAt?: string; readonly error?: { readonly code: string; readonly message: string } }[]
}

export type DashboardCalendarEventType = 'publish' | 'unpublish' | 'release'
export type DashboardCalendarEventStatus = DashboardPublicationScheduleStatus | DashboardContentReleaseStatus
export interface DashboardCalendarEvent {
  readonly id: string
  readonly type: DashboardCalendarEventType
  readonly title: string
  readonly at: string
  readonly timeZone: string
  readonly status: DashboardCalendarEventStatus
  readonly models: readonly string[]
  readonly locales: readonly string[]
  readonly scheduleId?: string
  readonly releaseId?: string
  readonly model?: string
  readonly documentId?: string
  readonly documentTitle?: string
  readonly boundary?: 'start' | 'end'
  readonly version?: number
}

export interface DashboardDisplayText {
  readonly label?: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly singular?: LocalizedDashboardText
  readonly plural?: LocalizedDashboardText
  readonly conditionDescription?: LocalizedDashboardText
}

export interface DashboardField {
  readonly dashboardText?: DashboardDisplayText
  readonly name: string
  readonly path: string
  readonly type: string
  readonly previousName?: string
  readonly dataType: string
  readonly resultType?: import("../../models/types.js").ComputationResultType
  readonly expression?: import("../../models/types.js").ComputationExpression
  readonly rendererModule?: string
  readonly localized: boolean
  readonly nullable?: boolean
  readonly required: boolean
  readonly requiredWhen?: import('../../models/types.js').FieldCondition
  readonly trackChanges?: boolean
  readonly encrypted?: true
  readonly sensitive?: true
  readonly publicContent?: { readonly public: boolean; readonly filter: boolean; readonly sort: boolean; readonly search: boolean }
  readonly unique?: boolean
  readonly readOnly?: boolean
  readonly defaultValue?: import("../../models/types.js").JsonValue
  readonly defaultFrom?: string
  readonly label?: string
  readonly description?: string
  readonly placeholder?: LocalizedDashboardText
  readonly prefix?: LocalizedDashboardText
  readonly suffix?: LocalizedDashboardText
  readonly pattern?: string
  readonly imageMap?: import('../../models/image-map-config.js').ImageMapConfig
  readonly measurement?: import('../../models/measurement.js').MeasurementConfig & { readonly precision: number }
  readonly telephone?: import('../../models/telephone.js').TelephoneOptions
  readonly admin?: import('../../models/telephone.js').TelephonePresentation & Omit<import("../../models/types.js").FieldAdminConfig, 'conditionDescription' | 'section'> & {
    readonly conditionDescription?: string
    readonly section?: { readonly id: string; readonly label: string; readonly description?: string; readonly dashboardText?: DashboardDisplayText }
  }
  readonly options?: readonly { readonly label: string; readonly value: string; readonly dashboardText?: DashboardDisplayText }[]
  readonly optionSource?: { readonly path: string; readonly dependsOn: readonly string[] }
  readonly optionsFrom?: import("../../models/types.js").DynamicOptionsSource
  readonly relationTo?: string
  readonly nativeUserDirectory?: true
  readonly targets?: readonly string[]
  readonly variants?: readonly { readonly id: string; readonly label: LocalizedDashboardText; readonly valueType: 'string' | 'number' | 'boolean' }[]
  readonly allowedHosts?: readonly string[]
  readonly hasMany?: boolean
  readonly assignment?: 'non-overlapping'
  readonly filter?: import("../../models/types.js").RelationshipFilter
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly precision?: number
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
  readonly unit?: 'seconds' | 'minutes' | 'hours'
  readonly scale?: number
  readonly roundingMode?: import("../../models/exact-number.js").DecimalRoundingMode
  readonly minValue?: string
  readonly maxValue?: string
  readonly currencies?: readonly string[]
  readonly richTextFeatures?: readonly string[]
  readonly excludedRichTextFeatures?: readonly string[]
  readonly fields?: readonly DashboardField[]
  readonly blocks?: readonly { readonly id: string; readonly label?: string; readonly description?: string; readonly icon?: import("../../models/types.js").BlockIcon; readonly dashboardText?: DashboardDisplayText; readonly summary?: readonly string[]; readonly fields: readonly DashboardField[] }[]
  readonly columns?: readonly DashboardField[]
  readonly allowedColumnTypes?: readonly import("../../models/types.js").TableColumnType[]
  readonly maxColumns?: number
}

export interface DashboardModelAdmin {
  readonly views?: Readonly<Partial<Record<'list' | 'detail' | 'create', {
    readonly metadata: { readonly title: LocalizedDashboardText }
  }>>>
  readonly tabs?: readonly { readonly id: string; readonly label: string; readonly description?: string; readonly dashboardText?: DashboardDisplayText; readonly fields: readonly string[] }[]
  readonly columns?: readonly { readonly field: string; readonly label?: string; readonly dashboardText?: DashboardDisplayText; readonly visible?: boolean; readonly width?: 'compact' | 'standard' | 'wide'; readonly thumbnail?: string }[]
  readonly layout?: readonly (
    | { readonly type: 'preview' | 'statistic' | 'badge' | 'progress'; readonly id: string; readonly field: string; readonly label: LocalizedDashboardText }
    | { readonly type: 'row'; readonly legend?: LocalizedDashboardText; readonly collapsible?: boolean; readonly aside?: true; readonly fields: readonly string[]; readonly columns?: 2 | 3 | 4 }
    | { readonly type: 'heading'; readonly id: string; readonly label: string; readonly description?: string; readonly dashboardText?: DashboardDisplayText }
    | { readonly type: 'divider'; readonly id: string }
    | { readonly type: 'notice'; readonly id: string; readonly title: string; readonly body: string; readonly dashboardText?: { readonly title: LocalizedDashboardText; readonly body: LocalizedDashboardText }; readonly tone?: 'info' | 'warning' | 'success' }
    | { readonly type: 'extension'; readonly id: string; readonly extension: string; readonly props?: import("../../models/types.js").JsonValue }
  )[]
}

export interface DashboardModel {
  readonly presentation?: boolean
  readonly coverageSource?: string
  readonly dashboardText?: DashboardDisplayText
  readonly admin?: DashboardModelAdmin
  readonly manualOrderField?: string
  readonly id: string
  readonly label: string
  readonly singleton: boolean
  readonly localization: 'none' | 'field' | 'document'
  /** Present for localized models in runtime bootstrap; absent for source-only UI fixtures. */
  readonly localePolicy?: ModelLocalePolicy
  readonly effectiveLocales?: readonly string[]
  readonly publishing: boolean
  readonly system?: import('../../models/defaults.js').ModelDefaults['system']
  readonly lifecycle?: import('../../models/lifecycle.js').CompiledLifecycle
  readonly contentPublic?: boolean
  readonly description?: string
  readonly labels?: { readonly singular: string; readonly plural: string }
  readonly upload?: { readonly defaultDestination?: string; readonly destinations?: readonly string[]; readonly mimeTypes: readonly string[]; readonly maxSizeBytes: number }
  readonly fields: readonly DashboardField[]
  readonly titleField?: string
  readonly searchable?: boolean
  readonly hierarchy?: true
  readonly orderable?: true
  readonly path?: { readonly mode: 'slug' | 'path' }
  readonly inverseRelations?: readonly { readonly name: string; readonly model: string; readonly field: string }[]
  /** Server-derived human capabilities. Omitted for the protected Super Admin and legacy browser fixtures. */
  readonly access?: { readonly read: boolean; readonly organize?: boolean; readonly create: boolean; readonly update: boolean; readonly trash: boolean; readonly publication: boolean; readonly unpublish?: boolean; readonly discard?: boolean; readonly published: boolean; readonly revisions: boolean; readonly revisionRestore?: boolean; readonly mediaUpload?: boolean; readonly mediaDelete?: boolean; readonly mediaUsage?: boolean }
}

export interface HierarchyPlacement {
  readonly id: string
  readonly parentId: string | null
  readonly rank: number
}

export interface HierarchyNode extends HierarchyPlacement {
  readonly title: string
  readonly icon: string | null
  readonly path: string | null
}

export interface HierarchySnapshot {
  readonly mode: 'global' | 'per-locale'
  readonly version: number
  readonly nodes: readonly HierarchyNode[]
}

export interface DashboardBootstrap {
  readonly presentationUrl?: string
  readonly presentationBreakpoints?: readonly number[]
  readonly avatars?: boolean
  readonly teamActivity?: readonly { id: string; name: string; avatar?: string; lastActive?: string }[]
  readonly dashboardI18n?: DashboardI18nResources
  readonly authentication?: AuthenticationState
  /** True only when the authenticated human has the protected Super Admin grant. */
  readonly administrator?: boolean
  /** Current native grants for this human, used only to present permission-gated Dashboard destinations. */
  readonly permissions?: readonly string[]
  readonly dashboardSearch?: boolean
  readonly dashboardEditorialFeed?: boolean
  readonly jobStorage?: boolean
  readonly serverMediaProcessing?: boolean
  readonly uploadTransport?: { readonly id: string }
  readonly queryPlayground?: boolean
  readonly queryPlaygroundScope?: string
  /** Non-secret session row identity, never the authentication token. */
  readonly sessionRow?: string
  readonly accessScope?: string
  readonly workspaceIdentity?: string
  readonly dashboardModules?: readonly string[]
  readonly jobs?: readonly { readonly name: string; readonly owner?: string; readonly adminInput: boolean }[]
  readonly recoveryIdentity?: string
  readonly cursorAvailable?: boolean
  readonly mutationsAllowed?: boolean
  readonly permanentDeletionAllowed?: boolean
  /** A translation adapter is configured and local mutations are allowed. Reveals nothing else about the adapter. */
  readonly translationAvailable?: boolean
  readonly backgroundContentTransfer?: boolean
  readonly comments?: boolean
  readonly project: ProjectLocalizationState
  readonly projectInitialized: boolean
  readonly setupAvailable: boolean
  readonly locales: readonly string[]
  readonly localeMetadata?: Readonly<Record<string, { readonly label?: string; readonly group?: string; readonly flag?: string; readonly flagUrl?: string; readonly direction?: 'ltr' | 'rtl' }>>
  readonly defaultLocale?: string
  readonly models: readonly DashboardModel[]
}

export interface DashboardDocument {
  readonly [key: string]: unknown
  readonly id: string
  readonly localeId?: string
  readonly locale?: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly version?: number
  readonly status?: 'draft' | 'published' | 'modified'
  readonly publishedAt?: string
  readonly hasLocalizedChanges?: boolean
  readonly hasSharedChanges?: boolean
  /** Server-evaluated record-level actions for this exact document and request context. */
  readonly recordCapabilities?: DashboardRecordCapabilities
}

export interface DashboardRecordCapabilities {
  readonly update: boolean
  readonly delete: boolean
  readonly restore: boolean
  readonly publish: boolean
  readonly unpublish: boolean
}

export interface DashboardFindResult {
  readonly results: readonly DashboardDocument[]
  readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>
  readonly coverage?: Readonly<Record<string, import("../../../../modules/content/types.js").TranslationCoverage>>
  readonly translations: Readonly<Record<string, number>>
  readonly lifecycle?: Readonly<Record<string, import("../../../../modules/content/types.js").LifecycleMetadata>>
}

export interface DashboardRevision {
  readonly id: string
  readonly model: string
  readonly documentId: string
  readonly locale?: string
  readonly operation: string
  readonly version: number
  readonly actorId?: string
  readonly changedFields?: readonly string[]
  readonly checkpoint?: { readonly name: string; readonly createdAt: string; readonly creator?: string }
  readonly unavailablePaths?: readonly string[]
  readonly snapshot?: Readonly<Record<string, unknown>>
  readonly createdAt: string
}

export interface DashboardRevisionResult {
  readonly results: readonly DashboardRevision[]
  readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>
}

export interface DashboardComparisonResult {
  readonly left: { readonly label: string; readonly snapshot: Readonly<Record<string, unknown>> | null; readonly unavailablePaths?: readonly string[]; readonly stage?: 'draft' | 'published' }
  readonly right: { readonly label: string; readonly snapshot: Readonly<Record<string, unknown>> | null; readonly unavailablePaths?: readonly string[]; readonly stage?: 'draft' | 'published' }
  readonly scope: 'all' | 'shared' | 'localized'
  readonly diff: import("../../../../modules/content/diff.js").ContentDiff
}

export interface DashboardActivityRecord {
  readonly id: string
  readonly operationId: string
  readonly correlationId?: string
  readonly action: string
  readonly actor: { readonly type: 'user' | 'system' | 'integration' | 'unknown'; readonly id?: string | null }
  readonly source: 'studio' | 'local-api' | 'system'
  readonly resource: { readonly type: string; readonly model?: string; readonly id: string }
  readonly locale?: string
  readonly scope?: 'shared' | 'localized' | 'document'
  readonly versionBefore?: number
  readonly versionAfter?: number
  readonly changedFields: readonly string[]
  readonly changes: readonly import("../../models/types.js").JsonValue[]
  readonly revisionReferences: readonly string[]
  readonly createdAt: string
}
export interface DashboardActivityResult {
  readonly results: readonly DashboardActivityRecord[]
  readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>
}

export interface DashboardTranslationDetails {
  readonly id: string
  readonly translations: readonly { readonly locale: string; readonly localeId: string }[]
  readonly lifecycle?: import("../../../../modules/content/types.js").LifecycleMetadata
}

export interface DashboardDocumentResult {
  readonly mutationVersion?: number
  readonly workspace?: import("../../../../modules/content/types.js").LocalizationWorkspace
  readonly document: DashboardDocument | null
  readonly translations: readonly { readonly locale: string; readonly localeId: string }[]
  readonly lifecycle?: import("../../../../modules/content/types.js").LifecycleMetadata
}

export interface DashboardMediaMetadata {
  readonly contentType: string
  readonly filename: string
  readonly size: number
  readonly createdAt: string
  readonly kind: 'image' | 'video' | 'audio' | 'file'
  readonly width?: number
  readonly height?: number
  readonly duration?: number
  readonly format?: string
  readonly orientation?: number
  readonly rotation?: number
  readonly videoCodec?: string
  readonly audioCodec?: string
  readonly trackCount?: number
}

export interface DashboardErrorBody {
  readonly error: {
    readonly code: string
    readonly message: string
    readonly params?: import("../../errors.js").OperationParameters
    readonly presentation?: import("../../errors.js").OperationMessage
    readonly errorReason?: import("../../errors.js").OperationErrorReason
    readonly issues?: readonly import("../../errors.js").FieldIssue[]
    readonly validationIssues?: readonly import("../../errors.js").ValidationIssue[]
    readonly validation?: import("../../errors.js").FieldValidation
  }
}

/** What a browser needs to know about authentication before any privileged data is available. */
export interface AuthenticationState {
  readonly localProvisioning?: boolean
  readonly status: 'authenticated' | 'signed-out' | 'setup-required' | 'forbidden' | 'unavailable'
  /** Password recovery by email is configured. Without it no recovery controls are shown. */
  readonly recovery: boolean
  /** Sign-in email codes are configured with a delivering adapter. */
  readonly emailOtp: boolean
  readonly signInMethods?: readonly { readonly id: string; readonly label: string }[]
  readonly requireEmailCode?: boolean
  readonly minPasswordLength: number
  readonly account?: { readonly name: string; readonly email: string }
}

/** Thrown by the bootstrap request when the browser is not an authenticated administrator. */
export class DashboardAuthRequiredError extends Error {
  constructor(readonly state: AuthenticationState, readonly projectInitialized: boolean, readonly setupAvailable: boolean) {
    super('Authentication is required.')
    this.name = 'DashboardAuthRequiredError'
  }
}

export class DashboardRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: readonly import("../../errors.js").FieldIssue[] = [],
    readonly validation?: import("../../errors.js").FieldValidation,
    readonly params?: import("../../errors.js").OperationParameters,
    readonly presentation?: import("../../errors.js").OperationMessage,
    readonly errorReason?: import("../../errors.js").OperationErrorReason,
    readonly validationIssues: readonly import("../../errors.js").ValidationIssue[] = [],
    readonly outcome?: import("../../errors.js").OperationOutcome,
    readonly requestId?: string,
  ) {
    super(message)
    this.name = 'DashboardRequestError'
  }
}

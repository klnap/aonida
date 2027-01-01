import type { ImpactInput, ImpactResult, IntegrityIssue, IntegrityTarget, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from './integrity-types.js'
import type { Dependency } from './integrity.js'
import type { JsonValue } from 'aonida/models'
import type { CommentAnchor } from '../comments/types.js'

export type LocalDocument = Readonly<Record<string, JsonValue> & {
  id: string
  localeId?: string
  locale?: string
  createdAt: string
  updatedAt: string
  version?: number
  status?: 'draft' | 'published' | 'modified' | 'missing'
  publishedAt?: string
  hasLocalizedChanges?: boolean
  hasSharedChanges?: boolean
}>

export interface OperationContext {
  /** Trusted server-side namespaced action override for a single content mutation. */
  readonly action?: string
  readonly operationId?: string
  readonly correlationId?: string
  readonly source?: 'studio' | 'local-api' | 'system'
  readonly actor?: { readonly type: 'user' | 'system' | 'integration' | 'unknown'; readonly id?: string | null }
  /** Server-derived identity attributes used only by native record access rules. */
  readonly authorization?: {
    readonly roles: readonly string[]
    readonly permissions: readonly string[]
    readonly superAdmin: boolean
    readonly models?: '*' | readonly string[]
    readonly locales?: '*' | readonly string[]
    /** Legacy Secret Keys without field restrictions still respect model and locale scopes. */
    readonly unrestrictedSecretFields?: true
  }
}

export type LifecycleStatus = 'draft' | 'published' | 'modified' | 'missing'

export interface LifecycleLocaleMetadata {
  readonly locale: string
  readonly localeId?: string
  readonly working: boolean
  readonly published: boolean
  readonly status: LifecycleStatus
  readonly publishedAt?: string
  readonly hasLocalizedChanges: boolean
  readonly hasSharedChanges: boolean
  readonly hasHierarchyChanges?: boolean
}

export interface LifecycleMetadata {
  readonly id: string
  readonly version: number
  readonly status: LifecycleStatus
  readonly publishedAt?: string
  readonly hasLocalizedChanges: boolean
  readonly hasSharedChanges: boolean
  readonly locales: readonly LifecycleLocaleMetadata[]
  readonly publicationIssues?: readonly import("aonida/errors").FieldIssue[]
}

export interface FieldCondition {
  readonly lessThan?: JsonValue
  readonly lessThanOrEqual?: JsonValue
  readonly greaterThan?: JsonValue
  readonly greaterThanOrEqual?: JsonValue
  readonly eq?: JsonValue
  readonly ne?: JsonValue
  readonly gt?: JsonValue
  readonly gte?: JsonValue
  readonly lt?: JsonValue
  readonly lte?: JsonValue
  readonly in?: readonly JsonValue[]
  readonly notIn?: readonly JsonValue[]
  readonly contains?: string
  readonly notContains?: string
  readonly startsWith?: string
  readonly endsWith?: string
  readonly containsInsensitive?: string
  readonly isNull?: boolean
}

export type ReferenceFilter =
  | { readonly some: Where; readonly none?: never; readonly every?: never }
  | { readonly none: Where; readonly some?: never; readonly every?: never }
  | { readonly every: Where; readonly some?: never; readonly none?: never }

export interface Where {
  readonly and?: readonly Where[]
  readonly or?: readonly Where[]
  readonly [field: string]: FieldCondition | ReferenceFilter | Where | readonly Where[] | undefined
}

export type TranslationFilter = 'missing' | 'exists' | 'published' | 'unpublished'

export interface LocalizationWorkspace {
  readonly id: string
  readonly version?: number
  readonly shared: Readonly<Record<string, JsonValue>> | null
  readonly locales: readonly LocalizationVariant[]
  readonly hasSharedChanges: boolean
  readonly sourceLocale?: string
}

export interface TranslationCoverage {
  readonly applicable: number
  readonly translated: number
  readonly reviewed: number
  readonly outdated: number
  readonly unreviewed: number
}

export interface LocalizationVariant {
  readonly coverage?: TranslationCoverage
  readonly locale: string
  readonly hasHierarchyChanges?: boolean
  readonly values: Readonly<Record<string, JsonValue>> | null
  readonly status: LifecycleStatus
  readonly published: boolean
  readonly hasLocalizedChanges?: boolean
  readonly started: boolean
  readonly required: number
  readonly complete: number
  readonly issues: readonly import("aonida/errors").FieldIssue[]
  readonly reviews?: Readonly<Record<string, TranslationReviewState>>
}

export interface TranslationReviewState {
  readonly status: 'not-reviewed' | 'up-to-date' | 'review-needed' | 'source-unavailable'
  readonly baseline?: string
  readonly previousRevision?: string
}

export interface TranslationReviewInput {
  readonly additional?: readonly { readonly field: string; readonly baseline: string }[]
  readonly model: string
  readonly id: string
  readonly locale: string
  readonly field: string
  readonly baseline: string
  readonly expectedVersion: number
  readonly context?: OperationContext
}

export interface FindInput {
  readonly perspective?: ({ readonly release: string; readonly version?: number; readonly layers?: never }
    | { readonly layers: readonly { readonly release: string; readonly version: number }[]; readonly release?: never; readonly version?: never })
    & { readonly depth?: number; readonly fallback?: boolean }
  readonly units?: Readonly<Record<string, import('aonida/models/unit-conversion').MeasurementUnit>>
  readonly search?: string
  readonly tags?: import('aonida/contracts/dashboard').TagFilter
  readonly model: string
  readonly locale?: string
  readonly where?: Where
  readonly sort?: string | readonly string[]
  readonly pagination?: import('@aonida/sdk/contracts').PaginationInput
  readonly stage?: 'draft' | 'published'
  readonly publication?: 'draft' | 'published' | 'modified'
  readonly allLocales?: boolean
  readonly translation?: TranslationFilter
  readonly context?: OperationContext
}

export type AggregateInput = Omit<FindInput, 'sort' | 'pagination' | 'allLocales' | 'units'> &
  { readonly dimension?: string } & (
    | { readonly aggregate: 'count'; readonly field?: never }
    | { readonly aggregate: 'countDistinct' | 'sum' | 'avg' | 'min' | 'max'; readonly field: string }
  )

export type AggregateValue = number | string | null
export type AggregateResult = AggregateValue | readonly {
  readonly key: string | number | boolean | null
  readonly value: AggregateValue
}[]

export type FindResult = import('@aonida/sdk/contracts').Paginated<LocalDocument, import('@aonida/sdk/contracts').PaginationInput>

export interface TranslationCounts {
  readonly coverage?: TranslationCoverage
  readonly id: string
  readonly available: number
}

export interface TranslationDetails {
  readonly id: string
  readonly translations: readonly { readonly locale: string; readonly localeId: string }[]
  readonly lifecycle?: LifecycleMetadata
}

export interface CreateInput {
  /** The Dashboard's explicit duplicate-draft command. */
  readonly duplicate?: true
  readonly model: string
  /** Optional server-selected document identity; callers normally omit this. */
  readonly id?: string
  readonly parentId?: string | null
  /** Placement locale for a hierarchy whose content fields are shared. */
  readonly hierarchyLocale?: string
  readonly locale?: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
  readonly data: Readonly<Record<string, JsonValue>>
  readonly mode?: 'draft' | 'autosave'
  readonly context?: OperationContext
}

export interface CreateLocaleInput {
  readonly explicitOnly?: boolean
  /** Explicit server-side command against the locked current row, never a client read-modify-write. */
  readonly atomic?: true
  readonly model: string
  readonly id: string
  readonly locale: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedVersion?: number
  readonly context?: OperationContext
}

export interface FindByIdInput {
  readonly impactToken?: string
  /** Explicit server-side command against the locked current row, never a client read-modify-write. */
  readonly atomic?: true
  readonly model: string
  readonly id: string
  readonly locale?: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
  readonly stage?: 'draft' | 'published'
  readonly expectedVersion?: number
  readonly context?: OperationContext
}

export interface UpdateInput extends FindByIdInput {
  /** Permit a stale patch only when all intervening changes are proven disjoint. */
  readonly mergeDisjoint?: true
  /** Server-bound session and editor proof, never copied from a request body. */
  readonly editor?: import('./persistence.js').EditorIdentity
  readonly scope?: 'shared' | 'localized'
  /** Optional media editing precondition for non-publishing upload records. */
  readonly expectedUpdatedAt?: string
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedVersion?: number
  readonly mode?: 'draft' | 'autosave'
  /** Internal Rich Text anchor updates committed with this source version. */
  readonly selectionMappingKeys?: readonly string[]
  readonly authorizeSelectionMapping?: (anchor: Exclude<CommentAnchor, { scope: 'document' }>) => boolean | Promise<boolean>
  readonly selectionMappings?: readonly { readonly key: string; readonly threadId: string; readonly selection: { readonly start: { readonly blockId: string; readonly offset: number }; readonly end: { readonly blockId: string; readonly offset: number }; readonly quote: string; readonly before: string; readonly after: string } | null }[]
}

export interface SingletonUpdateInput {
  /** Explicit server-side command against the locked current row, never a client read-modify-write. */
  readonly atomic?: true
  readonly model: string
  readonly locale?: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedVersion?: number
  readonly mode?: 'draft' | 'autosave'
  readonly context?: OperationContext
}

export interface LifecycleInput {
  readonly impactToken?: string
  readonly model: string
  readonly id: string
  readonly locale?: string
  readonly expectedVersion?: number
  readonly includeShared?: boolean
  readonly context?: OperationContext
}

export interface PublishAllInput {
  readonly impactToken?: string
  readonly model: string
  readonly id: string
  readonly expectedVersion: number
  readonly confirmShared?: boolean
  readonly context?: OperationContext
}

export interface PublishAllResult {
  readonly version: number
  readonly publishedLocales: readonly string[]
  readonly sharedChanged: boolean
}

export interface RevisionQueryInput {
  readonly model: string
  readonly id: string
  readonly locale?: string
  readonly pagination?: import('@aonida/sdk/contracts').PaginationInput
  readonly includeSummaries?: boolean
  readonly context?: OperationContext
}

export interface RevisionCheckpoint {
  readonly name: string
  readonly createdAt: string
  readonly creator?: string
}

export interface RevisionReference {
  readonly model: string
  readonly id: string
  readonly revisionId: string
  readonly context?: OperationContext
}

export interface RevisionDocument {
  readonly id: string
  readonly model: string
  readonly documentId: string
  readonly locale?: string
  readonly operation: string
  readonly version: number
  readonly actorId?: string
  readonly changedFields?: readonly string[]
  readonly checkpoint?: RevisionCheckpoint
  readonly unavailablePaths?: readonly string[]
  readonly snapshot?: Readonly<Record<string, JsonValue>>
  readonly createdAt: string
}

export type RevisionFindResult = import('@aonida/sdk/contracts').Paginated<RevisionDocument, import('@aonida/sdk/contracts').PaginationInput>

export interface ActivityQueryInput {
  readonly resourceType?: string
  readonly resourceModel?: string
  readonly resourceId?: string
  readonly locale?: string
  readonly shared?: boolean
  readonly action?: string
  readonly changedField?: string
  readonly fieldIdentity?: readonly string[]
  readonly from?: string
  readonly to?: string
  readonly pagination?: import('@aonida/sdk/contracts').PaginationInput
  readonly context?: OperationContext
}
export interface RecordActivityInput {
  readonly action: string
  readonly resource: { readonly type: string; readonly id: string; readonly model?: string }
  readonly context?: OperationContext
  readonly locale?: string
  readonly scope?: 'shared' | 'localized' | 'document'
  readonly versionBefore?: number
  readonly versionAfter?: number
  readonly changedFields?: readonly string[]
  readonly changes?: readonly JsonValue[]
  /** Field paths whose before/after values must be redacted before persistence. */
  readonly redactFields?: readonly string[]
}
export interface ActivityRecord {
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
  readonly changes: readonly JsonValue[]
  readonly revisionReferences: readonly string[]
  readonly createdAt: string
}
export type ActivityFindResult = import('@aonida/sdk/contracts').Paginated<ActivityRecord, import('@aonida/sdk/contracts').PaginationInput>

export interface RestoreRevisionInput extends LifecycleInput {
  readonly revisionId: string
  readonly includeShared?: boolean
  /** Skip these snapshot fields explicitly, retaining current values where present. */
  readonly keepCurrent?: readonly string[]
  /** Explicit current-schema replacements; use null to clear an optional field. */
  readonly replacements?: Readonly<Record<string, JsonValue>>
}

export interface RevisionRestorePreview {
  readonly effect: 'draft' | 'immediate'
  readonly changes: readonly Pick<import('./diff.js').ContentChange, 'path' | 'kind' | 'scope'>[]
  readonly issues: readonly import('aonida/errors').FieldIssue[]
  readonly impactToken?: string
}

export interface DeleteLocaleInput {
  /** Explicit server-side command against the locked current row, never a client read-modify-write. */
  readonly atomic?: true
  readonly model: string
  readonly id: string
  readonly locale: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
  readonly expectedVersion?: number
  readonly context?: OperationContext
}

export interface RecordAccessCheckInput {
  readonly operation: import("../auth/record-access.js").RecordAccessOperation
  readonly model: string
  readonly id?: string
  readonly locale?: string
  /** Evaluate the policy against the parent and an empty locale when preparing a new draft translation. */
  readonly allowMissingLocale?: boolean
  readonly stage?: 'draft' | 'published'
  readonly data?: Readonly<Record<string, JsonValue>>
  readonly context?: OperationContext
}

export interface LocalTransactionAPI {
  /** @internal Runs participating application work inside this transaction's admission and failure scope. */
  participate<T>(operation: () => T | Promise<T>): Promise<T>
  /** @internal Evaluate record visibility without treating a denied match as a failed operation. */
  hasRecordAccess(input: RecordAccessCheckInput): Promise<boolean>
  /** Apply the same authoritative record condition used by Local API operations; use inside transactions for module mutations. */
  assertRecordAccess(input: RecordAccessCheckInput): Promise<void>
  previewImpact(input: ImpactInput): Promise<ImpactResult>
  inspectDependencies(input: IntegrityTarget & { readonly stage: 'draft' | 'published'; readonly direction: 'incoming' | 'outgoing'; readonly page?: number; readonly context?: OperationContext }): Promise<{ readonly entries: readonly Dependency[]; readonly complete: boolean; readonly unsupported: boolean; readonly hasMore: boolean }>
  inspectQuality(input: IntegrityTarget & { readonly allLocales?: boolean; readonly stage: 'draft' | 'published'; readonly context?: OperationContext }): Promise<readonly IntegrityIssue[]>
  listTrash(input: { readonly model?: string; readonly query?: string; readonly pagination?: import('@aonida/sdk/contracts').PaginationInput; readonly context?: OperationContext }): Promise<import('@aonida/sdk/contracts').Paginated<TrashEntry, import('@aonida/sdk/contracts').PaginationInput>>
  restoreTrash(input: RestoreTrashInput): Promise<boolean>
  purgeTrash(input: PurgeTrashInput): Promise<PurgeTrashResult>

  create(input: CreateInput): Promise<LocalDocument>
  createLocale(input: CreateLocaleInput): Promise<LocalDocument>
  find(input: FindInput): Promise<FindResult>
  findOne(input: Omit<FindInput, 'pagination'>): Promise<LocalDocument | null>
  findById(input: FindByIdInput & Pick<FindInput, 'perspective'>): Promise<LocalDocument | null>
  update(input: UpdateInput | SingletonUpdateInput): Promise<LocalDocument>
  delete(input: FindByIdInput): Promise<boolean>
  deleteLocale(input: DeleteLocaleInput): Promise<boolean>
  aggregate(input: AggregateInput): Promise<AggregateResult>
  count(input: Omit<FindInput, 'sort' | 'pagination'>): Promise<number>
  get(input: Pick<FindInput, 'perspective'> & { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }): Promise<LocalDocument | null>
  getSingletonIdentity(input: { readonly model: string; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }): Promise<{ readonly id: string; readonly version?: number } | null>
  getTranslationCounts(input: { readonly reviewLocale?: string; readonly model: string; readonly ids: readonly string[]; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }): Promise<readonly TranslationCounts[]>
  getLocalization(input: { readonly model: string; readonly id: string; readonly stage?: 'draft' | 'published'; readonly includeReviews?: boolean; readonly context?: OperationContext }): Promise<LocalizationWorkspace | null>
  reviewTranslation(input: TranslationReviewInput): Promise<void>
  getTranslations(input: { readonly model: string; readonly id: string; readonly includeLifecycle?: boolean; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }): Promise<TranslationDetails | null>
  getLifecycleMetadata(input: { readonly model: string; readonly ids: readonly string[]; readonly locale?: string; readonly publicationPreview?: 'selected' | 'all'; readonly includeShared?: boolean; readonly context?: OperationContext }): Promise<readonly LifecycleMetadata[]>
  publish(input: LifecycleInput): Promise<LocalDocument>
  publishAll(input: PublishAllInput): Promise<PublishAllResult>
  unpublish(input: LifecycleInput): Promise<boolean>
  discardDraft(input: LifecycleInput): Promise<LocalDocument>
  findRevisions(input: RevisionQueryInput): Promise<RevisionFindResult>
  findRevision(input: RevisionReference): Promise<RevisionDocument | null>
  getRevisionCheckpoint(input: RevisionReference): Promise<RevisionCheckpoint | null>
  setRevisionCheckpoint(input: RevisionReference & { readonly name: string | null; readonly context?: OperationContext }): Promise<RevisionCheckpoint | null>
  findActivity(input: ActivityQueryInput): Promise<ActivityFindResult>
  recordActivity(input: RecordActivityInput): Promise<ActivityRecord>
  restoreRevision(input: RestoreRevisionInput): Promise<LocalDocument>
  previewRevisionRestore(input: RestoreRevisionInput): Promise<RevisionRestorePreview>
}

export interface LocalAPI extends LocalTransactionAPI {
  transaction<T>(callback: (transaction: LocalTransactionAPI, database: import("../../aonida/src/database/types.js").DatabaseTransaction) => Promise<T>): Promise<T>
  /** Explicitly rebuilds one model's reverse-reference projection while blocking writes to that model. */
  reindexReferences(input: { readonly model: string; readonly context: OperationContext }): Promise<{ readonly model: string; readonly documents: number; readonly references: number }>
}

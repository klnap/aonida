import type { CompiledSchema } from '../schema.js'
import type { JsonValue } from '../types.js'
import type { TransferArtifactDatabaseOperations } from './transfer-artifacts.js'

export type DatabaseValue = JsonValue
export type DocumentData = Readonly<Record<string, DatabaseValue>>

export interface ContentLocale {
  readonly code: string
  readonly label: string
  readonly direction: 'ltr' | 'rtl'
  readonly flag?: string
}

/** Runtime model policy. A missing persisted selection is the dynamic `all` policy. */
export type ModelLocalePolicy =
  | { readonly mode: 'all' }
  | { readonly mode: 'selected'; readonly locales: readonly string[] }

/** The database stores only explicit selections; absent models resolve to `all`. */
export interface PersistedModelLocaleSelection {
  readonly model: string
  readonly locales: readonly string[]
}

export interface ProjectLocalizationState {
  readonly initialized: boolean
  readonly projectName?: string
  readonly defaultLocale?: string
  readonly initializedAt?: string
  /** Project default used only when creating schedules without an explicit zone. */
  readonly defaultSchedulingTimeZone?: string
  readonly locales: readonly ContentLocale[]
  readonly modelLocaleSelections: readonly PersistedModelLocaleSelection[]
}

/** Low-level persistence operations for the single, database-backed project locale registry. */
export interface LocalizationDatabaseOperations {
  read(): Promise<ProjectLocalizationState>
  setDefaultSchedulingTimeZone(timeZone: string): Promise<ProjectLocalizationState>
  /** Transaction-scoped lock shared by content writes and exclusive for locale deletion. */
  lockLocale(code: string, exclusive: boolean): Promise<void>
  /** Serializes initialization and project-level locale/default changes. */
  lockConfiguration(exclusive: boolean): Promise<void>
  /** Serializes policy changes against localized writes for one stable model identity. */
  lockModelLocalePolicy(model: string, exclusive: boolean): Promise<void>
  /** Finds one stored locale identity absent from the supplied registry snapshot, if any. */
  findUnregisteredStoredLocale(registeredCodes: readonly string[]): Promise<string | undefined>
  /** Detects existing document state before treating an empty registry as a fresh installation. */
  hasPersistedDocuments(): Promise<boolean>
  /** Checks protected content/history references. Presentation preferences and old Outbox events are excluded. */
  isLocaleInUse(code: string): Promise<boolean>
  /** Finds the first explicit selected-policy dependency on a locale. */
  findModelLocalePolicyUsing(code: string): Promise<string | undefined>
  /** Finds protected data/history for a model and locale without returning content. */
  findModelLocaleUsage(model: string, locale: string): Promise<'working-content' | 'published-content' | 'revision-history' | 'editorial-comments' | 'media-associations' | undefined>
  /** Replaces an explicit Selected policy; an empty selection is invalid. */
  setModelLocaleSelection(model: string, locales: readonly string[]): Promise<void>
  /** Removes explicit selection rows, restoring dynamic All. */
  resetModelLocaleSelection(model: string): Promise<void>
  initialize(input: { readonly projectName: string; readonly defaultLocale: string; readonly locales: readonly ContentLocale[] }): Promise<void>
  register(locale: ContentLocale): Promise<void>
  update(locale: ContentLocale): Promise<void>
  setDefault(code: string): Promise<void>
  delete(code: string): Promise<void>
}

export interface DatabaseCapabilities {
  readonly transactions: true
  readonly documentIdentity: true
  readonly localizedDocuments: boolean
  readonly singletonConstraints: true
}

export interface DocumentReference {
  readonly model: string
  readonly id: string
}

export interface LocalizedDocumentReference extends DocumentReference {
  readonly locale: string
}

export interface StoredDocument extends DocumentReference {
  readonly data: DocumentData
  readonly createdAt: string
  readonly updatedAt: string
  readonly version?: number
  readonly publishedAt?: string
}

export interface StoredLocalizedDocument extends LocalizedDocumentReference {
  readonly parentId: string
  readonly data: DocumentData
  readonly createdAt: string
  readonly updatedAt: string
  readonly version?: number
  readonly publishedAt?: string
}

export type QueryOperator = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'notIn' | 'contains' | 'notContains' | 'startsWith' | 'endsWith' | 'containsInsensitive' | 'isNull'
export interface DatabasePredicateCondition {
  readonly kind: 'condition'
  readonly path: readonly string[]
  readonly localized: boolean
  readonly operator: QueryOperator
  readonly value?: DatabaseValue | readonly DatabaseValue[]
}
export interface DatabasePredicateGroup {
  readonly kind: 'and' | 'or'
  readonly predicates: readonly DatabasePredicate[]
}
export type DatabasePredicate = DatabasePredicateCondition | DatabasePredicateGroup

export interface DatabaseSort {
  readonly path: readonly string[]
  readonly localized: boolean
  readonly direction: 'asc' | 'desc'
}

export interface StoredDocumentResult {
  readonly document: StoredDocument
  readonly localeDocument?: StoredLocalizedDocument
}

export interface DatabaseFindResult {
  readonly records: readonly StoredDocumentResult[]
  readonly totalDocs: number
}

export interface StoredTranslationCount {
  readonly id: string
  readonly count: number
}

export interface StoredTranslationDetails {
  readonly id: string
  readonly locales: readonly { readonly locale: string; readonly localeId: string }[]
}

export interface LifecycleLocaleSnapshot {
  readonly locale: string
  readonly working?: StoredLocalizedDocument
  readonly published?: StoredLocalizedDocument
}

export interface LifecycleDocumentSnapshot {
  readonly trashed?: boolean
  readonly id: string
  readonly working?: StoredDocument
  readonly published?: StoredDocument
  readonly locales: readonly LifecycleLocaleSnapshot[]
}

export interface StoredTrashEntry extends DocumentReference {
  readonly trashedAt: string
  readonly actorId?: string
}

export interface DatabaseContentIntegrity {
  lock(input: DocumentReference, exclusive: boolean): Promise<void>
  pageIds(input: { readonly model: string; readonly after?: string; readonly limit: number; readonly includeTrash?: boolean }): Promise<readonly string[]>
  listTrash(input: { readonly model?: string; readonly id?: string; readonly query?: string; readonly limit: number; readonly offset: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate; readonly deny?: boolean }[] }): Promise<{ readonly entries: readonly StoredTrashEntry[]; readonly total: number }>
  markTrash(input: StoredTrashEntry): Promise<void>
  clearTrash(input: DocumentReference): Promise<void>
  readTrashed(input: DocumentReference): Promise<LifecycleDocumentSnapshot | null>
  readonly permanentDeletion?: {
    wasDeleted(input: DocumentReference): Promise<boolean>
    ownedHistory(input: DocumentReference): Promise<{ revisions: number; checkpoints: number; comments: number; threads: number }>
    revisionPage(input: { model: string; excludeDocument?: string; after?: string; limit: number }): Promise<readonly RevisionRecord[]>
    removeEditorialData(input: DocumentReference): Promise<void>
  }
}

export interface DatabaseOperations {
  readonly redirects?: RedirectDatabaseOperations
  readonly hierarchy?: HierarchyDatabaseOperations
  readonly ordering?: OrderingDatabaseOperations
  readonly localization?: LocalizationDatabaseOperations
  readonly comments?: import('../../../modules/native/notifications/comments/storage.js').CommentStorage
  readonly media?: DatabaseMediaOperations
  readonly integrity?: DatabaseContentIntegrity
  createDocument(input: { readonly model: string; readonly id: string; readonly data: DocumentData }): Promise<DocumentReference>
  getDocument(input: DocumentReference & { readonly stage?: 'draft' | 'published' }): Promise<StoredDocument | null>
  /** Lock the logical record for policy-checked mutations in the active transaction. */
  lockDocument?(input: DocumentReference): Promise<void>
  updateDocument(input: DocumentReference & { readonly data: DocumentData }): Promise<StoredDocument>
  createLocalizedDocument(input: { readonly model: string; readonly parentId: string; readonly id: string; readonly locale: string; readonly data: DocumentData }): Promise<StoredLocalizedDocument>
  getLocalizedDocument(input: LocalizedDocumentReference): Promise<StoredLocalizedDocument | null>
  updateLocalizedDocument(input: LocalizedDocumentReference & { readonly data: DocumentData }): Promise<StoredLocalizedDocument>
  getDocumentWithLocale(input: LocalizedDocumentReference & { readonly stage?: 'draft' | 'published' }): Promise<StoredDocumentResult | null>
  getSingleton(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<StoredDocumentResult | null>
  findDocuments(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly allLocales?: boolean; readonly publication?: 'draft' | 'published' | 'modified'; readonly translation?: import('../../../modules/native/content/types.js').TranslationFilter; readonly where?: DatabasePredicate; readonly sort: readonly DatabaseSort[]; readonly limit: number; readonly offset: number }): Promise<DatabaseFindResult>
  getTranslationCounts(input: { readonly model: string; readonly ids: readonly string[]; readonly stage?: 'draft' | 'published' }): Promise<readonly StoredTranslationCount[]>
  getTranslations(input: { readonly model: string; readonly id: string; readonly stage?: 'draft' | 'published' }): Promise<StoredTranslationDetails>
  getLifecycleSnapshots(input: { readonly model: string; readonly ids: readonly string[]; readonly includeTrash?: boolean }): Promise<readonly LifecycleDocumentSnapshot[]>
  deleteDocument(input: DocumentReference): Promise<boolean>
  deleteLocalizedDocument(input: { readonly model: string; readonly parentId: string; readonly locale: string }): Promise<boolean>
  lockLifecycleDocument(input: DocumentReference): Promise<number>
  advanceLifecycleVersion(input: DocumentReference & { readonly expectedVersion: number }): Promise<number>
  writePublishedState(input: { readonly model: string; readonly id: string; readonly shared: DocumentData; readonly locale?: string; readonly localeId?: string; readonly localized?: DocumentData; readonly includeShared: boolean; readonly publishedAt: string }): Promise<void>
  deletePublishedLocale(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<boolean>
  listPublishedLocales(input: DocumentReference): Promise<readonly string[]>
  insertRevision(input: { readonly id: string; readonly model: string; readonly documentId: string; readonly scope: 'document' | 'shared' | 'locale'; readonly locale?: string; readonly operation: string; readonly version: number; readonly snapshot: DocumentData; readonly createdAt: string; readonly operationId?: string }): Promise<void>
  listRevisions(input: DocumentReference & { readonly locale?: string; readonly scope?: 'document' | 'shared' | 'locale'; readonly operationId?: string; readonly includeSnapshot?: boolean; readonly limit: number; readonly offset: number }): Promise<{ readonly docs: readonly (Omit<RevisionRecord, 'snapshot'> & { readonly snapshot?: DocumentData })[]; readonly totalDocs: number }>
  getRevision(input: DocumentReference & { readonly revisionId: string }): Promise<RevisionRecord | null>
  deleteRevisions(input: DocumentReference): Promise<void>
  insertOperationRecord(record: StoredOperationRecord): Promise<void>
  listOperationRecords(input: OperationRecordQuery): Promise<{ readonly docs: readonly StoredOperationRecord[]; readonly totalDocs: number }>
  getOperationRecord(input: { readonly id: string; readonly resourceType: string; readonly resourceModel?: string; readonly resourceId: string }): Promise<StoredOperationRecord | null>
}

export type HierarchyMode = 'global' | 'per-locale'
export interface HierarchyNode {
  readonly id: string
  readonly parentId: string | null
  readonly rank: number
  readonly mpath: string
  readonly icon: string | null
  readonly title?: string
  readonly path?: string | null
}
export interface HierarchySnapshot {
  readonly model: string
  readonly mode: HierarchyMode
  readonly version: number
  readonly nodes: readonly HierarchyNode[]
}
export interface HierarchyPlacement {
  readonly id: string
  readonly parentId: string | null
  readonly rank: number
}
export interface HierarchyDatabaseOperations {
  snapshot(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<HierarchySnapshot>
  save(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly placements?: readonly HierarchyPlacement[]; readonly icon?: { readonly id: string; readonly value: string | null } }): Promise<HierarchySnapshot>
  setMode(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly mode: HierarchyMode; readonly locales: readonly string[]; readonly referenceLocale?: string }): Promise<HierarchySnapshot>
  relatedIds(input: { readonly model: string; readonly id: string; readonly locale?: string; readonly sourceLocale?: string; readonly stage?: 'draft' | 'published'; readonly scope: 'direct' | 'subtree'; readonly sourceModel: string; readonly field: string }): Promise<readonly string[]>
  place(input: { readonly model: string; readonly id: string; readonly parentId: string | null; readonly locale?: string }): Promise<void>
  publish(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<boolean>
  unpublish(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<boolean>
  discardDraft(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<void>
  pending(input: { readonly model: string; readonly ids: readonly string[]; readonly locale?: string }): Promise<readonly string[]>
  validatePaths(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<void>
  guardTrash(input: { readonly model: string; readonly id: string }): Promise<void>
}

/** A ranking is identified by its collection, stable source key and context document identity. */
export interface OrderingIdentity {
  readonly model: string
  readonly source: string
  readonly contextId: string
}
export interface OrderingItem {
  readonly id: string
  readonly rank: string
  readonly title?: string
}
export interface OrderingSnapshot extends OrderingIdentity {
  readonly mode: HierarchyMode
  readonly locale?: string
  readonly version: number
  readonly modeVersion: number
  readonly total: number
  readonly items: readonly OrderingItem[]
}
export interface OrderingSource {
  readonly key: string
  readonly label: string
  readonly contextModel: string
  readonly field: string
  readonly direction: 'member-to-context' | 'context-to-member'
  readonly enabled: boolean
}
export interface OrderingSourcesSnapshot {
  readonly model: string
  readonly enabled: boolean
  readonly version: number
  readonly sources: readonly OrderingSource[]
}
export interface OrderingContext {
  readonly id: string
  readonly title: string
}
export interface OrderingDatabaseOperations {
  sources(input: { readonly model: string }): Promise<OrderingSourcesSnapshot>
  configureSources(input: { readonly model: string; readonly enabled: readonly string[]; readonly globalEnabled: boolean; readonly expectedVersion: number }): Promise<OrderingSourcesSnapshot>
  contexts(input: OrderingIdentity & { readonly search?: string; readonly offset: number; readonly limit: number }): Promise<{ readonly contexts: readonly OrderingContext[]; readonly total: number }>
  snapshot(input: OrderingIdentity & { readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly search?: string; readonly offset: number; readonly limit: number }): Promise<OrderingSnapshot>
  save(input: OrderingIdentity & { readonly locale?: string; readonly expectedVersion: number; readonly placements: readonly { readonly id: string; readonly beforeId?: string; readonly afterId?: string }[] }): Promise<OrderingSnapshot>
  setMode(input: OrderingIdentity & { readonly locale?: string; readonly mode: HierarchyMode; readonly locales: readonly string[]; readonly expectedVersion: number; readonly referenceLocale?: string }): Promise<OrderingSnapshot>
}

export interface RevisionRecord {
  readonly id: string
  readonly model: string
  readonly documentId: string
  readonly scope: 'document' | 'shared' | 'locale'
  readonly locale?: string
  readonly operation: string
  readonly operationId?: string
  readonly version: number
  readonly snapshot: DocumentData
  readonly createdAt: string
}

export interface StoredOperationRecord {
  readonly id: string
  readonly operationId: string
  readonly correlationId?: string
  readonly action: string
  readonly actorType: 'user' | 'system' | 'integration' | 'unknown'
  readonly actorId?: string | null
  readonly source: 'studio' | 'local-api' | 'system'
  readonly resourceType: string
  readonly resourceModel?: string
  readonly resourceId: string
  readonly locale?: string
  readonly scope?: 'shared' | 'localized' | 'document'
  readonly versionBefore?: number
  readonly versionAfter?: number
  readonly changedFields: readonly string[]
  readonly changes: readonly JsonValue[]
  readonly revisionReferences: readonly string[]
  readonly createdAt: string
}

export interface OperationRecordQuery {
  readonly operationIds?: readonly string[]
  readonly latestForResourceIds?: readonly string[]
  readonly operationId?: string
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
  readonly limit: number
  readonly offset: number
}

export interface DatabaseConnectionContext extends DatabaseOperations {
  /** Transaction-scoped native identity directory access for validating stable user references. */
  readonly accessControl?: Pick<AccessControlDatabaseOperations, 'isActiveUser' | 'listEligibleUsers' | 'getUserAuthorization'>
  readonly notifications?: NotificationStorage
}

/** Recipient-scoped persistence. Implementations must include recipient identity in every read and mutation predicate. */
export interface NotificationStorage {
  create(input: import('../../../modules/native/notifications/types.js').StoredNotificationInput): Promise<'created' | 'duplicate' | 'ineligible'>
  list(input: import('../../../modules/native/notifications/types.js').NotificationQuery): Promise<import('../../../modules/native/notifications/types.js').NotificationPage>
  linkedResources(input: {
    readonly recipientId: string
    readonly after?: import('../../../modules/native/notifications/types.js').NotificationResource
    readonly ids?: readonly string[]
    readonly unread?: boolean
    readonly limit: number
  }): Promise<readonly import('../../../modules/native/notifications/types.js').NotificationResource[]>
  setRead(input: { readonly recipientId: string; readonly ids: readonly string[]; readonly read: boolean; readonly visibleResources?: readonly import('../../../modules/native/notifications/types.js').NotificationResource[] }): Promise<number>
  markAllRead(recipientId: string, visibleResources?: readonly import('../../../modules/native/notifications/types.js').NotificationResource[]): Promise<number>
  preferences(recipientId: string): Promise<readonly import('../../../modules/native/notifications/types.js').NotificationPreference[]>
  savePreferences(recipientId: string, preferences: readonly import('../../../modules/native/notifications/types.js').NotificationPreference[]): Promise<void>
  prune(cutoff: string, limit: number): Promise<number>
}

export interface DatabaseTransaction extends DatabaseConnectionContext {
  readonly jobs?: Pick<JobsDatabaseOperations, 'enqueue'>
  readonly transferArtifacts?: TransferArtifactDatabaseOperations
  readonly contentReleases?: ContentReleaseDatabaseOperations
  readonly outbox?: import('../../../modules/native/content/public/outbox.js').TransactionalOutbox
  savepoint?<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
}

/** Module-owned redirect persistence. Every graph mutation must hold the transaction-scoped graph lock. */
export interface RedirectDatabaseOperations {
  lockGraph(): Promise<void>
  findScopeByKey(key: string): Promise<RedirectScopeRecord | null>
  findScopeById(id: string): Promise<RedirectScopeRecord | null>
  listScopes(): Promise<readonly RedirectScopeRecord[]>
  createScope(input: RedirectScopeInput): Promise<RedirectScopeRecord>
  updateScope(id: string, input: Omit<RedirectScopeInput, 'key'>, expectedUpdatedAt: string): Promise<RedirectScopeRecord | null>
  deleteScope(id: string): Promise<boolean>
  countScopeRules(id: string): Promise<number>
  findBySource(scopeId: string, sourcePath: string): Promise<RedirectRecord | null>
  findGraphTarget(scopeId: string, sourcePath: string): Promise<Pick<RedirectRecord, 'id' | 'destinationPath' | 'enabled'> | null>
  findById(id: string): Promise<RedirectRecord | null>
  resolve(scopeKey: string, sourcePath: string): Promise<{ readonly scopeFound: boolean; readonly redirect: Pick<RedirectRecord, 'destinationPath' | 'statusCode'> | null }>
  list(input: RedirectListQuery): Promise<{ readonly items: readonly RedirectRecord[]; readonly total: number }>
  create(input: RedirectRecordInput): Promise<RedirectRecord>
  update(id: string, input: RedirectRecordInput, expectedUpdatedAt?: string): Promise<RedirectRecord | null>
  delete(id: string): Promise<boolean>
  isReadCommitted(): Promise<boolean>
}
export interface RedirectScopeRecord {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly description?: string
  readonly createdAt: string
  readonly updatedAt: string
}
export interface RedirectScopeInput {
  readonly key: string
  readonly name: string
  readonly description?: string
}
export interface RedirectRecord {
  readonly id: string
  readonly scopeId: string
  readonly scopeKey: string
  readonly scopeName: string
  readonly sourcePath: string
  readonly destinationPath: string
  readonly statusCode: 301 | 302
  readonly enabled: boolean
  readonly origin: 'manual' | 'automatic'
  readonly notes?: string
  readonly createdAt: string
  readonly updatedAt: string
}
export interface RedirectRecordInput {
  readonly scopeId: string
  readonly sourcePath: string
  readonly destinationPath: string
  readonly statusCode: 301 | 302
  readonly enabled: boolean
  readonly origin: 'manual' | 'automatic'
  readonly notes?: string
}
export interface RedirectListQuery {
  readonly scopeId?: string
  readonly query?: string
  readonly statusCode?: 301 | 302
  readonly origin?: 'manual' | 'automatic'
  readonly enabled?: boolean
  readonly sort?: 'source-asc' | 'source-desc' | 'updated-asc' | 'updated-desc'
  readonly page: number
  readonly limit: number
}

export interface DatabaseAdapter {
  /** Private content transfer file references. Payload bytes live in a durable private storage adapter. */
  readonly transferArtifacts?: TransferArtifactDatabaseOperations
  readonly redirects?: RedirectDatabaseOperations
  /** Native role and user-role persistence. Better Auth continues to own credentials and sessions. */
  readonly accessControl?: AccessControlDatabaseOperations
  readonly editorialFeed?: (query: import('../../../modules/native/content/editorial-feed.js').EditorialFeedQuery) => Promise<readonly import('../../../modules/native/content/editorial-feed.js').EditorialFeedEntry[]>
  readonly outbox?: {
    process(options?: { limit?: number; signal?: AbortSignal }): Promise<{
      accepted: number; skipped: number; rejected: number; retrying: number; exhausted: number; leaseLost: number
    }>
    prune(): Promise<number>
    /** Persisted queue state from bounded queries. It says nothing about whether a worker is running. */
    status(): Promise<OutboxStatus>
    /** Terminal deliveries (permanently rejected or out of attempts), newest first, without payloads. */
    failures(input?: { readonly page?: number; readonly limit?: number }): Promise<OutboxFailurePage>
    /** Explicitly requeue one terminal delivery with a fresh attempt budget. Never touches active or successful deliveries. */
    retry(input: { readonly eventId: string; readonly target: string }): Promise<OutboxRetryResult>
  }
  /** Durable native job store. It owns job state only; event delivery remains in the transactional Outbox. */
  readonly jobs?: JobsDatabaseOperations
  /** Durable editorial schedule intent. Job executions remain owned by Jobs. */
  readonly publicationSchedules?: PublicationScheduleDatabaseOperations
  readonly contentReleases?: ContentReleaseDatabaseOperations
  /** Bounded, read-only operational probes. */
  readonly operations?: {
    /** Rejects when the database cannot answer a trivial query within its bound. */
    ping(): Promise<void>
    /** Compares the application's migration manifest with the recorded history. Unavailable when no manifest was supplied. */
    migrationStatus(): Promise<MigrationStatus>
  }
  readonly queryPresets?: import('../../../modules/native/content/public/query-presets.js').PresetStore
  readonly content?: import('../../../modules/native/content/public/database.js').ContentDatabase
  readonly hierarchy?: HierarchyDatabaseOperations
  readonly ordering?: OrderingDatabaseOperations
  readonly search?: import('../../../modules/native/content/search.js').SearchDatabase
  readonly id: string
  readonly capabilities: DatabaseCapabilities
  transaction<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
  readonly documents: DatabaseConnectionContext
  readonly localization?: LocalizationDatabaseOperations
  close(): Promise<void>
}

export interface StoredJobExecution {
  readonly id: string
  readonly name: string
  readonly input: JsonValue
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  readonly scheduledAt: string
  readonly startedAt?: string
  readonly completedAt?: string
  readonly attempts: number
  readonly attemptsInBudget: number
  readonly maxAttempts: number
  readonly progress?: JsonValue
  readonly result?: JsonValue
  readonly error?: { readonly code: string; readonly message: string }
  readonly actorType?: 'user' | 'system'
  readonly actorId?: string
}

export interface StoredJobAttempt {
  readonly attempt: number
  readonly startedAt: string
  readonly finishedAt?: string
  readonly status: 'running' | 'succeeded' | 'retrying' | 'failed' | 'cancelled' | 'lease_lost'
  readonly error?: { readonly code: string; readonly message: string }
}

export interface JobsDatabaseOperations {
  enqueue(input: { id: string; name: string; input: JsonValue; scheduledAt: string; maxAttempts: number; idempotencyKey?: string; actorType?: 'user' | 'system'; actorId?: string }): Promise<StoredJobExecution>
  get(id: string): Promise<StoredJobExecution | null>
  attempts(id: string): Promise<readonly StoredJobAttempt[]>
  list(input: { limit: number; before?: string; status?: StoredJobExecution['status'] }): Promise<readonly StoredJobExecution[]>
  requestCancel(id: string): Promise<boolean>
  retry(id: string): Promise<StoredJobExecution | null>
  claim(input: { owner: string; limit: number; leaseMs: number }): Promise<readonly (StoredJobExecution & { readonly leaseOwner: string })[]>
  heartbeat(input: { id: string; owner: string; leaseMs: number }): Promise<{ readonly owned: boolean; readonly cancelRequested: boolean }>
  progress(input: { id: string; owner: string; progress: JsonValue }): Promise<boolean>
  complete(input: { id: string; owner: string; result: JsonValue | null }): Promise<boolean>
  fail(input: { id: string; owner: string; code: string; message: string; retryAt?: string; result?: JsonValue }): Promise<boolean>
  createSchedule(input: { id: string; name: string; input: JsonValue; recurrence: import('../../../modules/native/jobs/jobs.js').JobRecurrence; timeZone: string; overlap: 'allow' | 'skip'; maxAttempts: number; nextRunAt: string }): Promise<{ id: string; nextRunAt: string }>
  setScheduleActive(id: string, active: boolean): Promise<boolean>
  updateSchedule(id: string, input: { input?: JsonValue; recurrence?: import('../../../modules/native/jobs/jobs.js').JobRecurrence; timeZone?: string; overlap?: 'allow' | 'skip'; maxAttempts?: number; nextRunAt?: string }): Promise<boolean>
  cancelSchedule(id: string): Promise<boolean>
  listSchedules(): Promise<readonly { id: string; name: string; recurrence: import('../../../modules/native/jobs/jobs.js').JobRecurrence; timeZone: string; overlap: 'allow' | 'skip'; active: boolean; nextRunAt: string; lastRunAt?: string }[]>
  processSchedules(input: { now: string; limit: number; nextRun(schedule: { recurrence: import('../../../modules/native/jobs/jobs.js').JobRecurrence; timeZone: string; dueAt: string }, now: string): string }): Promise<number>
  pruneExecutions(input: { before: string; limit: number }): Promise<number>
}

export interface AccessRoleRecord {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly permissions: readonly string[]
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export type PublicationScheduleStatus = 'scheduled' | 'publishing' | 'active' | 'unpublishing' | 'completed' | 'failed' | 'conflict' | 'expired' | 'cancelled' | 'modifying'
export interface StoredPublicationSchedule {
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
  readonly contentHash: string
  readonly publishedHash?: string
  readonly impactTokens: readonly { readonly locale?: string; readonly token: string }[]
  /** Publication impact reviewed after the window starts, frozen for its later unpublication phase. */
  readonly endImpactTokens?: readonly { readonly locale?: string; readonly token: string }[]
  readonly status: PublicationScheduleStatus
  readonly createdBy: string
  readonly startExecutionId?: string
  readonly endExecutionId?: string
  readonly lastExecutionId?: string
  readonly lastPhase?: 'publish' | 'unpublish'
  readonly failure?: { readonly code: string; readonly message: string }
  readonly result?: JsonValue
  readonly createdAt: string
  readonly updatedAt: string
  readonly version: number
  /** Changes only when schedule intent is rescheduled; execution status changes do not stale sibling phase jobs. */
  readonly generation: number
}
export interface PublicationScheduleDatabaseOperations {
  create(input: Omit<StoredPublicationSchedule, 'createdAt' | 'updatedAt' | 'version' | 'lastPhase'>): Promise<StoredPublicationSchedule>
  get(id: string): Promise<StoredPublicationSchedule | null>
  list(input: { readonly limit: number; readonly before?: string; readonly status?: PublicationScheduleStatus; readonly model?: string; readonly documentId?: string; readonly locale?: string; readonly createdBy?: string }): Promise<readonly StoredPublicationSchedule[]>
  listRange(input: { readonly from: string; readonly to: string; readonly limit: number }): Promise<readonly StoredPublicationSchedule[]>
  claim(input: { readonly id: string; readonly phase: 'publish' | 'unpublish'; readonly executionId: string; readonly now: string }): Promise<StoredPublicationSchedule | null>
  update(input: { readonly id: string; readonly expectedVersion: number; readonly status: PublicationScheduleStatus; readonly startsAt?: string; readonly endsAt?: string | null; readonly startExecutionId?: string | null; readonly endExecutionId?: string | null; readonly generation?: number; readonly publishedHash?: string | null; readonly endImpactTokens?: readonly { readonly locale?: string; readonly token: string }[] | null; readonly failure?: { readonly code: string; readonly message: string } | null; readonly result?: JsonValue | null }): Promise<StoredPublicationSchedule | null>
  cancel(input: { readonly id: string; readonly expectedVersion: number }): Promise<StoredPublicationSchedule | null>
  beginModify(input: { readonly id: string; readonly expectedVersion: number }): Promise<StoredPublicationSchedule | null>
  prune(input: { readonly before: string; readonly limit: number }): Promise<number>
}

export type ContentReleaseStatus = 'draft' | 'scheduled' | 'executing' | 'completed' | 'failed' | 'conflict' | 'cancelled' | 'archived'
export interface StoredContentReleaseEntry {
  readonly model: string
  readonly documentId: string
  readonly operation: 'publish' | 'unpublish'
  /** Frozen locale codes; empty means the model is not localized. */
  readonly locales: readonly string[]
  readonly expectedVersion: number
  readonly includeShared: boolean
  readonly revisionIds?: readonly string[]
}
export interface StoredContentRelease {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly status: ContentReleaseStatus
  readonly entries: readonly StoredContentReleaseEntry[]
  readonly scheduledAt?: string
  readonly timeZone?: string
  readonly executionId?: string
  readonly history?: readonly ContentReleaseExecutionRecord[]
  readonly createdBy: string
  readonly failure?: { readonly code: string; readonly message: string }
  readonly result?: JsonValue
  readonly createdAt: string
  readonly updatedAt: string
  readonly version: number
}
export interface ContentReleaseExecutionRecord {
  readonly id: string
  readonly status: 'running' | 'succeeded' | 'failed' | 'conflict' | 'cancelled'
  readonly startedAt: string
  readonly completedAt?: string
  readonly error?: { readonly code: string; readonly message: string }
}
export interface ContentReleaseDatabaseOperations {
  create(input: Omit<StoredContentRelease, 'createdAt' | 'updatedAt' | 'version'>): Promise<StoredContentRelease>
  get(id: string): Promise<StoredContentRelease | null>
  list(input: { readonly limit: number; readonly before?: string; readonly status?: ContentReleaseStatus; readonly createdBy?: string }): Promise<readonly StoredContentRelease[]>
  listScheduledRange(input: { readonly from: string; readonly to: string; readonly limit: number }): Promise<readonly StoredContentRelease[]>
  update(input: { readonly id: string; readonly expectedVersion: number; readonly name?: string; readonly description?: string | null; readonly entries?: readonly StoredContentReleaseEntry[]; readonly status?: ContentReleaseStatus; readonly scheduledAt?: string | null; readonly timeZone?: string | null; readonly executionId?: string | null; readonly history?: readonly ContentReleaseExecutionRecord[]; readonly failure?: { readonly code: string; readonly message: string } | null; readonly result?: JsonValue | null }): Promise<StoredContentRelease | null>
  claim(input: { readonly id: string; readonly expectedVersion: number; readonly executionId: string }): Promise<StoredContentRelease | null>
}

export interface AccessRoleMember {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface AccessTeamRecord {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly memberCount: number
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AccessTeamMember {
  readonly userId: string
  readonly name: string
  readonly email: string
  readonly status: 'active' | 'inactive'
}

export interface AccessTeamReference { readonly id: string; readonly name: string }
export interface AccessUserTeamAssignment { readonly userId: string; readonly teamId: string }
export interface AccessUserRoleAssignment {
  readonly role: AccessRoleRecord
  readonly direct: boolean
  readonly teams: readonly AccessTeamReference[]
}

export interface AccessTeamListQuery {
  readonly query?: string
  readonly page: number
  readonly limit: number
}

export interface AccessTeamMemberListQuery extends AccessTeamListQuery { readonly teamId: string }
export interface AccessUserTeamListQuery extends AccessTeamListQuery { readonly userId: string }
export interface AccessRoleTeamListQuery extends AccessTeamListQuery { readonly roleId: string }

export interface AccessTeamListResult { readonly teams: readonly AccessTeamRecord[]; readonly total: number }
export interface AccessTeamMemberListResult { readonly members: readonly AccessTeamMember[]; readonly total: number }
export interface AccessTeamRoleChangeInput {
  readonly teamId: string
  readonly addRoleIds: readonly string[]
  readonly removeRoleIds: readonly string[]
  readonly actorId: string
  readonly registeredPermissionIds: readonly string[]
  readonly protectedPermissionIds: readonly string[]
}
export type AccessTeamRoleChangeResult = 'updated' | 'team-not-found' | 'role-not-found' | 'forbidden'

export type AccessTeamMembershipResult = 'updated' | 'team-not-found' | 'user-not-found'

export interface AccessUserState {
  readonly userId: string
  readonly status: 'active' | 'inactive'
  readonly superAdmin: boolean
  readonly roles: readonly AccessRoleRecord[]
  /** All team memberships, including teams that do not provide roles. */
  readonly teamMemberships: readonly AccessTeamReference[]
  /** Unique effective role identities with their direct and team assignment sources. */
  readonly effectiveRoleAssignments: readonly AccessUserRoleAssignment[]
}

export interface AccessUserRecord extends AccessUserState {
  readonly email: string
  readonly name: string
  readonly firstName: string
  readonly lastName: string
  readonly profile: Readonly<Record<string, JsonValue>>
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AccessUserListQuery {
  readonly query?: string
  readonly status?: 'active' | 'inactive'
  readonly roleId?: string
  readonly roleAssignment?: 'direct' | 'effective'
  readonly teamId?: string
  readonly withoutTeams?: boolean
  readonly page: number
  readonly limit: number
}

export interface AccessUserListResult {
  readonly users: readonly AccessUserRecord[]
  readonly total: number
}

/** Least-privilege identity data for server-side mentions and notification delivery. */
export interface ActiveAccessUser { readonly id: string; readonly name: string; readonly email: string }

export type AccessInvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked'
export interface AccessInvitationRecord {
  readonly id: string
  readonly email: string
  readonly status: AccessInvitationStatus
  readonly roleIds: readonly string[]
  readonly teamIds: readonly string[]
  readonly expiresAt: string
  readonly createdAt: string
  readonly createdBy: string | null
  readonly acceptedAt: string | null
}
export interface AccessInvitationList { readonly invitations: readonly AccessInvitationRecord[]; readonly total: number }

/** Database-neutral RBAC storage. These methods never resolve authentication credentials or sessions. */
export interface AccessControlDatabaseOperations {
  listRoles(): Promise<readonly AccessRoleRecord[]>
  getRole(id: string): Promise<AccessRoleRecord | null>
  createRole(input: { readonly id: string; readonly name: string; readonly description: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord>
  updateRole(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord | 'conflict' | 'not-found'>
  deleteRole(id: string): Promise<'deleted' | 'assigned' | 'not-found'>
  listRoleMembers(id: string): Promise<readonly AccessRoleMember[]>
  getUserAuthorization(userId: string): Promise<AccessUserState | null>
  /** Checks an active directory identity while holding a row lock until the enclosing transaction ends. */
  isActiveUser(userId: string): Promise<boolean>
  getUserProfile(userId: string): Promise<AccessUserRecord | null>
  listUsers(query: AccessUserListQuery): Promise<AccessUserListResult>
  listEligibleUsers(query: { readonly query?: string; readonly limit: number }): Promise<readonly ActiveAccessUser[]>
  listInvitations(query: { readonly page: number; readonly limit: number; readonly status?: AccessInvitationStatus }): Promise<AccessInvitationList>
  createInvitation(input: { readonly id: string; readonly email: string; readonly roleIds: readonly string[]; readonly teamIds: readonly string[]; readonly tokenDigest: Uint8Array; readonly expiresAt: string; readonly actorId: string }): Promise<AccessInvitationRecord | 'user-exists' | 'role-not-found' | 'team-not-found'>
  inspectInvitation(tokenDigest: Uint8Array): Promise<AccessInvitationRecord | null>
  revokeInvitation(id: string): Promise<'revoked' | 'not-found' | 'not-pending'>
  acceptInvitation(input: { readonly tokenDigest: Uint8Array; readonly userId: string; readonly firstName: string; readonly lastName: string }): Promise<AccessInvitationRecord | 'invalid' | 'role-not-found' | 'team-not-found' | 'already-accepted'>
  updateUser(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>>; readonly actorId: string }): Promise<AccessUserRecord | 'conflict' | 'not-found' | 'protected-super-admin'>
  updateOwnUserProfile(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>> }): Promise<AccessUserRecord | 'conflict' | 'not-found'>
  setUserStatus(input: { readonly userId: string; readonly expectedVersion: number; readonly status: 'active' | 'inactive'; readonly actorId: string }): Promise<AccessUserRecord | 'conflict' | 'not-found' | 'protected-super-admin' | 'lockout'>
  replaceUserRoles(input: { readonly userId: string; readonly roleIds: readonly string[]; readonly actorId: string }): Promise<'updated' | 'not-found' | 'role-not-found' | 'protected-super-admin'>
  changeUserRoleAssignments(input: { readonly userIds: readonly string[]; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[]; readonly actorId: string }): Promise<'updated' | 'user-not-found' | 'role-not-found' | 'protected-super-admin'>
  changeUserMemberships(input: { readonly add: readonly AccessUserTeamAssignment[]; readonly remove: readonly AccessUserTeamAssignment[]; readonly actorId: string; readonly registeredPermissionIds: readonly string[]; readonly protectedPermissionIds: readonly string[] }): Promise<'updated' | 'team-not-found' | 'user-not-found' | 'forbidden'>
  listTeams(query: AccessTeamListQuery): Promise<AccessTeamListResult>
  createTeam(input: { readonly id: string; readonly name: string; readonly description: string }): Promise<AccessTeamRecord>
  updateTeam(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description: string }): Promise<AccessTeamRecord | 'conflict' | 'not-found'>
  deleteTeam(id: string): Promise<'deleted' | 'not-found' | 'pending-invitation'>
  listTeamMembers(query: AccessTeamMemberListQuery): Promise<AccessTeamMemberListResult>
  listTeamCandidates(input: { readonly query?: string; readonly limit: number }): Promise<readonly AccessTeamMember[]>
  listTeamRoles(teamId: string): Promise<readonly AccessRoleRecord[] | null>
  listRoleTeams(query: AccessRoleTeamListQuery): Promise<AccessTeamListResult | 'role-not-found'>
  changeTeamRoles(input: AccessTeamRoleChangeInput): Promise<AccessTeamRoleChangeResult>
  changeTeamMembers(input: { readonly teamId: string; readonly addUserIds: readonly string[]; readonly removeUserIds: readonly string[]; readonly actorId: string; readonly registeredPermissionIds: readonly string[]; readonly protectedPermissionIds: readonly string[] }): Promise<AccessTeamMembershipResult | 'forbidden'>
  listUserTeams(query: AccessUserTeamListQuery): Promise<AccessTeamListResult | 'user-not-found'>
  changeUserTeams(input: { readonly userId: string; readonly addTeamIds: readonly string[]; readonly removeTeamIds: readonly string[]; readonly actorId: string; readonly registeredPermissionIds: readonly string[]; readonly protectedPermissionIds: readonly string[] }): Promise<AccessTeamMembershipResult | 'forbidden'>
}

export interface MigrationStatus {
  readonly state: 'up-to-date' | 'pending' | 'incompatible' | 'unavailable'
  readonly applied?: number
  readonly pending?: number
  readonly detail?: string
}

/** A count that stops at a bound so inspecting a large queue stays cheap. */
export interface BoundedCount { readonly count: number; readonly capped: boolean }

export interface OutboxStatus {
  readonly pending: BoundedCount
  /** Pending deliveries whose lease is currently held by a processor. */
  readonly claimed: BoundedCount
  readonly accepted: BoundedCount
  readonly skipped: BoundedCount
  readonly rejected: BoundedCount
  readonly exhausted: BoundedCount
  /** Age of the oldest pending delivery that is already due, or null when none is due. */
  readonly oldestDueSeconds: number | null
}

export interface OutboxFailure {
  readonly eventId: string
  readonly target: string
  readonly status: 'rejected' | 'exhausted'
  readonly attempts: number
  readonly eventType: string | null
  readonly subject: string | null
  readonly lastOutcome: string | null
  readonly lastErrorCode: string | null
  readonly lastHttpStatus: number | null
  readonly finishedAt: string | null
}

export interface OutboxFailurePage { readonly failures: readonly OutboxFailure[]; readonly page: number; readonly limit: number; readonly hasMore: boolean }

export type OutboxRetryResult =
  | { readonly retried: true }
  | { readonly retried: false; readonly reason: 'not-found' | 'not-terminal' | 'active' }

export interface DatabaseAdapterConfig {
  readonly id: string
  initialize(schema: CompiledSchema): Promise<DatabaseAdapter>
}

export interface MediaObjectRecord extends DocumentReference {
  /** Opaque identifier owned by the selected storage provider; never derived from the asset ID. */
  readonly objectKey: string
  readonly storage: string
  readonly state: 'staged' | 'ready' | 'pending'
  readonly kind?: 'image' | 'video' | 'audio' | 'file'
  readonly file?: import('../../../modules/native/media/catalog.js').MediaFileDetails | null
  readonly uploadIntent?: MediaUploadIntentRecord | null
  readonly createdAt: string
}

export interface MediaUploadIntentRecord {
  readonly ticketHash: string
  readonly filename: string
  readonly contentType: string
  readonly size: number
  readonly expiresAt: string
  readonly transport: string
  readonly protocol: string
  readonly status: 'pending' | 'claimed' | 'cancelled' | 'completed' | 'expired'
  readonly subject?: string
  readonly nonce?: string
  readonly claimEndpoint?: string
  readonly receiptHash?: string
  /** Provider identity persisted only after CMS verification, for idempotent finalization recovery. */
  readonly providerObjectKey?: string
}

export interface MediaRenditionRecord extends DocumentReference {
  readonly renditionId: string
  readonly storage: string
  readonly objectKey: string
  readonly state: 'staged' | 'ready' | 'pending'
  readonly recipe: import('../../../modules/native/media/recipe.js').MediaRecipe
  readonly kind: 'image' | 'video' | 'audio'
  readonly file?: import('../../../modules/native/media/catalog.js').MediaFileDetails | null
  readonly createdAt: string
}

/** Optional media persistence supplied by adapters that support upload collections. */
export interface DatabaseMediaOperations {
  listCatalog(input: import('../../../modules/native/media/catalog.js').MediaCatalogQuery & { readonly models: readonly string[]; readonly page: number; readonly limit: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate }[] }): Promise<import('../../../modules/native/media/catalog.js').MediaCatalogPage>
  listUsage(input: DocumentReference & { readonly limit: number; readonly offset: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate; readonly deny?: boolean }[] }): Promise<import('../../../modules/native/media/catalog.js').MediaUsagePage>
  invalidateIndex(): Promise<void>
  lockIndex(): Promise<void>
  syncDocument(input: DocumentReference): Promise<void>
  rebuildIndex(): Promise<number>
  checkDeletion(input: DocumentReference): Promise<void>
  putObject(input: MediaObjectRecord): Promise<void>
  updateUploadIntent(input: DocumentReference & { readonly intent: MediaUploadIntentRecord }): Promise<void>
  findObject(input: DocumentReference): Promise<MediaObjectRecord | null>
  findObjects?(model: string, ids: readonly string[]): Promise<readonly MediaObjectRecord[]>
  lockObject(input: DocumentReference, skipLocked?: boolean): Promise<MediaObjectRecord | null>
  removeObject(input: DocumentReference): Promise<void>
  listObjects(): Promise<readonly MediaObjectRecord[]>
  putRendition(input: MediaRenditionRecord): Promise<void>
  findRendition(input: DocumentReference & { readonly renditionId: string }): Promise<MediaRenditionRecord | null>
  lockRendition(input: DocumentReference & { readonly renditionId: string }, skipLocked?: boolean): Promise<MediaRenditionRecord | null>
  listRenditions(input: DocumentReference): Promise<readonly MediaRenditionRecord[]>
  listAllRenditions(): Promise<readonly MediaRenditionRecord[]>
  removeRendition(input: DocumentReference & { readonly renditionId: string }): Promise<void>
  findVisualAssetIds(input: { model: string; kind?: 'image' | 'video'; search?: string; titleField?: string; where?: DatabasePredicate; limit: number; offset: number }): Promise<readonly string[]>
  listAssets(): Promise<readonly DocumentReference[]>
}

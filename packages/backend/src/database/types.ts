import type { CompiledSchema } from '../schema.js'
import type { JsonValue } from '../types.js'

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
  readonly locales: readonly ContentLocale[]
  readonly modelLocaleSelections: readonly PersistedModelLocaleSelection[]
}

/** Low-level persistence operations for the single, database-backed project locale registry. */
export interface LocalizationDatabaseOperations {
  read(): Promise<ProjectLocalizationState>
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
  readonly hierarchy?: HierarchyDatabaseOperations
  readonly localization?: LocalizationDatabaseOperations
  readonly comments?: import('../comments/storage.js').CommentStorage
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
  findDocuments(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly allLocales?: boolean; readonly publication?: 'draft' | 'published' | 'modified'; readonly translation?: import('../operations/types.js').TranslationFilter; readonly where?: DatabasePredicate; readonly sort: readonly DatabaseSort[]; readonly limit: number; readonly offset: number }): Promise<DatabaseFindResult>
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

export interface DatabaseConnectionContext extends DatabaseOperations {}

export interface DatabaseTransaction extends DatabaseConnectionContext {
  readonly outbox?: import('../content/outbox.js').TransactionalOutbox
  savepoint?<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
}

export interface DatabaseAdapter {
  /** Native role and user-role persistence. Better Auth continues to own credentials and sessions. */
  readonly accessControl?: AccessControlDatabaseOperations
  readonly editorialFeed?: (query: import('../editorial-feed.js').EditorialFeedQuery) => Promise<readonly import('../editorial-feed.js').EditorialFeedEntry[]>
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
  /** Bounded, read-only operational probes. */
  readonly operations?: {
    /** Rejects when the database cannot answer a trivial query within its bound. */
    ping(): Promise<void>
    /** Compares the application's migration manifest with the recorded history. Unavailable when no manifest was supplied. */
    migrationStatus(): Promise<MigrationStatus>
  }
  readonly queryPresets?: import('../content/query-presets.js').PresetStore
  readonly content?: import('../content/database.js').ContentDatabase
  readonly hierarchy?: HierarchyDatabaseOperations
  readonly search?: import('../search.js').SearchDatabase
  readonly id: string
  readonly capabilities: DatabaseCapabilities
  transaction<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
  readonly documents: DatabaseConnectionContext
  readonly localization?: LocalizationDatabaseOperations
  close(): Promise<void>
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
  readonly owner: boolean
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
  getUserProfile(userId: string): Promise<AccessUserRecord | null>
  listUsers(query: AccessUserListQuery): Promise<AccessUserListResult>
  listEligibleUsers(query: { readonly query?: string; readonly limit: number }): Promise<readonly ActiveAccessUser[]>
  listInvitations(query: { readonly page: number; readonly limit: number; readonly status?: AccessInvitationStatus }): Promise<AccessInvitationList>
  createInvitation(input: { readonly id: string; readonly email: string; readonly roleIds: readonly string[]; readonly teamIds: readonly string[]; readonly tokenDigest: Uint8Array; readonly expiresAt: string; readonly actorId: string }): Promise<AccessInvitationRecord | 'user-exists' | 'role-not-found' | 'team-not-found'>
  inspectInvitation(tokenDigest: Uint8Array): Promise<AccessInvitationRecord | null>
  revokeInvitation(id: string): Promise<'revoked' | 'not-found' | 'not-pending'>
  acceptInvitation(input: { readonly tokenDigest: Uint8Array; readonly userId: string; readonly firstName: string; readonly lastName: string }): Promise<AccessInvitationRecord | 'invalid' | 'role-not-found' | 'team-not-found' | 'already-accepted'>
  updateUser(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>>; readonly actorId: string }): Promise<AccessUserRecord | 'conflict' | 'not-found' | 'protected-owner'>
  updateOwnUserProfile(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>> }): Promise<AccessUserRecord | 'conflict' | 'not-found'>
  setUserStatus(input: { readonly userId: string; readonly expectedVersion: number; readonly status: 'active' | 'inactive'; readonly actorId: string }): Promise<AccessUserRecord | 'conflict' | 'not-found' | 'protected-owner' | 'lockout'>
  replaceUserRoles(input: { readonly userId: string; readonly roleIds: readonly string[]; readonly actorId: string }): Promise<'updated' | 'not-found' | 'role-not-found' | 'protected-owner'>
  changeUserRoleAssignments(input: { readonly userIds: readonly string[]; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[]; readonly actorId: string }): Promise<'updated' | 'user-not-found' | 'role-not-found' | 'protected-owner'>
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
  readonly file?: import('../media/catalog.js').MediaFileDetails | null
  readonly createdAt: string
}

export interface MediaRenditionRecord extends DocumentReference {
  readonly renditionId: string
  readonly storage: string
  readonly objectKey: string
  readonly state: 'staged' | 'ready' | 'pending'
  readonly recipe: import('../media/recipe.js').MediaRecipe
  readonly kind: 'image' | 'video' | 'audio'
  readonly file?: import('../media/catalog.js').MediaFileDetails | null
  readonly createdAt: string
}

/** Optional media persistence supplied by adapters that support upload collections. */
export interface DatabaseMediaOperations {
  listCatalog(input: import('../media/catalog.js').MediaCatalogQuery & { readonly models: readonly string[]; readonly page: number; readonly limit: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate }[] }): Promise<import('../media/catalog.js').MediaCatalogPage>
  listUsage(input: DocumentReference & { readonly limit: number; readonly offset: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate; readonly deny?: boolean }[] }): Promise<import('../media/catalog.js').MediaUsagePage>
  invalidateIndex(): Promise<void>
  lockIndex(): Promise<void>
  syncDocument(input: DocumentReference): Promise<void>
  rebuildIndex(): Promise<number>
  checkDeletion(input: DocumentReference): Promise<void>
  putObject(input: MediaObjectRecord): Promise<void>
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

import type { JsonValue } from 'aonida/models'
import type { TranslationFilter } from './types.js'

export type DatabaseValue = JsonValue
export type DocumentData = Readonly<Record<string, DatabaseValue>>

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
export interface ReferencePredicate {
  readonly kind: 'reference'
  readonly field: string
  readonly target: string
  readonly many: boolean
  readonly localized: boolean
  readonly quantifier: 'some' | 'none' | 'every'
  readonly predicates: readonly [DatabasePredicate]
  readonly visibility: {
    readonly stage: 'draft' | 'published'
    readonly locale?: string
    readonly access?: DatabasePredicate | false
    readonly preview?: readonly import('aonida/database/postgres/document-source').ReleaseRow[]
    readonly previewChain?: readonly string[]
  }
}
export type DatabasePredicate = ReferencePredicate | DatabasePredicateCondition | DatabasePredicateGroup |
  { readonly kind: 'not'; readonly predicates: readonly [DatabasePredicate] }

export interface DatabaseSort {
  readonly path: readonly string[]
  readonly localized: boolean
  readonly direction: 'asc' | 'desc'
  readonly nulls?: 'first' | 'last'
}

export interface StoredDocumentResult {
  readonly document: StoredDocument
  readonly localeDocument?: StoredLocalizedDocument
}

export interface DatabaseFindResult {
  readonly pagination?: import('./types.js').FindResult['pagination']
  readonly records: readonly StoredDocumentResult[]
  readonly totalDocs: number
  readonly measure?: import('./types.js').AggregateResult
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

/** Durable, transactionally maintained reverse-reference projection. Identifiers are intentionally scalar. */
export interface ContentReferenceIndexRecord extends DocumentReference {
  readonly targetModel: string
  readonly targetId: string
  readonly path: string
  readonly kind: 'relationship' | 'link' | 'media'
  readonly weak: boolean
  readonly stage: 'draft' | 'published'
  readonly scope: 'shared' | 'localized'
  /** Empty for shared content; a registered locale for localized content. */
  readonly locale: string
  readonly mediaKind?: 'visual' | 'image' | 'video'
  readonly trashed: boolean
}

export interface DatabaseContentIntegrity {
  lock(input: DocumentReference, exclusive: boolean): Promise<void>
  lockTargets?(model: string, ids: readonly string[]): Promise<void>
  lockModelReferences(model: string, exclusive: boolean): Promise<void>
  clearModelReferences(model: string): Promise<void>
  replaceReferences(input: { readonly model: string; readonly id: string; readonly references: readonly ContentReferenceIndexRecord[] }): Promise<void>
  referenceIndexReady(model: string, fingerprint: string): Promise<boolean>
  markReferenceIndexReady(model: string, fingerprint: string): Promise<void>
  incomingReferences(input: { readonly sourceModel?: string; readonly targetModel: string; readonly targetId: string; readonly stage?: 'draft' | 'published'; readonly locale?: string; readonly includeTrash?: boolean; readonly limit: number }): Promise<readonly ContentReferenceIndexRecord[]>
  pageIds(input: { readonly model: string; readonly after?: string; readonly limit: number; readonly includeTrash?: boolean }): Promise<readonly string[]>
  listTrash(input: { readonly window?: import('aonida/database/postgres/pagination').WindowRequest; readonly model?: string; readonly id?: string; readonly query?: string; readonly limit: number; readonly offset: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate; readonly deny?: boolean }[] }): Promise<{ readonly pagination?: import('./types.js').FindResult['pagination']; readonly entries: readonly StoredTrashEntry[]; readonly total: number }>
  markTrash(input: StoredTrashEntry): Promise<void>
  clearTrash(input: DocumentReference): Promise<void>
  readTrashed(input: DocumentReference): Promise<LifecycleDocumentSnapshot | null>
  readonly permanentDeletion?: {
    wasDeleted(input: DocumentReference): Promise<boolean>
    ownedHistory(input: DocumentReference): Promise<{ revisions: number; checkpoints: number; comments: number; threads: number }>
    activePublicationRisk(input: DocumentReference): Promise<{ usesDocument: boolean; unknownRevisionPins: boolean }>
    revisionPage(input: { model: string; excludeDocument?: string; after?: string; limit: number }): Promise<readonly (RevisionRecord & { readonly activeReleasePin: boolean })[]>
    removeEditorialData(input: DocumentReference): Promise<void>
  }
}

export interface EditorIdentity {
  readonly administrator?: boolean
  readonly releaseOnSave?: boolean
  readonly userId: string
  readonly sessionId: string
  readonly clientId: string
  readonly fences: Readonly<Record<string, string>>
}

export interface LeaseStore {
  verify(editor: EditorIdentity): Promise<void>
  coordinate(ref: DocumentReference, editor: EditorIdentity, action: 'acquire' | 'release' | 'sync' | 'leave',
    paths: readonly string[]): Promise<readonly { key: string; expiresAt: string; fence?: string; participant: { id: string; name: string } }[]>
  guard(ref: DocumentReference, paths?: readonly string[], editor?: EditorIdentity): Promise<void>
}

export interface DocumentDatabaseOperations {
  readonly leases?: LeaseStore
  readonly integrity?: DatabaseContentIntegrity
  createDocument(input: { readonly model: string; readonly id: string; readonly data: DocumentData }): Promise<DocumentReference>
  getDocument(input: DocumentReference & { readonly stage?: 'draft' | 'published' }): Promise<StoredDocument | null>
  /** Lock the logical record for policy-checked mutations in the active transaction. */
  lockDocument?(input: DocumentReference): Promise<void>
  updateDocument(input: DocumentReference & { readonly data: DocumentData; readonly current?: StoredDocument }): Promise<StoredDocument>
  createLocalizedDocument(input: { readonly model: string; readonly parentId: string; readonly id: string; readonly locale: string; readonly data: DocumentData }): Promise<StoredLocalizedDocument>
  getLocalizedDocument(input: LocalizedDocumentReference): Promise<StoredLocalizedDocument | null>
  updateLocalizedDocument(input: LocalizedDocumentReference & { readonly data: DocumentData; readonly current?: StoredLocalizedDocument }): Promise<StoredLocalizedDocument>
  getDocumentWithLocale(input: LocalizedDocumentReference & { readonly stage?: 'draft' | 'published' }): Promise<StoredDocumentResult | null>
  getSingleton(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<StoredDocumentResult | null>
  validatePreview?(model: string, rows: readonly (import('aonida/database/postgres/document-source').ReleaseRow & { version: number })[]): Promise<boolean>
  previewCampaign?(id: string): Promise<readonly import('./publication/persistence.js').CampaignMember[]>
  previewSchedules?(at: string): Promise<readonly import('./publication/persistence.js').StoredPublicationSchedule[]>
  previewManifest?(id: string): Promise<import('./publication/persistence.js').StoredContentRelease | null>
  scheduleFindings?(model: string, ids: readonly string[]): Promise<{ id: string; status: string; locales: string[] }[]>
  /** Serialize competing working-revision keys that have no physical unique column yet. */
  lockDraftKey?(key: string): Promise<void>
  findDocuments(input: {
    /** Internal uniqueness checks must include keys held by Trash. */
    readonly includeTrash?: boolean
    readonly previewChain?: readonly string[]
    readonly preview?: readonly import('aonida/database/postgres/document-source').ReleaseRow[]
    readonly coverageMatches?: ReadonlyMap<string, readonly string[]>
    readonly window?: import('aonida/database/postgres/pagination').WindowRequest
    readonly search?: { readonly query: string; readonly fields: readonly string[]; readonly relevance: boolean }
    readonly measure?: {
      readonly aggregate: 'count' | 'countDistinct' | 'sum' | 'avg' | 'min' | 'max'
      readonly field?: { readonly name: string; readonly localized: boolean; readonly exact: boolean }
      readonly dimension?: {
        readonly name: string
        readonly localized: boolean
        readonly exact: boolean
        readonly reference?: {
          readonly target: string
          readonly many: boolean
          readonly visibility?: ReferencePredicate['visibility']
        }
      }
    }
    readonly tags?: import('aonida/contracts/dashboard').TagFilter
    readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly allLocales?: boolean; readonly publication?: 'draft' | 'published' | 'modified'; readonly translation?: TranslationFilter; readonly where?: DatabasePredicate; readonly sort: readonly DatabaseSort[]; readonly limit: number; readonly offset: number }): Promise<DatabaseFindResult>
  getTranslationCounts(input: { readonly model: string; readonly ids: readonly string[]; readonly stage?: 'draft' | 'published' }): Promise<readonly StoredTranslationCount[]>
  getTranslations(input: { readonly model: string; readonly id: string; readonly stage?: 'draft' | 'published' }): Promise<StoredTranslationDetails>
  getLifecycleSnapshots(input: { readonly model: string; readonly ids: readonly string[]; readonly includeTrash?: boolean; readonly selectedWorking?: readonly StoredDocumentResult[]; readonly locale?: string }): Promise<readonly LifecycleDocumentSnapshot[]>
  deleteDocument(input: DocumentReference): Promise<boolean>
  deleteLocalizedDocument(input: { readonly model: string; readonly parentId: string; readonly locale: string }): Promise<boolean>
  lockLifecycleDocument(input: DocumentReference): Promise<number>
  canMergeEdit?(input: DocumentReference & { base: number; version: number; paths: readonly string[] }): Promise<boolean>
  advanceLifecycleVersion(input: DocumentReference & { readonly expectedVersion: number; readonly paths?: readonly string[] }): Promise<number>
  publicationDraft(input: DocumentReference & { readonly locale?: string }): Promise<{ readonly base: DocumentData; readonly draft: DocumentData } | null>
  writePublishedState(input: { readonly model: string; readonly id: string; readonly shared: DocumentData; readonly locale?: string; readonly localeId?: string; readonly localized?: DocumentData; readonly includeShared: boolean; readonly publishedAt: string }): Promise<void>
  deletePublishedLocale(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<boolean>
  listPublishedLocales(input: DocumentReference): Promise<readonly string[]>
  insertRevision(input: { readonly base?: DocumentData; readonly status: 'draft' | 'historical'; readonly id: string; readonly model: string; readonly documentId: string; readonly locale?: string; readonly operation: string; readonly version: number; readonly snapshot: DocumentData; readonly createdAt: string; readonly operationId?: string }): Promise<void>
  listRevisions(input: DocumentReference & { readonly window?: import('aonida/database/postgres/pagination').WindowRequest; readonly allowedLocales?: readonly string[]; readonly locale?: string; readonly operationId?: string; readonly includeSnapshot?: boolean; readonly limit: number; readonly offset: number }): Promise<{ readonly pagination?: import('./types.js').FindResult['pagination']; readonly docs: readonly (Omit<RevisionRecord, 'snapshot'> & { readonly snapshot?: DocumentData })[]; readonly totalDocs: number }>
  getRevision(input: DocumentReference & { readonly revisionId: string }): Promise<RevisionRecord | null>
  deleteRevisions(input: DocumentReference): Promise<void>
  insertOperationRecord(record: StoredOperationRecord): Promise<void>
  listOperationRecords(input: OperationRecordQuery): Promise<{ readonly pagination?: import('./types.js').FindResult['pagination']; readonly docs: readonly StoredOperationRecord[]; readonly totalDocs: number }>
  getOperationRecord(input: { readonly id: string; readonly resourceType: string; readonly resourceModel?: string; readonly resourceId: string }): Promise<StoredOperationRecord | null>
}

export interface RevisionRecord {
  readonly id: string
  readonly model: string
  readonly documentId: string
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
  readonly window?: import('aonida/database/postgres/pagination').WindowRequest;
  readonly operationIds?: readonly string[]
  readonly latestTranslationReviews?: { ids: readonly string[]; source: string }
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

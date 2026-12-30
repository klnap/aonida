import type { AccessControlDatabaseOperations } from "../../../modules/auth/persistence.js"
import type { DocumentDatabaseOperations } from "../../../modules/content/persistence.js"
import type { OutboxFailurePage, OutboxRetryResult, OutboxStatus } from "../../../modules/content/public/outbox.js"
import type { ContentReleaseDatabaseOperations, PublicationScheduleDatabaseOperations } from "../../../modules/content/publication/persistence.js"
import type { JobsDatabaseOperations } from "../../../modules/jobs/persistence.js"
import type { LocalizationDatabaseOperations } from "../../../modules/localization/persistence.js"
import type { DatabaseMediaOperations } from "../../../modules/media/persistence.js"
import type { NotificationStorage } from "../../../modules/notifications/types.js"
import type { OrderingDatabaseOperations } from "../../../modules/ordering/persistence.js"
import type { RedirectDatabaseOperations } from "../../../modules/redirects/persistence.js"
import type { HierarchyDatabaseOperations } from "../../../modules/taxonomy/persistence.js"
import type { CompiledSchema } from "../models/schema.js"
import type { ImportExportArtifactDatabaseOperations } from "../../../modules/content-transfer/persistence.js"

export type * from "../../../modules/auth/persistence.js"
export type * from "../../../modules/content/persistence.js"
export type * from "../../../modules/content/publication/persistence.js"
export type * from "../../../modules/jobs/persistence.js"
export type * from "../../../modules/localization/persistence.js"
export type * from "../../../modules/media/persistence.js"
export type * from "../../../modules/ordering/persistence.js"
export type * from "../../../modules/redirects/persistence.js"
export type * from "../../../modules/taxonomy/persistence.js"
export type { NotificationStorage } from "../../../modules/notifications/types.js"
export type { BoundedCount, OutboxFailure, OutboxFailurePage, OutboxRetryResult, OutboxStatus } from "../../../modules/content/public/outbox.js"

export interface DatabaseCapabilities {
  readonly transactions: true
  readonly documentIdentity: true
  readonly localizedDocuments: boolean
  readonly singletonConstraints: true
}

export interface DatabaseOperations extends DocumentDatabaseOperations {
  readonly redirects?: RedirectDatabaseOperations
  readonly hierarchy?: HierarchyDatabaseOperations
  readonly ordering?: OrderingDatabaseOperations
  readonly localization?: LocalizationDatabaseOperations
  readonly comments?: import("../../../modules/comments/storage.js").CommentStorage
  readonly media?: DatabaseMediaOperations
}

export interface DatabaseConnectionContext extends DatabaseOperations {
  /** Transaction-scoped native identity directory access for validating stable user references. */
  readonly accessControl?: Pick<AccessControlDatabaseOperations, 'isActiveUser' | 'listEligibleUsers' | 'getUserAuthorization'>
    & Partial<Pick<AccessControlDatabaseOperations, 'listUsers'>>
  readonly notifications?: NotificationStorage
}

export interface DatabaseTransaction extends DatabaseConnectionContext {
  readonly tags?: ReturnType<typeof import('../../../modules/content/postgres/tags.js').postgresTags>
  readonly receipts?: ReturnType<typeof import('./postgres/receipts.js').postgresReceipts>
  readonly workflows?: import('../../../modules/workflows/postgres/store.js').WorkflowStore
  readonly jobs?: Pick<JobsDatabaseOperations, 'enqueue' | 'requestCancel' | 'fence' | 'retry' | 'get' | 'attempts' | 'getByIdempotencyKey'>
  readonly importExportArtifacts?: ImportExportArtifactDatabaseOperations
  readonly contentReleases?: ContentReleaseDatabaseOperations
  /** Transaction-bound publication schedule writes used to atomically coordinate intent and job enqueueing. */
  readonly publicationSchedules?: Pick<PublicationScheduleDatabaseOperations, 'get' | 'create' | 'update' | 'cancel'>
  readonly outbox?: import("../../../modules/content/public/outbox.js").TransactionalOutbox
  savepoint?<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
}

export interface DatabaseAdapter {
  /** Private content transfer file references. Payload bytes live in a durable private storage adapter. */
  readonly importExportArtifacts?: ImportExportArtifactDatabaseOperations
  readonly redirects?: RedirectDatabaseOperations
  /** Native role and user-role persistence. Aonida manages credentials and sessions. */
  readonly accessControl?: AccessControlDatabaseOperations
  readonly editorialFeed?: (query: import("../../../modules/content/editorial-feed.js").EditorialFeedQuery) => Promise<readonly import("../../../modules/content/editorial-feed.js").EditorialFeedEntry[]>
  readonly outbox?: {
    process(options?: { limit?: number; signal?: AbortSignal; activeHandlers?: readonly string[] }): Promise<{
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
    /** Null when the projection is neither requested nor installed. */
    searchStatus?(required: boolean): Promise<{ prepared: boolean; ready: boolean; pending: number; model?: string | undefined } | null>
    /** Compares the application's migration manifest with the recorded history. Unavailable when no manifest was supplied. */
    migrationStatus(): Promise<MigrationStatus>
  }
  readonly queryPresets?: import("../../../modules/content/public/query-presets.js").PresetStore
  readonly content?: import("../../../modules/content/public/database.js").ContentDatabase
  readonly hierarchy?: HierarchyDatabaseOperations
  readonly ordering?: OrderingDatabaseOperations
  readonly search?: import("../../../modules/content/search.js").SearchDatabase
  readonly id: string
  readonly capabilities: DatabaseCapabilities
  transaction<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
  /** Keep standalone document list reads and their dependent loads on one snapshot. */
  readDocumentSnapshot?<T>(read: (documents: DatabaseConnectionContext) => Promise<T>): Promise<T>
  readonly documents: DatabaseConnectionContext
  readonly localization?: LocalizationDatabaseOperations
  close(): Promise<void>
}

export interface MigrationStatus {
  readonly owners?: readonly (MigrationStatus & { readonly owner: string })[]
  readonly state: 'up-to-date' | 'pending' | 'incompatible' | 'unavailable'
  readonly applied?: number
  readonly pending?: number
  readonly detail?: string
}

export interface DatabaseAdapterConfig {
  readonly id: string
  initialize(schema: CompiledSchema, encryption?: import('../encryption.js').Protection): Promise<DatabaseAdapter>
}

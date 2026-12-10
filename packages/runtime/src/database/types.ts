import type { AccessControlDatabaseOperations } from '../../../modules/native/iam/persistence.js'
import type { DocumentDatabaseOperations } from '../../../modules/native/content/persistence.js'
import type { OutboxFailurePage, OutboxRetryResult, OutboxStatus } from '../../../modules/native/content/public/outbox.js'
import type { ContentReleaseDatabaseOperations, PublicationScheduleDatabaseOperations } from '../../../modules/native/content/publication/persistence.js'
import type { JobsDatabaseOperations } from '../../../modules/native/jobs/persistence.js'
import type { LocalizationDatabaseOperations } from '../../../modules/native/localization/persistence.js'
import type { DatabaseMediaOperations } from '../../../modules/native/media/persistence.js'
import type { NotificationStorage } from '../../../modules/native/notifications/types.js'
import type { OrderingDatabaseOperations } from '../../../modules/native/ordering/persistence.js'
import type { RedirectDatabaseOperations } from '../../../modules/native/redirects/persistence.js'
import type { HierarchyDatabaseOperations } from '../../../modules/native/taxonomy/persistence.js'
import type { CompiledSchema } from '../schema.js'
import type { TransferArtifactDatabaseOperations } from '../../../modules/native/transfer/persistence.js'

export type * from '../../../modules/native/iam/persistence.js'
export type * from '../../../modules/native/content/persistence.js'
export type * from '../../../modules/native/content/publication/persistence.js'
export type * from '../../../modules/native/jobs/persistence.js'
export type * from '../../../modules/native/localization/persistence.js'
export type * from '../../../modules/native/media/persistence.js'
export type * from '../../../modules/native/ordering/persistence.js'
export type * from '../../../modules/native/redirects/persistence.js'
export type * from '../../../modules/native/taxonomy/persistence.js'
export type { NotificationStorage } from '../../../modules/native/notifications/types.js'
export type { BoundedCount, OutboxFailure, OutboxFailurePage, OutboxRetryResult, OutboxStatus } from '../../../modules/native/content/public/outbox.js'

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
  readonly comments?: import('../../../modules/native/notifications/comments/storage.js').CommentStorage
  readonly media?: DatabaseMediaOperations
}

export interface DatabaseConnectionContext extends DatabaseOperations {
  /** Transaction-scoped native identity directory access for validating stable user references. */
  readonly accessControl?: Pick<AccessControlDatabaseOperations, 'isActiveUser' | 'listEligibleUsers' | 'getUserAuthorization'>
  readonly notifications?: NotificationStorage
}

export interface DatabaseTransaction extends DatabaseConnectionContext {
  readonly jobs?: Pick<JobsDatabaseOperations, 'enqueue'>
  readonly transferArtifacts?: TransferArtifactDatabaseOperations
  readonly contentReleases?: ContentReleaseDatabaseOperations
  readonly outbox?: import('../../../modules/native/content/public/outbox.js').TransactionalOutbox
  savepoint?<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>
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

export interface MigrationStatus {
  readonly state: 'up-to-date' | 'pending' | 'incompatible' | 'unavailable'
  readonly applied?: number
  readonly pending?: number
  readonly detail?: string
}

export interface DatabaseAdapterConfig {
  readonly id: string
  initialize(schema: CompiledSchema): Promise<DatabaseAdapter>
}

import type { Paginated, PaginationInput } from '@aonida/sdk/contracts'
import type { JsonValue } from 'aonida/models'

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
  progress?(thresholdSeconds: number): Promise<{ readonly oldestDueSeconds: number | null; readonly overdueCount: number; readonly capped: boolean; readonly failed: number; readonly conflicts: number }>
  create(input: Omit<StoredPublicationSchedule, 'createdAt' | 'updatedAt' | 'version' | 'lastPhase'>): Promise<StoredPublicationSchedule>
  get(id: string): Promise<StoredPublicationSchedule | null>
  list(input: PublicationScheduleFilters & { readonly window: import('aonida/database/postgres/pagination').WindowRequest }): Promise<Paginated<StoredPublicationSchedule, PaginationInput>>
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
  /** Optional explicit revision per locale, in the same order as `locales`; unlocalized entries use one ID. */
  readonly revisionIds?: readonly string[]
}
export interface StoredContentRelease {
  readonly campaignCount?: number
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
  readonly scopes?: readonly {
    readonly model: string
    readonly documentId: string
    readonly scope: 'document' | 'shared' | 'locale'
    readonly locale: string | null
    readonly before: string | null
    readonly after: string | null
  }[]
  readonly id: string
  readonly status: 'running' | 'succeeded' | 'failed' | 'conflict' | 'cancelled'
  readonly startedAt: string
  readonly completedAt?: string
  readonly error?: { readonly code: string; readonly message: string }
}
export interface ContentReleaseDatabaseOperations {
  readonly campaign?: CampaignStore
  create(input: Omit<StoredContentRelease, 'createdAt' | 'updatedAt' | 'version'>): Promise<StoredContentRelease>
  get(id: string): Promise<StoredContentRelease | null>
  list(input: ContentReleaseFilters & { readonly window: import('aonida/database/postgres/pagination').WindowRequest }): Promise<Paginated<StoredContentRelease, PaginationInput>>
  listScheduledRange(input: { readonly from: string; readonly to: string; readonly limit: number }): Promise<readonly StoredContentRelease[]>
  update(input: { readonly id: string; readonly expectedVersion: number; readonly name?: string; readonly description?: string | null; readonly entries?: readonly StoredContentReleaseEntry[]; readonly status?: ContentReleaseStatus; readonly scheduledAt?: string | null; readonly timeZone?: string | null; readonly executionId?: string | null; readonly history?: readonly ContentReleaseExecutionRecord[]; readonly failure?: { readonly code: string; readonly message: string } | null; readonly result?: JsonValue | null }): Promise<StoredContentRelease | null>
  claim(input: { readonly id: string; readonly expectedVersion: number; readonly executionId: string }): Promise<StoredContentRelease | null>
}

export interface CampaignMember {
  readonly id: string
  readonly releaseId: string
  readonly model: string
  readonly documentId: string
  readonly scope: 'document' | 'shared' | 'locale'
  readonly locale: string
  readonly version: number
  readonly author: string
  readonly snapshot: {
    readonly source: 'published' | 'draft' | 'revision' | 'checkpoint' | 'new'
    readonly sourceVersion: number
    readonly releaseOnly?: boolean
    readonly sourceId?: string
    readonly sourceReleaseId?: string
    readonly schemaVersion: string
    readonly base: string | null
    readonly baseVersion?: number
    readonly sharedBase?: string | null
    readonly mediaSources?: readonly { model: string; id: string; sourceVersion: string }[]
    readonly intent: 'publish' | 'withdraw'
    readonly values: Readonly<Record<string, JsonValue>>
    readonly references: readonly import('../references.js').ContentReference[]
  }
}

export interface CampaignStore {
  reservesIdentity(model: string, documentId: string): Promise<boolean>
  hasDocument(releaseId: string, model: string, documentId: string): Promise<boolean>
  read(releaseId: string, id: string, version?: number): Promise<CampaignMember | null>
  /** Bind every active head to one checked release version without exposing a partial manifest. */
  readHeads?(releaseId: string, expectedVersion: number): Promise<readonly CampaignMember[] | null>
  history(releaseId: string, id: string, before?: number): Promise<readonly { version: number; author: string }[]>
  /** Requires the enclosing Local API transaction. */
  save(member: CampaignMember, action: 'add' | 'edit' | 'discard', expectedReleaseVersion?: number): Promise<number>
}

export interface ContentReleaseFilters { readonly status?: ContentReleaseStatus; readonly createdBy?: string; readonly scope?: readonly { model: string; operation: string; revisions: boolean }[] }

export interface PublicationScheduleFilters { readonly status?: PublicationScheduleStatus; readonly model?: string; readonly documentId?: string; readonly locale?: string; readonly createdBy?: string }

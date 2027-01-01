import type { DatabasePredicate, DocumentReference } from '../content/persistence.js'
import type { MediaCatalogPage, MediaCatalogQuery, MediaUsagePage } from './catalog.js'
import type { NormalizedPagination } from 'aonida/models/pagination'
import type { MediaRecipe } from './recipe.js'
import type { StoredMediaFileDetails } from './metadata.js'

export interface MediaObjectRecord extends DocumentReference {
  /** Opaque identifier owned by the selected storage provider; never derived from the asset ID. */
  readonly objectKey: string
  readonly storage: string
  readonly state: 'staged' | 'ready' | 'pending'
  readonly archived?: boolean
  readonly kind?: 'image' | 'video' | 'audio' | 'file'
  readonly file?: StoredMediaFileDetails | null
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
  readonly status: 'pending' | 'claimed' | 'finalizing' | 'cancelled' | 'completed' | 'expired'
  readonly subject?: string
  readonly origin?: string
  readonly nonce?: string
  readonly claimEndpoint?: string
  readonly receiptHash?: string
  readonly finalizingAt?: string
  /** Provider identity persisted only after application verification, for idempotent finalization recovery. */
  readonly providerObjectKey?: string
  readonly multipart?: {
    readonly uploadId: string
    readonly partSize: number
    readonly confirmedParts?: readonly { readonly partNumber: number; readonly size: number; readonly etag: string }[]
    readonly cleanupStatus?: 'pending' | 'failed'
  }
}

export interface MediaRenditionRecord extends DocumentReference {
  readonly renditionId: string
  readonly storage: string
  readonly objectKey: string
  readonly state: 'staged' | 'ready' | 'pending'
  readonly recipe: MediaRecipe
  readonly kind: 'image' | 'video' | 'audio'
  readonly file?: StoredMediaFileDetails | null
  readonly createdAt: string
}

/** Optional media persistence supplied by adapters that support upload collections. */
export interface DatabaseMediaOperations {
  sharedKey(input: DocumentReference & { storage: string; objectKey: string }, owner: "object" | "history" | { renditionId: string }): Promise<boolean>
  bindStagedSource(input: MediaObjectRecord, key: string): Promise<void>
  archiveSource(input: DocumentReference & { readonly storage: string; readonly objectKey: string; readonly version: string }): Promise<void>
  retainedSources(input?: DocumentReference, limit?: number): Promise<readonly (DocumentReference & { storage: string; objectKey: string; version: string })[]>
  removeSources(input: DocumentReference): Promise<void>
  listCatalog(input: MediaCatalogQuery & { readonly searchFields: ReadonlyMap<string, readonly string[]>; readonly models: readonly string[]; readonly plan: NormalizedPagination; readonly cursorSecret?: string; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate }[] }): Promise<MediaCatalogPage>
  listUsage(input: DocumentReference & { readonly releaseOwner?: string; readonly locales?: readonly string[]
    readonly hideWorking?: boolean; readonly hideHistory?: boolean; readonly limit: number; readonly offset: number; readonly recordWhereByModel?: readonly { readonly model: string; readonly where?: DatabasePredicate; readonly deny?: boolean }[]; readonly visibility?: readonly import('./catalog.js').MediaUsageVisibility[] }): Promise<MediaUsagePage>
  invalidateIndex(): Promise<void>
  /** Only source document edits may share the index lock. Maintenance and deletion require exclusivity. */
  lockIndex(mode?: 'edit'): Promise<void>
  syncDocument(input: DocumentReference): Promise<void>
  rebuildIndex(): Promise<number>
  /** Private reference-index evidence. Readiness does not cover storage ownership or retained release pins. */
  referenceState?(input: DocumentReference): Promise<'unavailable' | 'active' | 'historical' | 'unused'>
  /** Opaque digest over complete references and active release pins for read-only impact revalidation. */
  retirementFingerprint?(input: DocumentReference): Promise<string | null>
  checkDeletion(input: DocumentReference): Promise<void>
  putObject(input: MediaObjectRecord): Promise<void>
  updateUploadIntent(input: DocumentReference & { readonly intent: MediaUploadIntentRecord }): Promise<void>
  findObject(input: DocumentReference): Promise<MediaObjectRecord | null>
  findObjects?(model: string, ids: readonly string[]): Promise<readonly MediaObjectRecord[]>
  setArchived(input: DocumentReference, archived: boolean): Promise<void>
  lockObject(input: DocumentReference, skipLocked?: boolean): Promise<MediaObjectRecord | null>
  removeObject(input: DocumentReference): Promise<void>
  listObjects(): Promise<readonly MediaObjectRecord[]>
  putRendition(input: MediaRenditionRecord): Promise<void>
  findRendition(input: DocumentReference & { readonly renditionId: string }): Promise<MediaRenditionRecord | null>
  lockRendition(input: DocumentReference & { readonly renditionId: string }, skipLocked?: boolean): Promise<MediaRenditionRecord | null>
  listRenditions(input: DocumentReference): Promise<readonly MediaRenditionRecord[]>
  listAllRenditions(): Promise<readonly MediaRenditionRecord[]>
  removeRendition(input: DocumentReference & { readonly renditionId: string }): Promise<void>
  findVisualAssetIds(input: { model: string; kind?: 'image' | 'video'; search?: string; searchFields: readonly string[]; where?: DatabasePredicate; window: import('aonida/database/postgres/pagination').WindowRequest }): Promise<import('@aonida/sdk/contracts').Paginated<string, import('@aonida/sdk/contracts').PaginationInput>>
  listAssets(): Promise<readonly DocumentReference[]>
}

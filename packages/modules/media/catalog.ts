import type { FilterExpression } from 'aonida/contracts/dashboard'

import type { MediaFraming } from './framing.js'
import type { ErrorCode, OperationErrorReason, OperationMessage, OperationParameters } from "aonida/errors"
import type { Paginated, Pagination, PaginationInput } from '@aonida/sdk/contracts'

import { mediaKinds, mediaSorts } from 'aonida/contracts/dashboard'
export { mediaKinds, mediaSorts, mediaFilterOperators, mediaFilterComparison, parseMediaFilterExpression } from 'aonida/contracts/dashboard'
export type MediaKind = typeof mediaKinds[number]
export type MediaSort = typeof mediaSorts[number]
export interface MediaIdentity { readonly model: string; readonly id: string }
export interface MediaFileDetails {
  readonly filename: string
  readonly contentType: string
  readonly size: number
  readonly width?: number
  readonly height?: number
  readonly format?: string
  readonly duration?: number
  readonly orientation?: number
  readonly channels?: number
  readonly sampleRate?: number
  /** SHA-256 identity of the embedded profile, never a converted profile. */
  readonly colorProfileId?: string
  readonly rotation?: number
  readonly videoCodec?: string
  readonly audioCodec?: string
  readonly trackCount?: number
}
export interface MediaCatalogEntry extends MediaIdentity {
  readonly filename: string
  readonly createdAt: string
  readonly kind: MediaKind | null
  readonly file: MediaFileDetails | null
  readonly framing?: MediaFraming
  readonly poster?: MediaIdentity & { readonly file: MediaFileDetails; readonly framing?: MediaFraming }
}
export interface MediaCatalogQuery {
  readonly tags?: import('aonida/contracts/dashboard').TagFilter
  /** Trusted server context; never parsed from URL or request body. */
  readonly context?: import('../content/types.js').OperationContext
  readonly filterExpression?: FilterExpression
  readonly model?: string | readonly string[]
  readonly kinds?: readonly MediaKind[]
  readonly search?: string
  readonly sort?: MediaSort
  readonly pagination?: Pagination
  readonly from?: string
  readonly to?: string
  readonly minBytes?: number
  readonly maxBytes?: number
}
export type MediaCatalogPage = Paginated<MediaCatalogEntry, PaginationInput>
export interface MediaReferenceEntry {
  /** Stable identity of this reference occurrence within the owning revision. */
  readonly occurrenceId: string
  readonly sourceVersion?: string
  readonly pinned?: boolean
  readonly model: string
  readonly id: string
  readonly recordId: string
  readonly locale: string | null
  readonly scope: 'working' | 'published' | 'revision'
  readonly path: string
  readonly title: string | null
  readonly poster: boolean
}
/** Schema paths hidden from editorial readers, applied before usage counts and pagination. */
export interface MediaUsageVisibility {
  readonly model: string
  readonly paths: readonly string[]
}
export interface MediaUsagePage {
  readonly ready: boolean
  /** Conservative actor-safe result from complete reference and active release-pin coverage. */
  readonly retirement?: 'blocked' | 'incomplete' | 'history-only' | 'unused'
  readonly total: number
  readonly documents: number
  readonly working: number
  readonly published: number
  readonly historical: number
  /** Historical occurrences selected by an active release owned by this editor. */
  readonly pinned?: number
  readonly posters: number
  readonly docs: readonly MediaReferenceEntry[]
}
export type MediaRetirementStatus = NonNullable<MediaUsagePage['retirement']>
export interface MediaRetirementReview extends MediaIdentity {
  readonly actor: { readonly type: 'user' | 'system' | 'integration'; readonly id: string }
  readonly scope: 'media.permanent-delete'
  readonly expectedVersion: number
  readonly expectedSourceVersion?: string
  readonly status: MediaRetirementStatus
  readonly evidence: {
    readonly referenceIndex: 'complete' | 'incomplete'
    readonly assetVersion: 'verified' | 'incomplete'
    readonly currentSource: 'verified' | 'incomplete'
    readonly retainedSources: 'none' | 'verified' | 'incomplete'
  }
  /** Opaque change detector only; a write must recompute under its own boundary. */
  readonly impactToken: string
}
export interface MediaRetirementRevalidation {
  readonly unchanged: boolean
  readonly current: MediaRetirementReview
}
export interface MediaRetirementRevalidationInput extends MediaIdentity {
  readonly scope: MediaRetirementReview['scope']
  readonly expectedVersion: number
  readonly expectedSourceVersion?: string
  readonly impactToken: string
}
export interface MediaRetirementConfirmationInput extends MediaRetirementRevalidationInput {
  readonly confirm: true
}
export interface MediaRetirementConfirmation {
  readonly confirmed: boolean
  readonly current: MediaRetirementReview
  readonly reason?: 'changed' | 'blocked' | 'incomplete'
}
export interface MediaDeleteResult extends MediaIdentity {
  readonly status: 'deleted' | 'pending' | 'blocked' | 'failed'
  readonly reason?: 'assetReferenced' | 'outcomeUnknown' | 'operationFailed'
  readonly errorCode?: ErrorCode
  readonly errorReason?: OperationErrorReason
  readonly params?: OperationParameters
  readonly presentation?: OperationMessage
  /** @deprecated Use reason, errorCode, params, and presentation. */
  readonly message?: string
}

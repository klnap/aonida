import { choiceOperators, comparisonForFilter, orderedOperators, parseFilterExpression } from '../../../runtime/src/filter-expression.js'
import type { FilterCondition, FilterExpression, FilterOperator } from '../../../runtime/src/filter-expression.js'
import type { FieldCondition } from '../content/types.js'

import type { MediaFraming } from './framing.js'
import type { ErrorCode, OperationErrorReason, OperationMessage, OperationParameters } from '../../../runtime/src/errors.js'

export const mediaKinds = ['image', 'video', 'audio', 'file'] as const
export const mediaSorts = ['-createdAt', 'createdAt', 'filename', '-filename', 'size', '-size'] as const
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
  /** Trusted server context; never parsed from URL or request body. */
  readonly context?: import('../content/types.js').OperationContext
  readonly filterExpression?: FilterExpression
  readonly models?: readonly string[]
  readonly kinds?: readonly MediaKind[]
  readonly search?: string
  readonly sort?: MediaSort
  readonly page?: number
  readonly limit?: number
  readonly from?: string
  readonly to?: string
  readonly minBytes?: number
  readonly maxBytes?: number
}
export interface MediaCatalogPage {
  readonly docs: readonly MediaCatalogEntry[]
  readonly total: number
  readonly page: number
  readonly limit: number
}
export interface MediaReferenceEntry {
  readonly model: string
  readonly id: string
  readonly recordId: string
  readonly locale: string | null
  readonly scope: 'working' | 'published' | 'revision'
  readonly path: string
  readonly title: string | null
  readonly poster: boolean
}
export interface MediaUsagePage {
  readonly ready: boolean
  readonly total: number
  readonly documents: number
  readonly working: number
  readonly published: number
  readonly historical: number
  readonly posters: number
  readonly docs: readonly MediaReferenceEntry[]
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

export function mediaFilterOperators(field: string): readonly FilterOperator[] {
  if (field === 'collection' || field === 'kind') return choiceOperators
  if (field === 'createdAt' || field === 'size') return orderedOperators
  return []
}

export function mediaFilterComparison(condition: FilterCondition): FieldCondition | undefined {
  if (!mediaFilterOperators(condition.field).includes(condition.operator)) return
  return comparisonForFilter(condition, value => {
    if (condition.field === 'collection') return /^[a-z][a-z0-9-]{0,62}$/.test(value) ? value : undefined
    if (condition.field === 'kind') return mediaKinds.some(kind => kind === value) ? value : undefined
    if (condition.field === 'size') return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    const date = new Date(value)
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return value
  })
}

export function parseMediaFilterExpression(input: unknown): FilterExpression | undefined {
  const expression = parseFilterExpression(input)
  if (expression?.every(condition => mediaFilterComparison(condition))) return expression
}

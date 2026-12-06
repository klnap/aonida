import type { CompiledField, CompiledModel } from '../schema.js'
import type { CompiledSearchField } from '../search.js'
import type { ContentFilterOperator, JsonValue } from '../types.js'

export type ContentOperation = 'find' | 'findOne' | 'findById' | 'singleton' | 'count'
export type ContentScalar = string | number | boolean | null
export type ContentWhere = Readonly<Record<string, unknown>>
export type ContentSelect = Readonly<Record<string, true | ContentNestedSelect>>
export interface ContentNestedSelect {
  // Keep the index open so directive properties can retain their precise types
  // without intersecting them with a narrower recursive field value union.
  readonly [field: string]: unknown
  readonly $where?: ContentWhere
  readonly $sort?: string | readonly string[]
  readonly $limit?: number
  readonly $on?: Readonly<Record<string, ContentSelect>>
}
export type ContentPagination =
  | { readonly mode: 'page'; readonly page?: number; readonly limit?: number; readonly includeTotal?: boolean }
  | { readonly mode: 'cursor'; readonly after?: string; readonly limit?: number }
export type ContentSortInput = string | readonly string[]

interface ContentQueryOptions {
  readonly locale?: string
  readonly draft?: boolean
  readonly where?: ContentWhere
  readonly search?: string
  readonly sort?: ContentSortInput
  readonly select?: ContentSelect
  readonly pagination?: ContentPagination
}
export type ContentQueryRequest = ContentQueryOptions & (
  | { readonly operation?: 'find'; readonly collection: string; readonly singleton?: never; readonly id?: never }
  | { readonly operation: 'findOne'; readonly collection: string; readonly singleton?: never; readonly id?: never; readonly pagination?: never; readonly sort?: never }
  | { readonly operation: 'findById'; readonly collection: string; readonly id: string; readonly singleton?: never; readonly where?: never; readonly search?: never; readonly sort?: never; readonly pagination?: never }
  | { readonly operation?: 'singleton'; readonly singleton: string; readonly collection?: never; readonly id?: never; readonly where?: never; readonly search?: never; readonly sort?: never; readonly pagination?: never }
  | { readonly operation: 'count'; readonly collection: string; readonly singleton?: never; readonly id?: never; readonly select?: never; readonly sort?: never; readonly pagination?: never }
  | { readonly queries: Readonly<Record<string, ContentSubquery>>; readonly operation?: never; readonly collection?: never; readonly singleton?: never; readonly id?: never }
)
export type ContentSubquery = ContentQueryOptions & (
  | { readonly operation?: 'find'; readonly collection: string; readonly singleton?: never; readonly id?: never }
  | { readonly operation: 'findOne'; readonly collection: string; readonly singleton?: never; readonly id?: never; readonly pagination?: never; readonly sort?: never }
  | { readonly operation: 'findById'; readonly collection: string; readonly id: string; readonly singleton?: never; readonly where?: never; readonly search?: never; readonly sort?: never; readonly pagination?: never }
  | { readonly operation?: 'singleton'; readonly singleton: string; readonly collection?: never; readonly id?: never; readonly where?: never; readonly search?: never; readonly sort?: never; readonly pagination?: never }
  | { readonly operation: 'count'; readonly collection: string; readonly singleton?: never; readonly id?: never; readonly select?: never; readonly sort?: never; readonly pagination?: never }
)

export interface ContentDraftGrant {
  readonly expiresAt: number
  readonly resources: readonly {
    readonly model: string
    readonly ids: 'all' | readonly string[]
    readonly locales: 'all' | readonly string[]
    readonly fields?: readonly string[]
  }[]
}
export interface ContentExecutionContext {
  readonly signal?: AbortSignal
  /** Supplied only by trusted server integration after authenticating the preview grant. */
  readonly draftGrant?: ContentDraftGrant
}

export type ContentPredicate =
  | { readonly kind: 'and' | 'or'; readonly predicates: readonly ContentPredicate[] }
  | { readonly kind: 'not'; readonly predicate: ContentPredicate }
  | { readonly kind: 'condition'; readonly field: CompiledField; readonly path: readonly string[]; readonly operator: ContentFilterOperator; readonly value?: JsonValue }
  | { readonly kind: 'relation'; readonly field: CompiledField; readonly path: readonly string[]; readonly target: CompiledModel; readonly predicate: ContentPredicate }
  | { readonly kind: 'quantifier'; readonly field: CompiledField; readonly path: readonly string[]; readonly quantifier: 'some' | 'none' | 'every'; readonly predicate: ContentPredicate }
  | { readonly kind: 'identity'; readonly operator: 'equals' | 'notEquals' | 'in'; readonly value: string | readonly string[] }
export interface ContentSort {
  readonly field: CompiledField
  readonly path: readonly string[]
  readonly direction: 'asc' | 'desc'
}
export interface ContentProjection {
  readonly fields: readonly ContentProjectionField[]
}
export interface ContentProjectionField {
  readonly field?: CompiledField
  readonly name: string
  readonly mode: 'identity' | 'value' | 'nested' | 'relation' | 'media'
  readonly identity?: true
  readonly media?: readonly string[]
  readonly projection?: ContentProjection
  readonly target?: CompiledModel
  readonly where?: ContentPredicate
  readonly sort?: readonly ContentSort[]
  readonly limit?: number
  readonly blocks?: Readonly<Record<string, ContentProjection>>
  /** Rich Text-specific response extension. Content remains included in either case. */
  readonly toc?: true
}
export interface ContentPlannedQuery {
  readonly key?: string
  readonly operation: ContentOperation
  readonly model: CompiledModel
  readonly id?: string
  readonly locale?: string
  readonly draft: boolean
  readonly where?: ContentPredicate
  readonly search?: string
  readonly searchFields?: readonly CompiledSearchField[]
  readonly sort: readonly ContentSort[]
  readonly projection?: ContentProjection
  readonly pagination?: ContentPagination
}
export interface ContentQueryPlan {
  readonly composite: boolean
  readonly queries: readonly ContentPlannedQuery[]
}
export type ContentExecutor = (plan: ContentQueryPlan, context: ContentExecutionContext) => Promise<unknown>

export type ContentErrorCode = 'INVALID_REQUEST' | 'UNKNOWN_MODEL' | 'NOT_PUBLIC' | 'INVALID_SELECTION' |
  'INVALID_FILTER' | 'INVALID_SORT' | 'INVALID_LOCALE' | 'MODEL_LOCALE_UNAVAILABLE' | 'MODEL_LOCALE_REQUIRED' | 'INVALID_PAGINATION' | 'INVALID_CURSOR' |
  'DRAFT_UNAUTHORIZED' | 'FIND_ONE_MULTIPLE' | 'QUERY_LIMIT' | 'REQUEST_TOO_LARGE' | 'SEARCH_UNAVAILABLE' | 'SEARCH_INCOMPLETE' |
  'DATABASE_TIMEOUT' | 'INTERNAL_ERROR'
export class ContentError extends Error {
  constructor(
    readonly status: number,
    readonly code: ContentErrorCode,
    message: string,
    readonly details?: { readonly path?: string | undefined; readonly limit?: number | undefined; readonly queryKey?: string | undefined } | undefined,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'ContentError'
  }
}

export const CONTENT_QUERY_PATH = '/api/content/v1/query'
export const CONTENT_LOCALIZATION_PATH = '/api/content/v1/localization'

export const CONTENT_QUERY_LIMITS = Object.freeze({
  requestBytes: 64 * 1024,
  getUrlBytes: 8 * 1024,
  compositeQueries: 12,
  aggregateFields: 500,
  aggregateRequestNodes: 1000,
  filterDepth: 8,
  filterNodes: 100,
  selectionDepth: 8,
  selectionFields: 100,
  relationDepth: 4,
  relationExpansions: 10_000,
  nestedLimit: 100,
  pageSize: 100,
  cursorBytes: 2048,
  searchLength: 120,
  searchTerms: 16,
  responseBytes: 2 * 1024 * 1024,
  richTextBytes: 512 * 1024,
  richTextNodes: 10_000,
  executionMs: 5000,
  requestMs: 10000,
})

export type { ContentFilterOperator }

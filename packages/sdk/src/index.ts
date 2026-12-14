import { createContentTransport, createRedirectTransport } from './transport.js'
import type { ContentRequestOptions, ContentTransportOptions } from './transport.js'
import type { CompositeInput, CompositeResult, ContentSchemaDefinition, Exact, QueryInput, QueryResult } from './types.js'
import type { ContentRedirectRequest, ContentRedirectResult } from './contracts.js'

export { pagination } from './pagination.js'
export type { CursorPaginationOptions, PagePaginationOptions } from './pagination.js'
export { ContentRequestError } from './transport.js'
export type { ContentProblem, ContentProblemCode, ContentRequestOptions } from './transport.js'
export type {
  CompositeInput, CompositeResult, ContentMedia, ContentSchemaDefinition, CursorPageInfo, PageInfo,
  QueryInput, QueryResult, RichTextData, RichTextDataWithToc, RichTextMark, RichTextNode, Select, Where,
} from './types.js'
export type { TableOfContentsItem } from './contracts.js'
export type { ContentRedirectResult } from './contracts.js'
export type { ContentRedirectRequest } from './contracts.js'

export interface ContentClientOptions<S extends ContentSchemaDefinition> extends ContentTransportOptions {
  readonly locale?: string
}

type Method = 'find' | 'findOne' | 'findById' | 'single' | 'count'
type Call<S extends ContentSchemaDefinition, M extends Method> = <const Q extends QueryInput<S, M> & Exact<Q, QueryInput<S, M>>>(
  query: Q, options?: ContentRequestOptions,
) => Promise<QueryResult<S, M, Q>>

export interface ContentClient<S extends ContentSchemaDefinition> {
  readonly find: Call<S, 'find'>
  readonly findOne: Call<S, 'findOne'>
  readonly findById: Call<S, 'findById'>
  readonly single: Call<S, 'single'>
  readonly count: Call<S, 'count'>
  query<const Q extends CompositeInput<S> & Exact<Q, CompositeInput<S>>>(query: Q, options?: ContentRequestOptions): Promise<CompositeResult<S, Q>>
  resolveRedirect(path: string | ContentRedirectRequest, options?: ContentRequestOptions): Promise<ContentRedirectResult | null>
}

export function createClient<S extends ContentSchemaDefinition>(config: ContentClientOptions<S>): ContentClient<S> {
  const transport = createContentTransport(config)
  const redirectTransport = createRedirectTransport(config)
  const locale = config.locale
  const withLocale = <Q extends { readonly locale?: string }>(query: Q) =>
    query.locale === undefined && locale !== undefined ? { ...query, locale } : query

  return {
    async find<const Q extends QueryInput<S, 'find'> & Exact<Q, QueryInput<S, 'find'>>>(query: Q, options?: ContentRequestOptions): Promise<QueryResult<S, 'find', Q>> {
      return await transport({ ...withLocale(query), operation: 'find' }, options) as QueryResult<S, 'find', Q>
    },
    async findOne<const Q extends QueryInput<S, 'findOne'> & Exact<Q, QueryInput<S, 'findOne'>>>(query: Q, options?: ContentRequestOptions): Promise<QueryResult<S, 'findOne', Q>> {
      return await transport({ ...withLocale(query), operation: 'findOne' }, options) as QueryResult<S, 'findOne', Q>
    },
    async findById<const Q extends QueryInput<S, 'findById'> & Exact<Q, QueryInput<S, 'findById'>>>(query: Q, options?: ContentRequestOptions): Promise<QueryResult<S, 'findById', Q>> {
      return await transport({ ...withLocale(query), operation: 'findById' }, options) as QueryResult<S, 'findById', Q>
    },
    async single<const Q extends QueryInput<S, 'single'> & Exact<Q, QueryInput<S, 'single'>>>(query: Q, options?: ContentRequestOptions): Promise<QueryResult<S, 'single', Q>> {
      return await transport({ ...withLocale(query), operation: 'single' }, options) as QueryResult<S, 'single', Q>
    },
    async count<const Q extends QueryInput<S, 'count'> & Exact<Q, QueryInput<S, 'count'>>>(query: Q, options?: ContentRequestOptions): Promise<QueryResult<S, 'count', Q>> {
      return await transport({ ...withLocale(query), operation: 'count' }, options) as QueryResult<S, 'count', Q>
    },
    async query<const Q extends CompositeInput<S> & Exact<Q, CompositeInput<S>>>(query: Q, options?: ContentRequestOptions): Promise<CompositeResult<S, Q>> {
      return await transport(withLocale(query), options) as CompositeResult<S, Q>
    },
    resolveRedirect(path, options) { return redirectTransport(path, options) },
  }
}

import type { DynamicTableValue, PublicQueryField, PublicQuerySchema, PublicTableColumn } from './contracts.js'
import type { ContentMediaField, JsonValue } from './contracts.js'
import type { MediaCrop, MediaFocalPoint, MediaFraming } from './contracts.js'
import type { TableOfContentsItem } from './contracts.js'
import type { Pagination, PaginationInput, PaginationResult as PageResult } from './contracts.js'

export type ContentSchemaDefinition = PublicQuerySchema

type Fields = readonly PublicQueryField[]
type Field<F extends Fields, K> = Extract<F[number], { name: K }>
type Children<F> = F extends { fields: infer C extends Fields } ? C : []
type Blocks<F> = F extends { blocks: readonly (infer B)[] } ? B : never
type MediaKeys<F> = F extends { media: readonly (infer K extends ContentMediaField)[] } ? K : never
type Model<S extends ContentSchemaDefinition, N> = Extract<S['models'][number], { id: N }>
type Models<S extends ContentSchemaDefinition, Single extends boolean> = Extract<S['models'][number], { single: Single }>['id']
type Relation<S extends ContentSchemaDefinition, F> = F extends { relationTo: infer N } ? Model<S, N>['fields'] : []
type Next<D extends readonly unknown[]> = [...D, 0]
type NonEmpty<T> = { [K in keyof T]-?: Required<Pick<T, K>> & Omit<T, K> }[keyof T]
type OneOf<T> = { [K in keyof T]: Required<Pick<T, K>> & { [P in Exclude<keyof T, K>]?: never } }[keyof T]
type Identity = { readonly id?: true }
type LogicalId = `${string}_${string}`

export interface RichTextMark {
  readonly type: string
  readonly attrs?: Readonly<Record<string, JsonValue>>
}
export interface RichTextNode {
  readonly type: string
  readonly attrs?: Readonly<Record<string, JsonValue>>
  readonly marks?: readonly RichTextMark[]
  readonly text?: string
  readonly content?: readonly RichTextNode[]
}
export interface RichTextData extends RichTextNode { readonly type: 'doc' }
export type RichTextDataWithToc = RichTextData & { readonly toc: readonly TableOfContentsItem[] }

export interface ContentMedia {
  readonly id: LogicalId
  readonly url: string
  readonly filename: string | null
  readonly mimeType: string | null
  readonly width: number | null
  readonly height: number | null
  readonly size: number | null
  readonly duration: number | null
  readonly alt: string | null
  readonly caption: string | null
  readonly framing: MediaFraming | null
  readonly crop: MediaCrop | null
  readonly focalPoint: MediaFocalPoint | null
  readonly poster: Pick<ContentMedia, 'id' | 'url' | 'width' | 'height' | 'framing'> | null
}

type SortPaths<F extends Fields, D extends readonly unknown[] = []> = D['length'] extends 8 ? never : {
  [K in F[number]['name']]: Field<F, K> extends { type: 'group' } ? `${K}.${SortPaths<Children<Field<F, K>>, Next<D>>}`
    : Field<F, K> extends { sort: true } ? K : never
}[F[number]['name']]
type SortKey<F extends Fields> = SortPaths<F> | `-${SortPaths<F>}`
  | `${SortPaths<F>}:nulls-first` | `${SortPaths<F>}:nulls-last`
  | `-${SortPaths<F>}:nulls-first` | `-${SortPaths<F>}:nulls-last`
type Sort<F extends Fields> = SortKey<F> | readonly [SortKey<F>, ...SortKey<F>[]]

type Scalar<F> = F extends { resultType: 'money' } ? { readonly amount: string; readonly currency: string }
  : F extends { resultType: 'json' } ? JsonValue
    : F extends { dataType: 'number' } ? number : F extends { dataType: 'bigInteger' | 'decimal' } ? string : F extends { dataType: 'boolean' } ? boolean : string
type Value<F> = F extends { options: readonly (infer Option extends string)[] } ? Option : Scalar<F>
type TableColumnValue<C> = C extends { dataType: 'number' } ? number : C extends { dataType: 'boolean' } ? boolean
  : C extends { options: readonly (infer Option extends string)[] } ? Option : string
type FixedTableCells<C extends readonly PublicTableColumn[]> = { [K in C[number] as K['name']]?: TableColumnValue<K> | null }
type TableValue<F> = F extends { columns: infer C extends readonly PublicTableColumn[] }
  ? { readonly columns: C; readonly rows: readonly { readonly id: `row_${string}`; readonly cells: FixedTableCells<C> }[] }
  : DynamicTableValue
type Operators<F> = F extends { filter: readonly (infer Op extends string)[] } ? Op | ('equals' extends Op ? 'eq' : never) : never
type Predicate<Op extends string, V> = NonEmpty<{
  readonly [K in Op]?: K extends 'in' ? readonly [V | null, ...(V | null)[]]
    : K extends 'exists' ? boolean : K extends 'eq' | 'equals' | 'notEquals' ? V | null : V
}>
type Quantifier<W> = OneOf<{ readonly some: W; readonly none: W; readonly every: W }>
type WhereRecord<S extends ContentSchemaDefinition, F extends Fields, I extends boolean, D extends readonly unknown[] = []> =
  D['length'] extends 8 ? never : {
    readonly [K in F[number]['name'] as Field<F, K> extends { filterable: true } ? K : never]?: FieldWhere<S, Field<F, K>, Next<D>>
  } & {
    readonly and?: readonly [WhereRecord<S, F, I, Next<D>>, ...WhereRecord<S, F, I, Next<D>>[]]
    readonly or?: readonly [WhereRecord<S, F, I, Next<D>>, ...WhereRecord<S, F, I, Next<D>>[]]
    readonly not?: WhereRecord<S, F, I, Next<D>>
  } & (I extends true ? { readonly id?: OneOf<{
    readonly equals: string; readonly notEquals: string; readonly in: readonly [string, ...string[]]
  }> } : {})
type FieldWhere<S extends ContentSchemaDefinition, F, D extends readonly unknown[]> =
  F extends { type: 'relationship'; hasMany: true } ? Quantifier<WhereRecord<S, Relation<S, F>, true, D>> | (Model<S, RelationModelId<F>> extends { hierarchy: true } ? { readonly subtree: WhereRecord<S, Relation<S, F>, true, D> } : never)
  : F extends { type: 'relationship' } ? WhereRecord<S, Relation<S, F>, true, D> | Predicate<Operators<F>, string> | (Model<S, RelationModelId<F>> extends { hierarchy: true } ? { readonly subtree: WhereRecord<S, Relation<S, F>, true, D> } : never)
  : F extends { type: 'array' } ? Quantifier<WhereRecord<S, Children<F>, false, D>>
  : F extends { type: 'group' } ? WhereRecord<S, Children<F>, false, D>
  : Predicate<Operators<F>, Scalar<F>>
type RelationModelId<F> = F extends { relationTo: infer N extends string } ? N : never

type Selection<S extends ContentSchemaDefinition, F extends Fields, D extends readonly unknown[]> = {
  readonly [K in F[number]['name']]?: true | FieldSelection<S, Field<F, K>, Next<D>>
}
type FieldSelection<S extends ContentSchemaDefinition, F, D extends readonly unknown[]> =
  D['length'] extends 8 ? never
  : F extends { toc: true } ? { readonly toc: true }
  : F extends { type: 'assetUsage' } ? NonEmpty<{ readonly [K in MediaKeys<F>]?: true }>
  : F extends { type: 'group' } ? NonEmpty<Selection<S, Children<F>, D>>
  : F extends { type: 'array' } ? NonEmpty<Selection<S, Children<F>, D>> & { readonly $limit?: number }
  : F extends { type: 'blocks' } ? { readonly $on: NonEmpty<{
    readonly [B in Blocks<F> as B extends { id: infer K extends string } ? K : never]?: NonEmpty<Selection<S, Children<B>, Next<D>>>
  }> }
  : F extends { hierarchyOperation: 'children' | 'descendants' } ? NonEmpty<Identity & Selection<S, Relation<S, F>, D>> &
    { readonly $where?: WhereRecord<S, Relation<S, F>, true>; readonly $limit?: number }
  : F extends { hierarchyOperation: 'parent' | 'ancestors' } ? NonEmpty<Identity & Selection<S, Relation<S, F>, D>>
  : F extends { type: 'relationship' } ? NonEmpty<Identity & Selection<S, Relation<S, F>, D>> &
    (F extends { hasMany: true } ? { readonly $where?: WhereRecord<S, Relation<S, F>, true>; readonly $sort?: Sort<Relation<S, F>>; readonly $limit?: number } : {}) &
    (F extends { hierarchyScope?: 'direct' | 'subtree' } ? { readonly scope?: 'direct' | 'subtree' } : {})
  : never

export type Select<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> =
  NonEmpty<Identity & Selection<S, Model<S, N>['fields'], []>>
export type Where<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> =
  WhereRecord<S, Model<S, N>['fields'], true>

type Selected<Q, K extends PropertyKey, Fallback> = K extends keyof Q ? Q[K] | (undefined extends Q[K] ? Fallback : never) : Fallback
type RecordResult<S extends ContentSchemaDefinition, F extends Fields, P> = P extends true | undefined
  ? { [K in F[number]['name']]: FieldResult<S, Field<F, K>, true> }
  : { [K in keyof P as K extends F[number]['name'] | 'id' ? K : never]-?: K extends 'id' ? LogicalId : FieldResult<S, Field<F, K>, P[K]> }
type BlockResult<S extends ContentSchemaDefinition, B, Q> = B extends { id: infer Id extends string }
  ? Q extends { $on: infer Variants } ? Id extends keyof Variants
    ? { type: Id } & RecordResult<S, Children<B>, Variants[Id]> : never
    : { type: Id } & RecordResult<S, Children<B>, true> : never
type FieldResult<S extends ContentSchemaDefinition, F, P> = (
  F extends { type: 'richText' } ? P extends { toc: true } ? RichTextDataWithToc : RichTextData
  : F extends { type: 'assetUsage' } ? Pick<ContentMedia, P extends true | undefined ? MediaKeys<F> : Extract<keyof P, MediaKeys<F>>>
  : F extends { type: 'relationship' } ? F extends { hasMany: true }
    ? RelationResult<S, F, P>[] : RelationResult<S, F, P>
  : F extends { type: 'array' } ? RecordResult<S, Children<F>, P>[]
  : F extends { type: 'group' } ? RecordResult<S, Children<F>, P>
  : F extends { type: 'blocks' } ? BlockResult<S, Blocks<F>, P>[]
  : F extends { type: 'table' } ? TableValue<F>
  : Value<F>
) | (F extends { nullable: false } ? never : null)
type RelationResult<S extends ContentSchemaDefinition, F, P> = P extends true | undefined
  ? { id: LogicalId } : RecordResult<S, Relation<S, F>, P>
type DocumentResult<S extends ContentSchemaDefinition, Q, F extends Fields> =
  Selected<Q, 'select', true> extends infer P ? P extends true | undefined
    ? { id: LogicalId } & RecordResult<S, F, true> : RecordResult<S, F, P> : never

// Registered locales are runtime data and may change without regenerating the schema contract.
type Context<S extends ContentSchemaDefinition> = { readonly locale?: string; readonly draft?: boolean }
type Reader<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> = { readonly select?: Select<S, N> }
type Filtered<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> = {
  readonly where?: Where<S, N>
} & (Model<S, N> extends { search: true } ? { readonly search?: string } : { readonly search?: never })
type IncomingSources<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> = S['models'][number] extends infer M
  ? M extends { id: infer I extends string; fields: infer F extends Fields }
    ? Extract<F[number], { type: 'relationship'; relationTo: N }> extends infer R
      ? R extends { name: infer Name extends string } ? `${I}.${Name}` : never : never
    : never
  : never
type Ranking<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> = Model<S, N> extends { orderable: true }
  ? { readonly scope: 'global' } | { readonly scope: 'context'; readonly relationship: Extract<Model<S, N>['fields'][number], { type: 'relationship' }>['name'] | IncomingSources<S, N>; readonly contextId: string }
  : never
type SortOrRanking<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> =
  | { readonly sort: Sort<Model<S, N>['fields']>; readonly order?: never }
  | { readonly order: Ranking<S, N>; readonly sort?: never }
  | { readonly sort?: never; readonly order?: never }
type Listing<S extends ContentSchemaDefinition, N extends S['models'][number]['id']> = SortOrRanking<S, N> & { readonly pagination?: Pagination; readonly search?: string }

type ManyOperation = 'find' | 'findOne' | 'findById' | 'count'
type Method = ManyOperation | 'single'
type ManyInput<S extends ContentSchemaDefinition, N extends Models<S, false>, O extends ManyOperation> =
  { readonly model: N } & (O extends 'find' ? Reader<S, N> & Filtered<S, N> & Listing<S, N>
    : O extends 'findOne' ? Reader<S, N> & Filtered<S, N>
    : O extends 'findById' ? Reader<S, N> & { readonly id: string }
    : Filtered<S, N>)
type SingleInput<S extends ContentSchemaDefinition> = {
  [N in Models<S, true>]: { readonly model: N } & Reader<S, N>
}[Models<S, true>]
type ManyModels<S extends ContentSchemaDefinition, O extends ManyOperation> = {
  [N in Models<S, false>]: ManyInput<S, N, O>
}[Models<S, false>]
export type QueryInput<S extends ContentSchemaDefinition, O extends Method> = Context<S> &
  (O extends ManyOperation ? ManyModels<S, O> : SingleInput<S>)

type Subquery<S extends ContentSchemaDefinition> = { readonly locale?: string } & (
  | (ManyModels<S, 'find'> & { readonly operation?: 'find' })
  | (ManyModels<S, 'findOne'> & { readonly operation: 'findOne' })
  | (ManyModels<S, 'findById'> & { readonly operation: 'findById' })
  | (ManyModels<S, 'count'> & { readonly operation: 'count' })
  | (SingleInput<S> & { readonly operation: 'single' })
)
export type CompositeInput<S extends ContentSchemaDefinition> = Context<S> & { readonly queries: Readonly<Record<string, Subquery<S>>> }

type SearchInputFor<S extends ContentSchemaDefinition, N extends Models<S, false>> = { readonly select?: Select<S, N>; readonly where?: Where<S, N>; readonly sort?: Sort<Model<S, N>['fields']>; readonly pagination?: Pagination }
type SearchModels<S extends ContentSchemaDefinition> = Models<S, false>
type SearchMap<S extends ContentSchemaDefinition> = { readonly [N in SearchModels<S>]?: SearchInputFor<S, N> }
type SearchOptions<S extends ContentSchemaDefinition> = Context<S> & { readonly query: string; readonly highlight?: boolean; readonly pagination?: Pagination } & (
  | { readonly groupBy?: never; readonly model?: SearchModels<S> | readonly SearchModels<S>[] | { readonly [N in SearchModels<S>]?: Omit<SearchInputFor<S, N>, 'pagination'> } }
  | { readonly groupBy: 'model'; readonly model: SearchMap<S> })
type SearchResult<S extends ContentSchemaDefinition, M> = M extends readonly (infer N)[] ? SearchResult<S, N>
  : M extends SearchModels<S> ? { readonly model: M; readonly data: DocumentResult<S, {}, Model<S, M>['fields']> }
  : M extends object ? { [N in keyof M & SearchModels<S>]: { readonly model: N; readonly data: DocumentResult<S, M[N], Model<S, N>['fields']> } }[keyof M & SearchModels<S>] : never
export type SearchInput<S extends ContentSchemaDefinition> = SearchOptions<S>
export type SearchResultItem<S extends ContentSchemaDefinition, M = SearchModels<S>> = SearchResult<S, M>
type HighlightMeta<Q, H> = Q extends { highlight: true } ? { readonly meta: { readonly highlights: H } }
  : true extends Selected<Q, 'highlight', false> ? { readonly meta?: { readonly highlights: H } } : {}
type Highlights = import('./contracts.js').SearchHighlights
export type SearchResponse<S extends ContentSchemaDefinition, Q extends SearchOptions<S>> = Q extends { readonly groupBy: 'model'; readonly model: infer G }
  ? HighlightMeta<Q, { readonly [N in keyof G]: readonly Highlights[] }> & { readonly results: { readonly [N in keyof G & SearchModels<S>]: readonly DocumentResult<S, G[N], Model<S, N>['fields']>[] }
      readonly pagination: { readonly [N in keyof G]: PageResult<Selected<G[N], 'pagination', Selected<Q, 'pagination', undefined>>> } }
  : import('./contracts.js').Paginated<SearchResult<S, Q extends { model: infer N } ? N : SearchModels<S>> & HighlightMeta<Q, Highlights>, Selected<Q, 'pagination', undefined>>
export interface PaginationPage<T, P = undefined> { readonly results: readonly T[]; readonly pagination: PageResult<P> }
export interface PageIterator<T, P = undefined> extends AsyncIterable<PaginationPage<T, P>> { pages(): AsyncIterable<PaginationPage<T, P>> }
export interface PaginationIterator<T, P = undefined> extends AsyncIterable<T> { pages(): AsyncIterable<PaginationPage<T, P>> }
export interface PaginationIterationOptions { readonly maxItems?: number; readonly maxPages?: number; readonly signal?: AbortSignal }

export type QueryResult<S extends ContentSchemaDefinition, O extends Method, Q> =
  O extends 'count' ? number : Q extends { model: infer N }
    ? O extends 'find' ? import('./contracts.js').Paginated<DocumentResult<S, Q, Model<S, N>['fields']>, Selected<Q, 'pagination', undefined>>
      : DocumentResult<S, Q, Model<S, N>['fields']> | null
    : never
type SubqueryResult<S extends ContentSchemaDefinition, Q> = Q extends { operation: infer O extends Method }
  ? QueryResult<S, O, Q> : QueryResult<S, 'find', Q>
export type CompositeResult<S extends ContentSchemaDefinition, Q extends CompositeInput<S>> = {
  -readonly [K in keyof Q['queries']]: SubqueryResult<S, Q['queries'][K]>
}

/** Reject extra keys at the query-operation boundary while retaining the inferred selection. */
export type Exact<Input, Shape, D extends readonly unknown[] = []> = D['length'] extends 12 ? unknown
  : Exclude<keyof Input, KeysOfUnion<Shape>> extends never ? unknown : never

type KeysOfUnion<T> = T extends unknown ? keyof T : never

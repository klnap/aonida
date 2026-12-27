import type { PaginationInput, Paginated } from '@aonida/sdk/contracts'
import type { UpdateInput, SingletonUpdateInput, FindByIdInput, CreateInput, FieldCondition, FindInput, FindResult, LocalDocument } from '../../../modules/content/types.js'
import type { JsonValue } from '../models/types.js'
import type { CompiledModel } from '../models/schema.js'
import { OperationError } from '../errors.js'

type Models<T> = T extends { readonly enabled: false } ? never : T extends { readonly models: readonly (infer M)[] } ? M : never
type Registered<C> = Models<C> | (C extends { readonly modules: readonly (infer M)[] } ? Models<M> : never)
type Names<C> = Registered<C> extends { readonly id: infer N extends string } ? N : never
type Fields<M> = M extends { readonly fields: readonly (infer F)[] } ? F : never
// Materialize interface-based Media values as JSON records, including framing and poster metadata.
type JsonShape<T> = T extends object ? { [K in keyof T]: JsonShape<T[K]> } : T
type Entries<M, K extends string> = M extends { readonly [P in K]: readonly (infer E)[] } ? E : never
type Contributions<C, K extends string> = Entries<Exclude<Entries<C, 'modules'>, { enabled: false }>, K>
  | (K extends 'extensions' ? Entries<C, K> : never)
type CustomValue<D> = [D] extends [never] ? JsonValue :
  D extends { dataType: 'number' } ? number :
  D extends { dataType: 'boolean' } ? boolean :
  D extends { dataType: 'string' | 'bigInteger' | 'decimal' | 'date' | 'datetime' } ? string : JsonValue
type BlockValue<C, B> = B extends { id: infer Id extends string } ? { readonly type: Id; readonly id?: string } & Data<C, B> :
  B extends string ? Extract<Contributions<C, 'blocks'>, { id: B }> extends infer Definition
    ? [Definition] extends [never] ? { readonly type: B; readonly [key: string]: JsonValue } : BlockValue<C, Definition>
    : never : never
type Value<C, F> =
  F extends { type: 'blocks'; blocks: readonly (infer B)[] } ? readonly BlockValue<C, B>[] :
  F extends { type: 'assetUsage' } ? JsonShape<import('../../../modules/media/usage.js').AssetUsage> :
  F extends { type: 'polymorphicRelationship'; targets: readonly (infer Target extends string)[] }
    ? F extends { hasMany: true } ? readonly { readonly model: Target; readonly id: string }[] : { readonly model: Target; readonly id: string } :
  F extends { type: 'integer' | 'number' | 'percentage' | 'rating' | 'slider' | 'duration' } ? number :
  F extends { type: 'checkbox' } ? boolean :
  F extends { type: 'relationship'; hasMany: true } ? readonly string[] :
  F extends { type: 'multiSelect' | 'checkboxGroup' | 'tags' } ? readonly string[] :
  F extends { type: 'select' | 'radioGroup' | 'segmentedControl' | 'buttonGroup' | 'cardSelect'; options: readonly { value: infer V extends string }[] } ? V :
  F extends { type: 'telephone' | 'color' | 'icon' | 'code' | 'markdown' | 'link' | 'externalReference' | 'userReference' |
    'select' | 'radioGroup' | 'segmentedControl' | 'buttonGroup' | 'cardSelect' | 'alignment' | 'country' | 'language' | 'locale' | 'currency' | 'timezone' | 'time' |
    'text' | 'textarea' | 'email' | 'slug' | 'identifier' | 'url' | 'decimal' | 'bigInteger' | 'relationship' | 'date' | 'datetime' } ? string :
  F extends { type: 'group' } ? Data<C, F> :
  F extends { type: 'array' } ? readonly (Data<C, F> & { readonly id?: string })[] :
  F extends { type: infer T } ? CustomValue<Extract<Contributions<C, 'fields'>, { type: T }>> : JsonValue
type Data<C, M> = { readonly [F in Fields<M> as F extends { name: infer K extends string } ? K : never]?: Value<C, F> | null }
type ModelOf<C, N> = Extract<Registered<C>, { id: N }> | Extract<Contributions<C, 'extensions'>, { model: N }>
type Metadata = Pick<LocalDocument, 'id' | 'createdAt' | 'updatedAt' | 'locale' | 'localeId' | 'status' | 'version' | 'publishedAt' | 'hasLocalizedChanges' | 'hasSharedChanges'>
type DocumentOf<C, N> = Metadata & Data<C, ModelOf<C, N>>
type ExpandedField<C, F, D extends number> =
  F extends { type: 'relationship'; relationTo: infer N extends string }
    ? F extends { hasMany: true } ? readonly (ExpandedDocument<C, N, D> | null)[] : ExpandedDocument<C, N, D>
    : F extends { type: 'group' } ? ExpandedData<C, F, D>
    : F extends { type: 'array' } ? readonly (ExpandedData<C, F, D> & { readonly id?: string })[]
    : Value<C, F>
type ExpandedData<C, M, D extends number> = {
  readonly [F in Fields<M> as F extends { name: infer K extends string } ? K : never]?: ExpandedField<C, F, D> | null
}
type ExpandedDocument<C, N, D extends number> = D extends 0 ? DocumentOf<C, N>
  : Metadata & ExpandedData<C, ModelOf<C, N>, D extends 3 ? 2 : D extends 2 ? 1 : 0>
type QueryDocument<C, N, D extends number> = number extends D ? LocalDocument : ExpandedDocument<C, N, D>
type Selection<T> = { readonly [K in keyof T]?: true }
type Selected<T, S> = keyof S extends never ? T : Pick<T, keyof S & keyof T>
type Condition<T> = Pick<FieldCondition, 'isNull'> & {
  readonly eq?: T
  readonly ne?: T
  readonly in?: readonly T[]
  readonly notIn?: readonly T[]
} & ([T] extends [boolean] ? {} : { readonly [K in 'gt' | 'gte' | 'lt' | 'lte']?: T }) &
  ([T] extends [string] ? Pick<FieldCondition, 'contains' | 'notContains' | 'startsWith' | 'endsWith' | 'containsInsensitive'> : {})
type Filter<T> = { readonly [K in keyof T]?: Condition<T[K]> } & {
  readonly and?: readonly Filter<T>[]
  readonly or?: readonly Filter<T>[]
}
// Bound recursive expansion when a caller passes a non-literal, recursive Field union.
type QueryPath<C, F, Prefix extends string = '', Depth extends 0[] = []> = Depth['length'] extends 8 ? never : F extends { name: infer K extends string }
  ? F extends { type: 'group' } ? QueryPath<C, Fields<F>, `${Prefix}${K}.`, [...Depth, 0]>
    : Value<C, F> extends string | number | boolean ? { path: `${Prefix}${K}`; value: Value<C, F> } : never
  : never
type PathMap<Paths extends { path: string; value: unknown }> = { [P in Paths as P['path']]: P['value'] }
type Queryable<C, M> = Pick<Metadata, 'id' | 'createdAt' | 'updatedAt'> & PathMap<QueryPath<C, Fields<M>>>
type SortKey<C, M> = keyof Queryable<C, M> & string
type Ordering<C, M> = `${'' | '-'}${SortKey<C, M>}${'' | ':nulls-first' | ':nulls-last'}`
type SingletonNames<C> = Extract<Registered<C>, { singleton: true }> extends infer M
  ? M extends { id: infer Id extends string } ? Id : never : never
type CollectionNames<C> = Exclude<Names<C>, SingletonNames<C>>
type UpdateOptions<C, N> = N extends SingletonNames<C>
  ? Omit<SingletonUpdateInput, 'context' | 'model' | 'data'>
  : Omit<UpdateInput, 'context' | 'model' | 'data' | 'editor'>
type Options = { readonly actor?: unknown }

/** Narrow the instance API only when the configuration retains literal model names. */
type GroupOptions = import('../../../modules/content/search.js').GroupOptions
type GroupPage<Q, P> = Q extends { pagination: infer Override } ? Override : P
type GroupFields<Q> = Q extends { select: infer Selection } ? Selection : {}
export type ConfiguredDocuments<C> = {
  search<const Groups extends Partial<Record<Names<C>, GroupOptions>>, const P extends PaginationInput | undefined = undefined>(
    input: Omit<import('../../../modules/content/search.js').GroupSearchInput, 'model' | 'pagination'> & {
      readonly model: Groups & Record<Exclude<keyof Groups, Names<C>>, never>
      readonly pagination?: P
    }, options?: Options): Promise<{
      readonly meta?: { readonly highlights: { readonly [K in keyof Groups]?: readonly import('@aonida/sdk/contracts').SearchHighlights[] } }
      readonly results: { readonly [K in keyof Groups & Names<C>]: readonly Selected<DocumentOf<C, K>, GroupFields<Groups[K]>>[] }
      readonly pagination: { readonly [K in keyof Groups]: import('@aonida/sdk/contracts').PaginationResult<GroupPage<Groups[K], P>> }
    }>
  search<const N extends Names<C> = Names<C>, const P extends PaginationInput | undefined = undefined>(
    input: Omit<import('../../../modules/content/search.js').ApplicationSearchInput<N>, 'pagination'> & { readonly pagination?: P },
    options?: Options): Promise<import('../../../modules/content/search.js').ApplicationSearchResult<N, P>>
  find<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined, const D extends number = 0>(
    input: Omit<FindInput, 'context' | 'model' | 'where' | 'sort' | 'pagination' | 'perspective'> & {
      readonly perspective: FindInput['perspective'] & { readonly depth: D }
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<Queryable<C, ModelOf<C, NoInfer<N>>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options,
  ): Promise<Paginated<Selected<QueryDocument<C, N, D>, S>, P>>
  find<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined>(
    input: Omit<FindInput, 'context' | 'model' | 'where' | 'sort' | 'pagination'> & {
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<Queryable<C, ModelOf<C, NoInfer<N>>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options,
  ): Promise<Paginated<Selected<DocumentOf<C, N>, S>, P>>
  paginate<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined, const D extends number = 0>(
    input: Omit<FindInput, 'context' | 'model' | 'where' | 'sort' | 'pagination' | 'perspective'> & {
      readonly perspective: FindInput['perspective'] & { readonly depth: D }
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<Queryable<C, ModelOf<C, NoInfer<N>>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options & import('@aonida/sdk').PaginationIterationOptions,
  ): import('@aonida/sdk').PaginationIterator<Selected<QueryDocument<C, N, D>, S>, import('@aonida/sdk').IterationMode<P>>
  paginate<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined>(
    input: Omit<FindInput, 'context' | 'model' | 'where' | 'sort' | 'pagination'> & {
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<Queryable<C, ModelOf<C, NoInfer<N>>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options & import('@aonida/sdk').PaginationIterationOptions,
  ): import('@aonida/sdk').PaginationIterator<Selected<DocumentOf<C, N>, S>, import('@aonida/sdk').IterationMode<P>>
  update<const N extends Names<C>>(input: UpdateOptions<C, NoInfer<N>> & {
    readonly model: N
    readonly data: Partial<Data<C, ModelOf<C, NoInfer<N>>>>
  }, options?: Options): Promise<DocumentOf<C, N>>
  delete<const N extends CollectionNames<C>>(input: Omit<FindByIdInput, 'context' | 'model'> & { readonly model: N }, options?: Options): Promise<boolean>
  create<const N extends CollectionNames<C>>(input: Omit<CreateInput, 'context' | 'model' | 'data' | 'id'> & {
    readonly model: N
    readonly data: Data<C, ModelOf<C, NoInfer<N>>>
  }, options?: Options): Promise<DocumentOf<C, N>>
}

export type DocumentMethods<C, Base> = [Registered<C>] extends [never] ? Base :
  string extends Names<C> ? Base : ConfiguredDocuments<C>

const metadata = new Set(['id', 'createdAt', 'updatedAt', 'locale', 'localeId', 'status', 'version', 'publishedAt', 'hasLocalizedChanges', 'hasSharedChanges'])

/** Projection runs after the authoritative document and field authorization checks. */
export function selectDocuments(result: FindResult, select: Readonly<Record<string, true>> | undefined, model?: CompiledModel): FindResult {
  if (select === undefined) return result
  if (!select || typeof select !== 'object' || Array.isArray(select) ||
      Object.entries(select).some(([key, value]) => value !== true || (!metadata.has(key) && !model?.fields.some(field => field.name === key))))
    throw new OperationError('INVALID_OPERATION', 'Select declared document fields with true.')
  const keys = Object.keys(select)
  if (!keys.length) return result
  return { ...result, results: result.results.map(doc => Object.fromEntries(keys.filter(key => Object.hasOwn(doc, key)).map(key => [key, doc[key]])) as LocalDocument) }
}

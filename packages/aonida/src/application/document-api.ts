import type { CreateInput, FieldCondition, FindInput, FindResult, LocalDocument } from '../../../modules/content/types.js'
import type { JsonValue } from '../models/types.js'
import type { CompiledModel } from '../models/schema.js'
import { OperationError } from '../errors.js'

type Models<T> = T extends { readonly models: readonly (infer M)[] } ? M : never
type Registered<C> = Models<C> | (C extends { readonly modules: readonly (infer M)[] } ? Models<M> : never)
type Names<C> = Registered<C> extends { readonly id: infer N extends string } ? N : never
type Fields<M> = M extends { readonly fields: readonly (infer F)[] } ? F : never
// Materialize interface-based Media values as JSON records, including framing and poster metadata.
type JsonShape<T> = T extends object ? { [K in keyof T]: JsonShape<T[K]> } : T
type Entries<M, K extends string> = M extends { readonly [P in K]: readonly (infer E)[] } ? E : never
type Contributions<C, K extends string> = Entries<Entries<C, 'modules'>, K>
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
type Options = { readonly actor?: unknown }

/** Narrow the instance API only when the configuration retains literal model names. */
export type ConfiguredDocuments<C> = {
  search<const N extends Names<C> = Names<C>>(input: import('../../../modules/content/search.js').ApplicationSearchInput<N>,
    options?: Options): Promise<import('../../../modules/content/search.js').ApplicationSearchResult<N>>
  find<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}>(
    input: Omit<FindInput, 'context' | 'model' | 'where' | 'sort'> & {
      readonly model: N
      readonly where?: Filter<Queryable<C, ModelOf<C, NoInfer<N>>>>
      readonly sort?: readonly (SortKey<C, ModelOf<C, NoInfer<N>>> | `-${SortKey<C, ModelOf<C, NoInfer<N>>>}`)[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options,
  ): Promise<Omit<FindResult, 'docs'> & { readonly docs: readonly Selected<DocumentOf<C, N>, S>[] }>
  create<const N extends Names<C>>(input: Omit<CreateInput, 'context' | 'model' | 'data' | 'id'> & {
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
  return { ...result, docs: result.docs.map(doc => Object.fromEntries(keys.filter(key => Object.hasOwn(doc, key)).map(key => [key, doc[key]])) as LocalDocument) }
}

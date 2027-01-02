import type { PresentationInput, PublicRead } from './presentation-query.js'
import type { PaginationInput, Paginated } from '@aonida/sdk/contracts'
import type { UpdateInput, SingletonUpdateInput, FindByIdInput, CreateInput, FieldCondition, FindInput, FindResult, LocalDocument, AggregateInput, AggregateResult } from '../../../modules/content/types.js'
import type { JsonValue } from '../models/types.js'
import type { CompiledModel } from '../models/schema.js'
import { OperationError } from '../errors.js'

type Models<T> = T extends { readonly enabled: false } ? never : T extends { readonly models: readonly (infer M)[] } ? M :
  T extends { readonly descriptor: infer D } ? Models<D> : T extends (...args: any[]) => infer R ? Models<R> : never
type Registered<C> = Models<C> | (C extends { readonly modules: readonly (infer M)[] } ? Models<M> : never)
type ModelIndex<C> = { [M in Registered<C> as M extends { id: infer N extends string } ? N : never]: M }
type Names<C> = keyof ModelIndex<C> & string
type BaseModel<C, N> = ModelIndex<C>[N & keyof ModelIndex<C>]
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
type WriteMode = 'create' | 'patch' | 'draft'
type BlockValue<C, B, Mode extends WriteMode | 'read' = 'read'> =
  B extends { id: infer Id extends string } ? { readonly type: Id; readonly id?: string } &
    (Mode extends WriteMode ? WriteData<C, B, Mode> : Data<C, B>) :
  B extends string ? Extract<Contributions<C, 'blocks'>, { id: B }> extends infer Definition
    ? [Definition] extends [never] ? { readonly type: B; readonly [key: string]: JsonValue } : BlockValue<C, Definition, Mode>
    : never : never
type Value<C, F> =
  F extends { type: 'blocks'; blocks: readonly (infer B)[] } ? readonly BlockValue<C, B>[] :
  F extends { type: 'computed' | 'generated'; resultType: infer T } ? CustomValue<{ dataType: T }> :
  F extends { type: 'assetUsage' } ? JsonShape<import('../../../modules/media/usage.js').AssetUsage> :
  F extends { type: 'polymorphicRelationship'; targets: readonly (infer Target extends string)[] }
    ? F extends { hasMany: true } ? readonly { readonly model: Target; readonly id: string }[] : { readonly model: Target; readonly id: string } :
  F extends { type: 'integer' | 'number' | 'percentage' | 'rating' | 'slider' | 'duration' } ? number :
  F extends { type: 'checkbox' } ? boolean :
  F extends { type: 'relationship'; hasMany: true } ? readonly string[] :
  F extends { type: 'multiSelect' | 'checkboxGroup'; options: readonly { value: infer V extends string }[] } ? readonly V[] :
  F extends { type: 'multiSelect' | 'checkboxGroup' | 'tags' } ? readonly string[] :
  F extends { type: 'select' | 'radioGroup' | 'segmentedControl' | 'buttonGroup' | 'cardSelect'; options: readonly { value: infer V extends string }[] } ? V :
  F extends { type: 'telephone' | 'color' | 'icon' | 'code' | 'markdown' | 'link' | 'externalReference' | 'userReference' |
    'select' | 'radioGroup' | 'segmentedControl' | 'buttonGroup' | 'cardSelect' | 'alignment' | 'country' | 'language' | 'locale' | 'currency' | 'timezone' | 'time' |
    'text' | 'textarea' | 'email' | 'slug' | 'identifier' | 'url' | 'decimal' | 'bigInteger' | 'relationship' | 'date' | 'datetime' } ? string :
  F extends { type: 'group' } ? Data<C, F> :
  F extends { type: 'array' } ? readonly (Data<C, F> & { readonly id?: string })[] :
  F extends { type: infer T } ? CustomValue<Extract<Contributions<C, 'fields'>, { type: T }>> : JsonValue
type Data<C, M> = { readonly [F in Fields<M> as F extends { name: infer K extends string } ? K : never]?: Value<C, F> | null }
type ModelOf<C, N> = BaseModel<C, N> | Extract<Contributions<C, 'extensions'>, { model: N }>
type Writable<F> = Exclude<F, { type: 'computed' | 'generated' }>
// A group's required children are checked even when its own required flag is false.
type RequiredKey<F> = F extends { name: infer K extends string }
  ? F extends { defaultValue: unknown } | { defaultFrom: string } | { type: 'identifier' } ? never
    : F extends { required: true } ? K : 'required' extends keyof F
      ? F extends { type: 'group'; required: false }
        ? string extends K ? never : [RequiredKey<Writable<Fields<F>>>] extends [never] ? never : K
        : never
      : K
  : never
// A group patch merges by key. Each supplied list or block replaces its rows.
type RowMode<Mode> = Mode extends 'draft' ? 'draft' : 'create'
type WriteValue<C, F, Mode extends WriteMode> =
  F extends { type: 'group' } ? WriteData<C, F, Mode> :
  F extends { type: 'array' } ? readonly (WriteData<C, F, RowMode<Mode>> & { readonly id?: string })[] :
  F extends { type: 'blocks'; blocks: readonly (infer B)[] } ? readonly BlockValue<C, B, RowMode<Mode>>[] :
  Value<C, F> | (F extends { nullable: true } ? null : F extends { nullable: false } ? never :
    F extends { required: false } ? null : never)
type WriteData<C, M, Mode extends WriteMode, F = Writable<Fields<M>>> = {
  readonly [P in F as Mode extends 'create' ? RequiredKey<P> : never]: WriteValue<C, P, Mode>
} & {
  readonly [P in F as P extends { name: infer K extends string }
    ? Mode extends 'create' ? Exclude<K, RequiredKey<P>> : K : never]?: WriteValue<C, P, Mode>
}
type Enabled<T, K extends PropertyKey, Fallback> = T extends { lifecycle: infer L } ? K extends keyof L ? L[K] : Fallback : Fallback
type DefaultSettings<C> = C extends { defaults: { models: infer D } } ? D : C extends { defaults: { model: infer D } } ? D : {}
type InheritingModels<Owner> = Owner extends { inheritDefaults: true } ? Models<Owner> : never
type DefaultsFor<C, M> =
  M extends { technical: true } | { upload: true | object } | { inheritDefaults: false } ? {} :
  M extends { inheritDefaults: true } | Models<C> | InheritingModels<Entries<C, 'modules'>> ? DefaultSettings<C> : {}
type IsSingleton<C, M> = M extends { singleton: infer S extends boolean } ? S :
  DefaultsFor<C, M> extends { singleton: true } ? true : false
type Capability<C, M, K extends PropertyKey> = M extends { technical: true } | { upload: true | object } ? false :
  Enabled<M, K, Enabled<DefaultsFor<C, M>, K, false>>
export type WriteInput<C, N, Mode extends 'create' | 'patch'> =
  WriteData<C, ModelOf<C, N>, Capability<C, BaseModel<C, N>, 'drafts'> extends false ? Mode : 'draft'>
type Duplicate<C, M> = IsSingleton<C, M> extends true ? never : M extends { upload: true | object } ? never :
  Allowed<C, M, 'duplicate'> extends false ? never : Capability<C, M, 'drafts'> extends false ? never : true
type ActionSetting<T, K extends string, Fallback> =
  T extends { lifecycle: { actions: infer A } } ? K extends keyof A ? A[K] : Fallback : Fallback
type Allowed<C, M, K extends string> = ActionSetting<M, K,
  M extends { technical: true } | { upload: true | object } ? true :
    ActionSetting<DefaultsFor<C, M>, K, true>>
type Localized<C, M> = M extends { technical: true } | { upload: true | object } ? false :
  M extends { localization: infer L } ? L extends 'none' ? false : true :
  DefaultsFor<C, M> extends { localized: false } | { localization: false | 'none' } ? false : true
type LocaleOperation = 'createLocale' | 'deleteLocale' | 'getTranslationCounts' | 'getLocalization' | 'getTranslations' | 'publishAll'
type OperationAllowed<C, M, K extends string> =
  K extends 'publishAll' ? Allowed<C, M, 'publish'> :
  K extends 'restoreRevision' | 'previewRevisionRestore' | 'restoreTrash' ? Allowed<C, M, 'update'> extends false ? false : Allowed<C, M, 'restore'> :
  K extends 'createLocale' ? Allowed<C, M, 'update'> :
  K extends 'deleteLocale' ? Allowed<C, M, 'update'> extends false ? false : Allowed<C, M, 'delete'> :
  // One singleton method initializes a missing record or patches an existing one.
  K extends 'update' ? IsSingleton<C, M> extends true ? Allowed<C, M, 'create'> | Allowed<C, M, 'update'> : Allowed<C, M, K> :
  Allowed<C, M, K>
type Eligible<C, M, K extends string> = M extends { id: infer N extends string }
  ? OperationAllowed<C, M, K> extends false ? never
    : K extends (Localized<C, M> extends false ? LocaleOperation : never) ? never
    : K extends 'publish' | 'publishAll' | 'unpublish' | 'discardDraft' | 'getLifecycleMetadata'
      ? Capability<C, M, 'drafts'> extends false ? never : N
    : K extends 'findRevision' | 'findRevisions' | 'restoreRevision' | 'previewRevisionRestore'
      ? Capability<C, M, 'revisions'> extends false ? never : N
    : K extends 'get' | 'getSingletonIdentity' ? IsSingleton<C, M> extends true ? N : never
    : K extends 'restoreTrash' ? IsSingleton<C, M> extends true ? never : M extends { upload: true | object } ? never : N
    : K extends 'create' | 'delete' ? IsSingleton<C, M> extends true ? never : N
    : N
  : never
type OperationModels<C, K extends string> = Eligible<C, Registered<C>, K>
export type ConfiguredActions<C, A> = [Registered<C>] extends [never] ? A : string extends Names<C> ? A : {
  [K in keyof A]: A[K] extends (input: infer I, ...args: infer P) => infer R
    ? (input: I & { readonly model: OperationModels<C, K & string> }, ...args: P) => R
    : A[K]
}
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
type Quantified<T> = { readonly [K in 'some' | 'none' | 'every']:
  { readonly [P in K]: T } & { readonly [P in Exclude<'some' | 'none' | 'every', K>]?: never }
}['some' | 'none' | 'every']
type Related<C, F, D extends number> = F extends { type: 'relationship'; relationTo: infer N extends string }
  ? Filter<C, ModelOf<C, N>, D extends 3 ? 2 : D extends 2 ? 1 : 0> : never
type Filter<C, M, D extends number = 3, T = Queryable<C, M>> = {
  readonly [K in keyof T]?: Condition<T[K]> | (D extends 0 ? never : Related<C, Extract<Fields<M>, { name: K }>, D>)
} & { readonly [F in Fields<M> as F extends { name: infer K extends string; type: 'relationship'; hasMany: true } ? K : never]?:
  D extends 0 ? never : Quantified<Related<C, F, D>>
} & {
  readonly and?: readonly Filter<C, M, D>[]
  readonly or?: readonly Filter<C, M, D>[]
} & ('not' extends keyof T ? {} : { readonly not?: Filter<C, M, D> })
// Bound recursive expansion when a caller passes a non-literal, recursive Field union.
type QueryPath<C, F, Prefix extends string = '', Depth extends 0[] = []> = Depth['length'] extends 8 ? never : F extends { name: infer K extends string }
  ? F extends { type: 'group' } ? QueryPath<C, Fields<F>, `${Prefix}${K}.`, [...Depth, 0]>
    : Value<C, F> extends string | number | boolean ? { path: `${Prefix}${K}`; value: Value<C, F> } : never
  : never
type PathMap<Paths extends { path: string; value: unknown }> = { [P in Paths as P['path']]: P['value'] }
type Queryable<C, M> = Pick<Metadata, 'id' | 'createdAt' | 'updatedAt'> & PathMap<QueryPath<C, Fields<M>>>
type NumericAggregateType = 'number' | 'integer' | 'percentage' | 'rating' | 'slider' | 'duration' | 'decimal' | 'bigInteger'
type NumericAggregateField<C, F> = F extends { readonly name: infer K extends string; readonly type: infer T extends string }
  ? T extends NumericAggregateType ? K
    : [Extract<Contributions<C, 'fields'>, { readonly type: T }>] extends [never] ? never
      : Extract<Contributions<C, 'fields'>, { readonly type: T }> extends { readonly dataType: NumericAggregateType } ? K : never
  : never
type NumericAggregatePath<C, M> = NumericAggregateField<C, Fields<M>>
type AggregateDimension<C, M> = ScalarAggregatePath<C, M> | (Fields<M> extends infer F
  ? F extends { readonly type: 'relationship'; readonly relationTo: string; readonly name: infer K extends string } ? K : never
  : never)
type ScalarAggregatePath<C, M> = Fields<M> extends infer F
  ? F extends { readonly name: infer K extends string }
    ? [Value<C, F>] extends [string | number | boolean] ? K : never
    : never
  : never
type SortKey<C, M> = keyof Queryable<C, M> & string
type Ordering<C, M> = `${'' | '-'}${SortKey<C, M>}${'' | ':nulls-first' | ':nulls-last'}`
type SingletonNames<C> = Registered<C> extends infer M
  ? M extends { id: infer Id extends string } ? IsSingleton<C, M> extends true ? Id : never : never : never
type UpdateOptions<C, N> = N extends SingletonNames<C>
  ? Omit<SingletonUpdateInput, 'context' | 'model' | 'data'>
  : Omit<UpdateInput, 'context' | 'model' | 'data' | 'editor'>
type Options = { readonly actor?: unknown }

/** Narrow the instance API only when the configuration retains literal model names. */
type GroupOptions = import('../../../modules/content/search.js').GroupOptions
type GroupPage<Q, P> = Q extends { pagination: infer Override } ? Override : P
type GroupFields<Q> = Q extends { select: infer Selection } ? Selection : {}
type ReadFilter<C, N> = Omit<FindInput, 'context' | 'model' | 'pagination' | 'sort' | 'where' | 'perspective'> & {
  readonly model: N
  readonly where?: Filter<C, ModelOf<C, NoInfer<N>>>
}
type AggregateScope<C, N> = Omit<PublicRead<AggregateInput>, 'context' | 'model' | 'where' | 'field' | 'dimension'> & {
  readonly context?: never
  readonly model: N
  readonly where?: Filter<C, ModelOf<C, NoInfer<N>>>
}
type ConfiguredAggregateInput<C, N> =
  | (AggregateScope<C, N> & { readonly aggregate: 'count'; readonly field?: never; readonly dimension?: AggregateDimension<C, ModelOf<C, NoInfer<N>>> })
  | (AggregateScope<C, N> & { readonly aggregate: 'countDistinct'; readonly field: ScalarAggregatePath<C, ModelOf<C, NoInfer<N>>>; readonly dimension?: AggregateDimension<C, ModelOf<C, NoInfer<N>>> })
  | (AggregateScope<C, N> & { readonly aggregate: 'sum' | 'avg' | 'min' | 'max'; readonly field: NumericAggregatePath<C, ModelOf<C, NoInfer<N>>>; readonly dimension?: AggregateDimension<C, ModelOf<C, NoInfer<N>>> })
type AggregateOutput<I> = I extends { readonly dimension: string }
  ? Extract<AggregateResult, readonly unknown[]>
  : 'dimension' extends keyof I ? AggregateResult : Exclude<AggregateResult, readonly unknown[]>
type Presentation<D extends number> = { readonly presentation?: PresentationInput | (FindInput['perspective'] & { readonly depth?: D }) }
type UniqueRead<N, D extends number> = { readonly model: N } & Pick<FindInput, 'locale' | 'stage'> & Presentation<D>
export type ConfiguredDocuments<C> = {
  count<const N extends Names<C>>(input: ReadFilter<C, N> & Presentation<number>, options?: Options): Promise<number>
  aggregate<const N extends Names<C>, const I extends ConfiguredAggregateInput<C, N>>(input: I, options?: Options): Promise<AggregateOutput<I>>
  findOne<const N extends Names<C>, const D extends number = 0>(
    input: ReadFilter<C, N> & Presentation<D> & {
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
    }, options?: Options,
  ): Promise<QueryDocument<C, N, D> | null>
  findById<const N extends Names<C>, const D extends number = 0>(
    input: Omit<FindByIdInput, 'context' | 'model'> & UniqueRead<N, D>, options?: Options,
  ): Promise<QueryDocument<C, N, D> | null>
  get<const N extends SingletonNames<C>, const D extends number = 0>(
    input: UniqueRead<N, D>, options?: Options,
  ): Promise<QueryDocument<C, N, D> | null>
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
      readonly presentation: FindInput['perspective'] & { readonly depth: D }
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<C, ModelOf<C, NoInfer<N>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options,
  ): Promise<Paginated<Selected<QueryDocument<C, N, D>, S>, P>>
  find<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined>(
    input: Omit<PublicRead<FindInput>, 'context' | 'model' | 'where' | 'sort' | 'pagination'> & {
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<C, ModelOf<C, NoInfer<N>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options,
  ): Promise<Paginated<Selected<DocumentOf<C, N>, S>, P>>
  paginate<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined, const D extends number = 0>(
    input: Omit<FindInput, 'context' | 'model' | 'where' | 'sort' | 'pagination' | 'perspective'> & {
      readonly presentation: FindInput['perspective'] & { readonly depth: D }
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<C, ModelOf<C, NoInfer<N>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options & import('@aonida/sdk').PaginationIterationOptions,
  ): import('@aonida/sdk').PaginationIterator<Selected<QueryDocument<C, N, D>, S>, import('@aonida/sdk').IterationMode<P>>
  paginate<const N extends Names<C>, const S extends Selection<DocumentOf<C, N>> = {}, const P extends PaginationInput | undefined = undefined>(
    input: Omit<PublicRead<FindInput>, 'context' | 'model' | 'where' | 'sort' | 'pagination'> & {
      readonly pagination?: P
      readonly model: N
      readonly where?: Filter<C, ModelOf<C, NoInfer<N>>>
      readonly sort?: Ordering<C, ModelOf<C, NoInfer<N>>> | readonly Ordering<C, ModelOf<C, NoInfer<N>>>[]
      readonly select?: S & Record<Exclude<keyof S, keyof DocumentOf<C, N>>, never>
    }, options?: Options & import('@aonida/sdk').PaginationIterationOptions,
  ): import('@aonida/sdk').PaginationIterator<Selected<DocumentOf<C, N>, S>, import('@aonida/sdk').IterationMode<P>>
  update<const N extends OperationModels<C, 'update'>>(input: UpdateOptions<C, NoInfer<N>> & {
    readonly model: N
    readonly data: WriteInput<C, NoInfer<N>, 'patch'>
  }, options?: Options): Promise<DocumentOf<C, N>>
  delete<const N extends OperationModels<C, 'delete'>>(input: Omit<FindByIdInput, 'context' | 'model'> & { readonly model: N }, options?: Options): Promise<boolean>
  create<const N extends OperationModels<C, 'create'>>(input: Omit<CreateInput, 'context' | 'model' | 'data' | 'id' | 'duplicate'> & {
    readonly duplicate?: Duplicate<C, BaseModel<C, NoInfer<N>>>
    readonly model: N
    readonly data: WriteInput<C, NoInfer<N>, 'create'>
  }, options?: Options): Promise<DocumentOf<C, N>>
}

export type DocumentMethods<C, Base> = [Registered<C>] extends [never] ? Base :
  string extends Names<C> ? Base : ConfiguredDocuments<C>

type RegisteredConfig = import('./facades.js').RegisteredApplication extends { readonly config: infer C } ? C : never

/** A model-specific local predicate accepted by the configured Local API. */
export type ModelPredicate<C, N extends Names<C>> = Filter<C, ModelOf<C, N>>

/** Pure composition helpers for predicates on one registered model. */
export type ModelPredicateBuilder<C, N extends Names<C>> = {
  and(...predicates: readonly [ModelPredicate<C, N>, ...ModelPredicate<C, N>[]]): ModelPredicate<C, N>
  or(...predicates: readonly [ModelPredicate<C, N>, ...ModelPredicate<C, N>[]]): ModelPredicate<C, N>
} & ('not' extends keyof Queryable<C, ModelOf<C, N>> ? {
  readonly not: never
} : {
  not(predicate: ModelPredicate<C, N>): ModelPredicate<C, N>
})

// Composition does not read a live App. The model argument narrows the public
// signature while validation remains at the authorized document boundary.
const predicates = Object.freeze({
  and: (...and: readonly unknown[]) => ({ and }),
  or: (...or: readonly unknown[]) => ({ or }),
  not: (not: unknown) => ({ not }),
})

/** Build a predicate helper for an explicitly supplied application config. */
export function whereFor<C>() {
  return <const N extends Names<C>>(_model: N): ModelPredicateBuilder<C, N> =>
    predicates as unknown as ModelPredicateBuilder<C, N>
}

/** Build typed predicates using the registered application config. */
export const where: <const N extends Names<RegisteredConfig>>(model: N) => ModelPredicateBuilder<RegisteredConfig, N> = whereFor<RegisteredConfig>()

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

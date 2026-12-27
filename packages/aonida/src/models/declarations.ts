import { fluent, bounds, type Fluent } from './fluent.js'
import { checkFeatures, type ModelDefaults } from './defaults.js'
import type { z } from 'zod'
import type { Validation, NativeSchema } from './field-schema.js'
import { checkKeys } from '../declaration-checks.js'
import type * as Fields from './types.js'
import { OperationError } from '../errors.js'
import type { BaseModel, Field, FieldTypeDefinition, IntegerField, ModelAdminConfig, RelationshipField, RichTextField, TextField } from './types.js'

type Exact<T, Shape> = T & Record<Exclude<keyof T, keyof Shape>, never>
type Options<F extends Field> = Omit<F, 'name' | 'type' | 'admin' | 'inverse' | 'assignment' | 'filter' | 'required' | 'allowsNull' | 'defaultValue' | 'compute' | 'validate' |
  'minLength' | 'maxLength' | (F extends Fields.NumberField | Fields.IntegerField ? 'min' | 'max' : never)> & {
  readonly default?: F['defaultValue']
  readonly validate?: Validation<NativeSchema<F['type']>>
  readonly computed?: import('./field-dependencies.js').Compute
  readonly dashboard?: F['admin']
  readonly hidden?: boolean | ((context: import('./field-schema.js').RuleContext) => boolean)
  readonly readOnly?: boolean | ((context: import('./field-schema.js').RuleContext) => boolean)
}

function scalar<F extends Field>() {
  return <const K extends F['type']>(type: K) => {
    function build(): Fluent<{ readonly type: K }>
    function build<const T extends Partial<Options<F>>>(options: Exact<T, Options<F>> & Options<F>): Fluent<T & { readonly type: K }>
    function build(options?: Options<F>) {
      return fluent({ ...options, type })
    }
    return build
  }
}

export const text = scalar<TextField>()('text')
export const textarea = scalar<TextField>()('textarea')
export const integer = scalar<IntegerField>()('integer')
export const richText = scalar<RichTextField>()('richText')

export const email = scalar<Fields.EmailField>()('email')
export const telephone = scalar<Fields.TelephoneField>()('telephone')
export const url = scalar<Fields.URLField>()('url')
export const color = scalar<Fields.ColorField>()('color')
export const icon = scalar<Fields.IconField>()('icon')
export const code = scalar<Fields.CodeField>()('code')
export const markdown = scalar<Fields.MarkdownField>()('markdown')
export const number = scalar<Fields.NumberField>()('number')
export const percentage = scalar<Fields.PercentageField>()('percentage')
function configured<F extends Field>() {
  return <const K extends F['type']>(type: K) =>
    <const T extends Options<F>>(options: Exact<T, Options<F>>) => fluent({ ...options, type })
}

export const measurement = configured<Fields.MeasurementField>()('measurement')
export const identifier = configured<Fields.IdentifierField>()('identifier')
export const slider = configured<Fields.SliderField>()('slider')
export const primitiveList = configured<Fields.PrimitiveListField>()('primitiveList')
export const dictionary = configured<Fields.DictionaryField>()('dictionary')
type SlugOptions = Omit<Options<Fields.SlugField>, 'source' | 'computed'> & {
  readonly computed: import('./field-dependencies.js').Compute | { readonly resolve: import('./field-dependencies.js').Compute; readonly override: true }
}
export function slug<const T extends SlugOptions>(options: Exact<T, SlugOptions> & SlugOptions) {
  const { computed, ...rest } = options
  if (typeof computed !== 'function' && (!computed || computed.override !== true || typeof computed.resolve !== 'function'))
    throw new OperationError('INVALID_FIELD', 'Use slug({ computed }) with a resolver.')
  return fluent({ ...rest, type: 'slug' as const, ...(typeof computed === 'function' ? { compute: computed } : { slugResolver: computed.resolve }) })
}
export const union = configured<Fields.UnionField>()('union')
export const computed = configured<Fields.ComputedField>()('computed')
export const generated = configured<Fields.ComputedField>()('generated')
export const externalReference = scalar<Fields.ExternalReferenceField>()('externalReference')
export const userReference = scalar<Omit<Fields.UserReferenceField, 'relationTo' | 'weak' | 'hasMany'>>()('userReference')
export const rating = scalar<Fields.RatingField>()('rating')
export const boolean = scalar<Fields.CheckboxField>()('checkbox')
type SelectInput = Omit<Options<Fields.SelectField>, 'validate' | 'resolveOptions' | 'dependsOn' | 'options' | 'optionsFrom'>
type LiteralChoice = string | Fields.SelectOption
type StaticSelect = SelectInput & { readonly options?: readonly LiteralChoice[]; readonly optionsFrom?: Fields.DynamicOptionsSource }
type ContextSelect = SelectInput & { readonly options: import('./validation.js').OptionSource; readonly dependsOn?: readonly string[] }
type NamedChoice<T> = T extends string ? { readonly value: T; readonly label: T } : T
export const select = choice('select')
function choice<K extends 'select' | Fields.OptionField['type'] | Fields.MultiSelectField['type']>(type: K) {
  type Limits = { readonly validate?: import('./validation.js').FieldValidation<K> } &
    (K extends Fields.MultiSelectField['type'] ? Pick<Fields.MultiSelectField, 'minSelections' | 'maxSelections'> : {})
  function declare(): Fluent<{ readonly type: K }>
  function declare<const T extends ContextSelect & Limits>(options: Exact<T, ContextSelect & Limits>):
    Fluent<Omit<T, 'options'> & { readonly type: K; readonly resolveOptions: T['options'] }>
  function declare<const T extends StaticSelect & Limits>(options: Exact<T, StaticSelect & Limits>):
    Fluent<Omit<T, 'options'> & { readonly type: K } &
      (T extends { options: readonly (infer C)[] } ? { readonly options: readonly NamedChoice<C>[] } : {})>
  function declare(input: StaticSelect | ContextSelect = {}) {
    const { options, ...rest } = input
    if (typeof options === 'function') return fluent({ ...rest, type, resolveOptions: options })
    if ('dependsOn' in input) throw new OperationError('INVALID_FIELD', 'dependsOn requires contextual options.')
    return fluent({ ...rest, type, ...(options && { options: options.map(item =>
      typeof item === 'string' ? { value: item, label: item } : item) }) })
  }
  return declare
}
export const radioGroup = choice('radioGroup')
export const segmentedControl = choice('segmentedControl')
export const buttonGroup = choice('buttonGroup')
export const cardSelect = choice('cardSelect')
export const multiSelect = choice('multiSelect')
export const checkboxGroup = choice('checkboxGroup')
export const alignment = scalar<Fields.AlignmentField>()('alignment')
export const tags = scalar<Fields.TagsField>()('tags')
export const country = scalar<Fields.CountryField>()('country')
export const language = scalar<Fields.LanguageField>()('language')
export const locale = scalar<Fields.LocaleField>()('locale')
export const currency = scalar<Fields.CurrencyField>()('currency')
export const timezone = scalar<Fields.TimezoneField>()('timezone')
export const time = scalar<Fields.TimeField>()('time')
export const duration = scalar<Fields.DurationField>()('duration')
export const dateRange = scalar<Fields.DateRangeField>()('dateRange')
export const dateTimeRange = scalar<Fields.DateTimeRangeField>()('dateTimeRange')
export const timeRange = scalar<Fields.TimeRangeField>()('timeRange')
export const geolocation = scalar<Fields.GeolocationField>()('geolocation')
export const address = scalar<Fields.AddressField>()('address')
export const bigInteger = scalar<Fields.BigIntegerField>()('bigInteger')
export const decimal = scalar<Fields.DecimalField>()('decimal')
export const money = scalar<Fields.MoneyField>()('money')
export const numberRange = scalar<Fields.NumberRangeField>()('numberRange')
export const decimalRange = scalar<Fields.DecimalRangeField>()('decimalRange')
export const date = scalar<Fields.DateField>()('date')
export const datetime = scalar<Fields.DateField>()('datetime')
type SimpleLink = Omit<Options<Fields.LinkField>, 'types' | 'models'>
type AdvancedLink = Pick<SimpleLink, 'localized' | 'immutable' | 'description' | 'encrypted' | 'trackChanges'> & {
  readonly types: readonly Fields.LinkKind[]
  readonly models?: readonly string[]
  readonly label?: boolean
  readonly target?: boolean
  readonly rel?: boolean
}
function structuredLink({ types, models, label, target, rel, ...options }: AdvancedLink) {
  if ([label, target, rel].some(flag => flag !== undefined && typeof flag !== 'boolean'))
    throw new OperationError('INVALID_FIELD', 'Structured link attributes use boolean switches.')
  const choice = (values: string[]) => select({ options: values.map(value => ({ value, label: value })) })
  return group({ ...options, schema: {
    href: { type: 'link' as const, required: true, types, ...(models !== undefined && { models }) },
    ...(label && { label: text().max(500).optional() }),
    ...(target && { target: choice(['_self', '_blank']).optional() }),
    ...(rel && { rel: choice(['noopener', 'noreferrer', 'nofollow', 'sponsored', 'ugc', 'noopener noreferrer']).optional() }),
  } })
}
export function link<const T extends AdvancedLink>(options: Exact<T, AdvancedLink>): ReturnType<typeof structuredLink>
export function link<const T extends SimpleLink = {}>(options?: Exact<T, SimpleLink>): T & { readonly type: 'link' }
export function link(options: SimpleLink | AdvancedLink = {}) {
  return 'types' in options ? structuredLink(options) : { ...options, type: 'link' as const }
}
export const json = scalar<Fields.JSONField>()('json')
export const mediaFraming = scalar<Fields.MediaFramingField>()('mediaFraming')
export const table = scalar<Fields.TableField>()('table')

type Target = string | readonly [string, ...string[]]
type RelationOptions = Omit<Options<RelationshipField>, 'relationTo' | 'hasMany' | 'weak' | 'validate' | 'computed'> &
  Pick<RelationshipField, 'inverse' | 'assignment' | 'filter'>
type RelationValue<M extends Target> = M extends string ? z.ZodString :
  z.ZodObject<{ model: z.ZodEnum<{ [K in M[number]]: K }>; id: z.ZodString }>
type RelationSchema<M extends Target, Many extends boolean> = Many extends true ? z.ZodArray<RelationValue<M>> : RelationValue<M>
type Association<F extends FieldMap> = z.ZodArray<z.ZodObject<{ target: z.ZodString; metadata: ObjectSchema<F> }>>
type Metadata<F extends FieldMap> = Pick<RelationOptions, 'label' | 'description' | 'localized' | 'immutable' | 'encrypted' | 'trackChanges'> & {
  readonly model: string
  readonly multiple: true
  readonly schema: F
  readonly minItems?: number
  readonly maxItems?: number
  readonly validate?: Validation<Association<F>>
}
type Relation<M extends Target, Many extends boolean> = RelationOptions & {
  readonly model: M
  readonly multiple?: Many
  readonly validate?: Validation<RelationSchema<M, Many>>
}
type Lowered<M extends Target, Many extends boolean> =
  (M extends string ? { readonly type: 'relationship'; readonly relationTo: M }
    : { readonly type: 'polymorphicRelationship'; readonly targets: M }) &
  (Many extends true ? { readonly hasMany: true } : {})

type TargetModel = { readonly id: string; readonly fields: readonly { readonly name: string; readonly type: string }[] }
type Visible<M extends TargetModel> = Exclude<M['fields'][number], { sensitive: true } | { encrypted: true } |
  { type: 'group' | 'array' | 'blocks' | 'computed' | 'relationship' | 'polymorphicRelationship' }>
type Projection<M extends TargetModel, K extends string> = {
  readonly [P in K]: InputValue<Extract<Visible<M>, { name: P }>>
}
type TargetResolver<M extends TargetModel> = {
  <const K extends Visible<M>['name']>(ids: readonly string[], options: { select: readonly [K, ...K[]] }): Promise<readonly Projection<M, K>[]>
  <const K extends Visible<M>['name']>(id: string, options: { select: readonly [K, ...K[]] }): Promise<Projection<M, K>>
}
type Resolvable<M extends TargetModel, S extends z.ZodType> = {
  readonly shared: (context: import('./field-schema.js').Portable<S>) => z.ZodType
  readonly server: (context: import('./field-schema.js').Portable<S> & import('./validation.js').ValidationContext &
    { readonly resolve: TargetResolver<M> }) => z.ZodType
}
export function relationship<const M extends TargetModel, const Many extends boolean = false>(
  options: RelationOptions & { readonly model: M; readonly multiple?: Many
    readonly validate: Resolvable<M, RelationSchema<string, Many>> },
): Fluent<Lowered<M['id'], Many>>
export function relationship<const F extends FieldMap>(options: Metadata<F>): Fluent<{
  readonly type: 'array'
  readonly fields: readonly ({ readonly name: 'target'; readonly type: 'relationship'; readonly relationTo: string } |
    { readonly name: 'metadata'; readonly type: 'group'; readonly fields: NamedFields<F> })[]
}>
export function relationship<const M extends Target, const Many extends boolean = false>(
  options: Relation<M, Many>,
): Fluent<Lowered<M, Many>>
export function relationship(options: (RelationOptions & { readonly model: Target | TargetModel; readonly multiple?: boolean }) | Omit<Metadata<FieldMap>, 'validate'>): object {
  const { model: input, multiple, ...rest } = options
  const model = typeof input === 'object' && input && 'id' in input ? input.id : input
  const targets = typeof model === 'string' ? [model] : model
  if (['to','many','fields','weak','strong','cascade','restrict','onDelete','relationTo','hasMany'].some(k => k in options) ||
    multiple !== undefined && typeof multiple !== 'boolean' || !Array.isArray(targets) || !targets.length ||
    targets.some(t => typeof t !== 'string' || !t.trim()) || new Set(targets).size !== targets.length)
    throw new OperationError('INVALID_FIELD', 'Specify distinct non-empty relationship targets and omit weak.')
  if ('schema' in rest) {
    const { schema, minItems, maxItems, ...shared } = rest
    if (multiple !== true || typeof model !== 'string' || !schema || !Object.keys(schema).length ||
      Object.keys(shared).some(k => !['label','description','localized','immutable','encrypted','trackChanges','validate'].includes(k)))
      throw new OperationError('INVALID_FIELD', 'Association fields require multiple: true, one target and nonempty metadata.')
    return fluent({ ...shared, type: 'array' as const, uniqueBy: 'target', ...(minItems !== undefined && { minRows: minItems }),
      ...(maxItems !== undefined && { maxRows: maxItems }), fields: normalizeFields({
        target: { type: 'relationship' as const, relationTo: model, required: true },
        metadata: group({ schema }),
      }, 'relationship') })
  }
  if (typeof model !== 'string' && (rest.inverse || rest.assignment || rest.filter))
    throw new OperationError('INVALID_FIELD', 'Inverse, assignment and filter require a single target model.')
  return fluent({ ...rest, ...(multiple && { hasMany: true }),
    ...(typeof model === 'string' ? { type: 'relationship' as const, relationTo: model }
      : { type: 'polymorphicRelationship' as const, targets: model }) })
}

export type FieldMap = Readonly<Record<string, Declaration>>
type ObjectSchema<S extends FieldMap> = z.ZodObject<{ [K in keyof S]: z.ZodType<InputValue<S[K]>> }>
type InputValue<F> = import('../application/document-api.js').Value<{}, F>
type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T
type RuleTarget<F, P extends string> = F extends { type: infer T extends string } ?
  { path: P; field: F; type: T } | (string extends T ? never :
    F extends { fields: readonly (infer C)[] } ? ChildTarget<C, T extends 'array' ? `${P}[]` : P> :
    F extends { blocks: readonly (infer B)[] } ? BlockTarget<B, P> : never) : never
type ChildTarget<C, P extends string> = C extends { name: infer K extends string } ? RuleTarget<C, `${P}.${K}`> : never
type BlockTarget<B, P extends string> = B extends { id: infer I extends string; fields: readonly (infer C)[] }
  ? ChildTarget<C, `${P}{${I}}`> : never
type Targets<S extends FieldMap> = { [K in keyof S & string]: RuleTarget<S[K], K> }[keyof S & string]
type Context<S extends FieldMap, F> = {
  readonly data: { readonly [P in keyof S]?: Immutable<InputValue<S[P]>> }
  readonly value: Immutable<InputValue<F>> | undefined
  readonly locale: string | undefined
}
export type FieldRules<S extends FieldMap> = {
  readonly [Target in Targets<S> as Target['path']]?: {
    readonly hidden?: (context: Context<S, Target['field']>) => boolean
    readonly readOnly?: (context: Context<S, Target['field']>) => boolean
    readonly compute?: (context: Context<S, Target['field']>) => Exclude<InputValue<Target['field']>, undefined>
    readonly validate?: (schema: import('./field-schema.js').NativeSchema<Target['type']>, context: Context<S, Target['field']>) =>
      import('zod').ZodType<import('zod').output<import('./field-schema.js').NativeSchema<Target['type']>> | null | undefined>
  }
}

type BoundChild<C, P extends string, R> = C extends { name: infer K extends string } ? Bound<C, `${P}.${K}`, R> : C
type BoundBlock<B, P extends string, R> = B extends { id: infer I extends string; fields: readonly (infer C)[] }
  ? Omit<B, 'fields'> & { readonly fields: readonly BoundChild<C, `${P}{${I}}`, R>[] } : B
type Bound<F, P extends string, R> = (P extends keyof R ? R[P] : {}) & (
  F extends { fields: readonly (infer C)[] } ? Omit<F, 'fields'> & {
    readonly fields: readonly BoundChild<C, F extends { type: 'array' } ? `${P}[]` : P, R>[]
  } : F extends { blocks: readonly (infer B)[] } ? Omit<F, 'blocks'> & {
    readonly blocks: readonly BoundBlock<B, P, R>[]
  } : F)

export function withRules<const S extends FieldMap, const R extends FieldRules<S>>(schema: S, rules: Exact<R, FieldRules<S>>): {
  readonly [K in keyof S & string]: Bound<S[K], K, R>
}
export function withRules(schema: FieldMap, rules: Readonly<Record<string, object>>) {
  const remaining = new Set(Object.keys(rules))
  function bind(field: Declaration | Field, path: string): object {
    const rule = Object.hasOwn(rules, path) ? rules[path] : undefined
    remaining.delete(path)
    for (const property of Object.keys(rule ?? {})) {
      if (!['validate', 'compute', 'hidden', 'readOnly'].includes(property) || Object.hasOwn(field, property))
        throw new OperationError('INVALID_FIELD', 'Invalid or duplicate rule ' + path + '.' + property)
    }
    const result = { ...field, ...rule }
    if (rule && 'validate' in rule && typeof rule.validate === 'function') {
      const validate = rule.validate
      Object.assign(result, { validate: ({ schema, ...context }: { schema: z.ZodType }) => validate(schema, context) })
    }
    if ('fields' in field && (field.type === 'group' || field.type === 'array')) {
      const prefix = field.type === 'array' ? path + '[]' : path
      return { ...result, fields: field.fields.map(child => bind(child, prefix + '.' + child.name)) }
    }
    if ('blocks' in field && field.type === 'blocks') {
      return { ...result, blocks: field.blocks.map(block => typeof block === 'string' ? block : {
        ...block, fields: block.fields.map(child => bind(child, path + '{' + block.id + '}.' + child.name)),
      }) }
    }
    return result
  }
  const result = Object.fromEntries(Object.entries(schema).map(([key, field]) => [key, bind(field, key)]))
  if (remaining.size) throw new OperationError('INVALID_FIELD', 'Unknown rule targets ' + [...remaining].join(', '))
  return result
}

type NamedField<F> = F extends Field ? F : F & Field
type Stored<F> = Omit<F, 'default' | 'dashboard' | 'name' | 'optional' | 'nullable' | 'nullish' | 'trim' | 'min' | 'max'> &
  (F extends { default: infer D } ? { readonly defaultValue: D } : {}) &
  (F extends { required: false } | { type: 'identifier' | 'computed' } ? {} : { readonly required: true })
export type NamedFields<F extends FieldMap> = readonly {
  [K in keyof F]: NamedField<Stored<F[K]> & { readonly name: K }>
}[keyof F][]

export function normalizeFields<F extends FieldMap>(fields: F, owner: string): NamedFields<F> {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    throw new OperationError('INVALID_FIELD', 'Declare fields as a keyed object.')
  return Object.entries(fields).map(([key, field]) => {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(key) || !field || typeof field !== 'object' ||
        ['name', 'admin', 'weak', 'strong', 'cascade', 'restrict', 'onDelete'].some(option => option in field))
      throw new OperationError('INVALID_FIELD', `Invalid declaration for "${owner}.${key}". Use a camelCase field key and dashboard presentation.`)
    const { dashboard, hidden, readOnly, ...definition } = field
    const admin = { ...dashboard }
    if (hidden !== undefined) {
      if (dashboard?.condition || dashboard?.hidden !== undefined) throw new OperationError('INVALID_FIELD', 'Choose one visibility rule.')
      if (typeof hidden === 'boolean') Object.assign(admin, { hidden })
      else Object.assign(definition, { hidden })
    }
    if (readOnly !== undefined) {
      if (dashboard?.readOnly !== undefined) throw new OperationError('INVALID_FIELD', 'Choose one read-only rule.')
      Object.assign(typeof readOnly === 'boolean' ? admin : definition, { readOnly })
    }
    const { default: initial, computed, [bounds]: limits, ...rest } = definition
    if (field.type !== 'identifier' && field.type !== 'computed' && !('required' in rest))
      Object.assign(rest, { required: true })
    if (computed) Object.assign(rest, { compute: computed })
    if (limits) Object.assign(rest, limits)
    return { ...rest, ...(initial !== undefined && { defaultValue: initial }), name: key, ...(Object.keys(admin).length && { admin }) }
  }) as unknown as NamedFields<F>
}

function composite<K extends 'group' | 'array'>(type: K) {
  type Base = Omit<Options<K extends 'array' ? Fields.ArrayField : Fields.GroupField>, 'fields' | 'validate'>
  return <const S extends FieldMap>(options: Base & { readonly schema: S
    readonly validate?: Validation<K extends 'array' ? z.ZodArray<ObjectSchema<S>> : ObjectSchema<S>> }) => {
    const { schema, ...rest } = options
    return fluent({ ...rest, type, fields: normalizeFields(schema, type) })
  }
}

export const group = composite('group')
export const array = composite('array')

export type BlockInput = Omit<Fields.Block, 'fields'> & { readonly fields: FieldMap }
type Blocks = Omit<Options<Fields.BlocksField>, 'blocks'> & { readonly blocks: readonly (BlockInput | string)[] }
type NormalizedBlock<B> = B extends BlockInput ? Omit<B, 'fields'> & { readonly fields: NamedFields<B['fields']> } : B
export function blocks<const T extends Blocks>(options: Exact<T, Blocks>): Fluent<Omit<T, 'blocks'> & {
  readonly type: 'blocks'
  readonly blocks: readonly NormalizedBlock<T['blocks'][number]>[]
}>
export function blocks(options: Blocks) {
  const { blocks, ...rest } = options
  return fluent({ ...rest, type: 'blocks' as const, blocks: blocks.map(block => typeof block === 'string'
    ? block : { ...block, fields: normalizeFields(block.fields, block.id) }) })
}

type MediaOptions = Omit<Options<Fields.AssetUsageField>, 'relationTo' | 'usage'> & ({ many?: false; usage?: Fields.AssetUsageField['usage'] } | { many: true; usage?: never }) & { readonly to?: string; readonly many?: boolean }
type MediaUsage = { readonly type: 'assetUsage'; readonly relationTo: string }
type MediaDefinition<T> = Omit<T, 'to' | 'many'> & (T extends { many: true }
  ? { readonly type: 'array'; readonly fields: readonly [MediaUsage & { readonly name: 'asset'; readonly required: true }] }
  : MediaUsage)
export function media<const T extends MediaOptions = {}>(options?: Exact<T, MediaOptions> & MediaOptions): Fluent<MediaDefinition<T>>
export function media(options: MediaOptions = {}): object {
  const { to, many, ...rest } = options
  if (many && rest.usage) throw new OperationError('INVALID_FIELD', 'Configure usage on the media item inside an array.')
  if (to !== undefined && !to.trim()) throw new OperationError('INVALID_FIELD', 'Specify a non-empty Media target.')
  const usage = { type: 'assetUsage' as const, relationTo: to ?? '' }
  return fluent(many
    ? { ...rest, type: 'array' as const, fields: [{ ...usage, name: 'asset', required: true }] }
    : { ...rest, ...usage })
}

type Declaration = {
  readonly [bounds]?: object
  readonly computed?: import('./field-dependencies.js').Compute
  readonly default?: unknown
  readonly type: string
  readonly dashboard?: Field['admin']
  readonly hidden?: boolean | ((context: never) => boolean)
  readonly readOnly?: boolean | ((context: never) => boolean)
  readonly name?: never
  readonly admin?: never
  readonly weak?: never
  readonly strong?: never
  readonly cascade?: never
  readonly restrict?: never
  readonly onDelete?: never
}
type Placement = string | readonly string[] | NonNullable<ModelAdminConfig['layout']>[number]
export type ModelDashboardConfig = Omit<ModelAdminConfig, 'layout'> & {
  readonly layout?: { readonly primary: readonly Placement[]; readonly aside?: readonly (string | readonly string[])[] }
}

function normalizeDashboard({ layout, ...rest }: ModelDashboardConfig): ModelAdminConfig {
  if (!layout) return rest
  if (!Array.isArray(layout.primary) || (layout.aside !== undefined && !Array.isArray(layout.aside)) ||
      Object.keys(layout).some(key => key !== 'primary' && key !== 'aside'))
    throw new OperationError('INVALID_MODEL', 'Use dashboard.layout.primary and optional aside arrays.')
  return { ...rest, layout: [
    ...layout.primary.map(item => typeof item === 'string' || Array.isArray(item)
      ? { type: 'row' as const, fields: typeof item === 'string' ? [item] : item } : item),
    ...(layout.aside ?? []).map(item => ({ type: 'row' as const, aside: true as const, fields: typeof item === 'string' ? [item] : item })),
  ] }
}

type Common = Omit<BaseModel, 'id' | 'fields' | 'admin' | 'indexes' | 'declared' | 'provenance' | 'plain' | 'localizeFields' | 'dashboardDisabled' | 'internal' | 'validate' | keyof ModelDefaults> & {
  readonly name: string
  readonly upload?: boolean | Fields.UploadOptions
  readonly dashboard?: ModelDashboardConfig | false
  readonly schema: FieldMap
  readonly singleton?: boolean
  readonly storage?: 'external'
}
type ModelOptions = Common & ModelDefaults & { readonly internal?: boolean }
type Private = Pick<Common, 'name' | 'schema' | 'singleton' | 'storage' | 'migrations' | 'tableName' | 'idPrefix' | 'access' | 'encrypted'> & { readonly internal: true }
type IndexKey<S extends FieldMap> = { [K in keyof S & string]:
  S[K] extends { type: 'group'; fields: readonly (infer C)[] } ? C extends { name: infer P extends string } ? `${K}.${P}` : never :
  S[K] extends { type: 'relationship' | 'polymorphicRelationship' | 'array' | 'blocks' | 'computed' } ? never : K
}[keyof S & string]
type ClockKey<T> = T extends { internal: true } | { timestamps: false } ? never :
  { [K in 'createdAt' | 'updatedAt']: T extends { timestamps: Record<K, false> } ? never : K }['createdAt' | 'updatedAt']
type Index<K extends string> = { readonly on: readonly [K, ...K[]]; readonly unique?: boolean; readonly where?: { readonly field: K; readonly exists: boolean } }
type Rules<S extends FieldMap> = z.ZodType | ((context: import('./validation.js').ValidationContext & {
  readonly schema: ObjectSchema<S>
  readonly data: Readonly<z.output<ObjectSchema<S>>>
}) => z.ZodType)
type Extras<S extends FieldMap, T> = {
  readonly schema: S
  readonly indexes?: readonly Index<IndexKey<NoInfer<S>> | ClockKey<NoInfer<T>>>[]
  readonly validate?: Rules<NoInfer<S>>
}
export type Model = Fields.Model
export type DeclaredModel<T extends ModelOptions> = Omit<T, 'schema' | 'dashboard' | 'singleton' | 'indexes' | 'validate' | 'lifecycle' | 'localization'> & {
  readonly id: T['name']
  readonly singleton: T extends { readonly singleton: infer S extends boolean } ? S : false
  readonly fields: NamedFields<T['schema']>
  readonly admin?: ModelAdminConfig
} & Pick<BaseModel, 'indexes' | 'validate' | 'localization'> &
  (T extends { lifecycle: infer L extends import('./lifecycle.js').Lifecycle } ? { readonly lifecycle: L } : {})

// Clone data owned by the caller before freezing. Keep executable bindings
// and class instances (including Zod schemas) intact.
function snapshotDeclaration(input: object, seen = new WeakMap<object, object>()): object {
  const prior = seen.get(input)
  if (prior) return prior
  if (!Array.isArray(input) && Object.getPrototypeOf(input) !== Object.prototype) return input
  const result = Array.isArray(input) ? [] : {}
  seen.set(input, result)
  for (const key of Reflect.ownKeys(input)) {
    if (Array.isArray(input) && key === 'length') continue
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!
    const value = descriptor.value
    if (value && typeof value === 'object') descriptor.value = snapshotDeclaration(value, seen)
    Object.defineProperty(result, key, descriptor)
  }
  return Object.freeze(result)
}

type Ordinary = ModelOptions & { readonly internal?: false }
type Single = Omit<Ordinary, 'upload' | 'hierarchy' | 'orderable'> & { readonly singleton: true }
type Many = Ordinary & { readonly singleton?: false }
export function Model<const S extends FieldMap, const T extends Private>(
  options: Exact<T, Private & Extras<S,T>> & Extras<S,T>): DeclaredModel<T>
export function Model<const S extends FieldMap, const T extends Single, const C extends ModelDefaults['timestamps']>(
  options: Exact<T, Single & Extras<S,T>> & Extras<S, { timestamps: C }> & {
    readonly timestamps?: C
    readonly useAsTitle?: keyof NoInfer<S> & string
  }): DeclaredModel<T>
export function Model<const S extends FieldMap, const T extends Many, const C extends ModelDefaults['timestamps']>(
  options: Exact<T, Many & Extras<S,T>> & Extras<S, { timestamps: C }> & {
    readonly timestamps?: C
    readonly useAsTitle?: keyof NoInfer<S> & string
  }): DeclaredModel<T>
export function Model(options: ModelOptions & { indexes?: readonly Index<string>[]; validate?: unknown }): object {
  const { name, schema, singleton = false, dashboard, indexes, lifecycle, localization, ...rest } = options
  if ('internal' in options && typeof options.internal !== 'boolean') throw new OperationError('INVALID_MODEL', 'internal must be boolean.')
  if (options.internal) for (const key of Object.keys(options)) {
    if (!['internal','schema','name','singleton','storage','migrations','tableName','idPrefix','access','encrypted','validate','indexes'].includes(key))
      throw new OperationError('INVALID_MODEL', `Remove model.${name}.${key} from the internal model.`)
  }
  checkFeatures(options, 'model.' + name)
  if (indexes !== undefined && (!Array.isArray(indexes) || indexes.some(index => !index || !Array.isArray(index.on) ||
      Object.keys(index).some(key => !['on','where','unique'].includes(key)))))
    throw new OperationError('INVALID_MODEL', 'Use indexes: [{ on: [...] }].')
  if (typeof singleton !== 'boolean' || (options.storage !== undefined && options.storage !== 'external'))
    throw new OperationError('INVALID_MODEL', 'Invalid singleton or storage mode.')
  // Existing kebab-case identifiers must retain their stored paths and prefixes.
  if (typeof name !== 'string' || !/^(?:[a-z][a-zA-Z0-9]*|[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)+)$/.test(name))
    throw new OperationError('INVALID_MODEL', 'Use a camelCase model name.')
  if (singleton && ['upload', 'hierarchy', 'orderable'].some(key => key in options))
    throw new OperationError('INVALID_MODEL', 'Only collections support uploads, hierarchy and ordering.')
  if (['id', 'admin', 'fields'].some(key => key in options))
    throw new OperationError('INVALID_MODEL', 'Use name and dashboard in model declarations.')
  if ('rules' in options) throw new OperationError('INVALID_MODEL', 'Replace model rules with validate.')
  checkKeys<typeof options>(options, 'model.' + name, { timestamps: true, internal: true, useAsTitle: true, allowExtensions: true, encrypted: true, name: true, upload: true, dashboard: true, schema: true, storage: true, singleton: true, migrations: true, tableName: true, idPrefix: true, access: true, search: true, indexes: true, validate: true, localization: true, hierarchy: true, orderable: true, path: true, lifecycle: true, publicationCompleteness: true, label: true, labels: true, description: true, content: true })
  return snapshotDeclaration({
    ...rest, name, id: name, declared: true,
    ...(dashboard === false && { dashboardDisabled: true }),
    ...(localization !== undefined && { localization: localization === true ? 'field' : localization === false ? 'none' : localization, localizeFields: localization === true }),
    ...(lifecycle === false ? { plain: true } : lifecycle && { lifecycle }),
    ...(indexes && { indexes: indexes.map(({ on, ...options }) => ({ ...options, fields: [...on] })) }),
    singleton,
    ...(dashboard && { admin: normalizeDashboard(dashboard) }),
    fields: normalizeFields(schema, name),
  })
}

export function FieldType<const T extends FieldTypeDefinition>(definition: Exact<T, FieldTypeDefinition>): T {
  return definition
}

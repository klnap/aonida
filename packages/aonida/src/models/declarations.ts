import { chainable, stringRules, numericRules, checkboxRules, decimalRules } from './field-rules.js'
import { snapshot } from './snapshot.js'
import { localizationMode } from './defaults.js'
import { checkKeys } from '../declaration-checks.js'
import type * as Fields from './types.js'
import { OperationError } from '../errors.js'
import type { BaseModel, Field, FieldTypeDefinition, IntegerField, ModelAdminConfig, RelationshipField, RichTextField, TextField } from './types.js'

type Exact<T, Shape> = T & Record<Exclude<keyof T, keyof Shape>, never>
type Options<F extends Field> = Omit<F, 'name' | 'type' | 'admin' | 'inverse' | 'assignment' | 'filter'> & {
  readonly dashboard?: F['admin']
}

function scalar<F extends Field>() {
  return <const K extends F['type']>(type: K) =>
    <const T extends Partial<Options<F>> = {}>(options?: Exact<T, Options<F>> & Options<F>) =>
      ({ ...options, type } as T & { readonly type: K })
}

export const text = chainable(scalar<TextField>()('text'), () => stringRules('text'))
export const textarea = chainable(scalar<TextField>()('textarea'), () => stringRules('textarea'))
export const integer = chainable(scalar<IntegerField>()('integer'), () => numericRules('integer'))
export const richText = scalar<RichTextField>()('richText')

export const email = scalar<Fields.EmailField>()('email')
export const telephone = scalar<Fields.TelephoneField>()('telephone')
export const url = scalar<Fields.URLField>()('url')
export const color = scalar<Fields.ColorField>()('color')
export const icon = scalar<Fields.IconField>()('icon')
export const code = scalar<Fields.CodeField>()('code')
export const markdown = scalar<Fields.MarkdownField>()('markdown')
export const number = chainable(scalar<Fields.NumberField>()('number'), () => numericRules('number'))
export const percentage = scalar<Fields.PercentageField>()('percentage')
function configured<F extends Field>() {
  return <const K extends F['type']>(type: K) =>
    <const T extends Options<F>>(options: Exact<T, Options<F>>) => ({ ...options, type })
}

export const measurement = configured<Fields.MeasurementField>()('measurement')
export const identifier = configured<Fields.IdentifierField>()('identifier')
export const slider = configured<Fields.SliderField>()('slider')
export const primitiveList = configured<Fields.PrimitiveListField>()('primitiveList')
export const dictionary = configured<Fields.DictionaryField>()('dictionary')
export const slug = configured<Fields.SlugField>()('slug')
export const union = configured<Fields.UnionField>()('union')
export const computed = configured<Fields.ComputedField>()('computed')
export const generated = configured<Fields.ComputedField>()('generated')
export const externalReference = scalar<Fields.ExternalReferenceField>()('externalReference')
export const userReference = scalar<Omit<Fields.UserReferenceField, 'relationTo' | 'weak' | 'hasMany'>>()('userReference')
export const rating = scalar<Fields.RatingField>()('rating')
export const boolean = chainable(scalar<Fields.CheckboxField>()('checkbox'), checkboxRules)
type SelectInput = Omit<Options<Fields.SelectField>, 'validate' | 'resolveOptions' | 'dependsOn' | 'options' | 'optionsFrom'>
type LiteralChoice = string | Fields.SelectOption
type StaticSelect = SelectInput & { readonly options?: readonly LiteralChoice[]; readonly optionsFrom?: Fields.DynamicOptionsSource }
type ContextSelect = SelectInput & { readonly options: import('./validation.js').OptionSource; readonly dependsOn?: readonly string[] }
type NamedChoice<T> = T extends string ? { readonly value: T; readonly label: T } : T
export const select = choice('select')
function choice<K extends 'select' | Fields.OptionField['type'] | Fields.MultiSelectField['type']>(type: K) {
  type Limits = { readonly validate?: import('./validation.js').FieldValidation<K> } &
    (K extends Fields.MultiSelectField['type'] ? Pick<Fields.MultiSelectField, 'minSelections' | 'maxSelections'> : {})
  function declare(): { readonly type: K }
  function declare<const T extends ContextSelect & Limits>(options: Exact<T, ContextSelect & Limits>):
    Omit<T, 'options'> & { readonly type: K; readonly resolveOptions: T['options'] }
  function declare<const T extends StaticSelect & Limits>(options: Exact<T, StaticSelect & Limits>):
    Omit<T, 'options'> & { readonly type: K } &
      (T extends { options: readonly (infer C)[] } ? { readonly options: readonly NamedChoice<C>[] } : {})
  function declare(input: StaticSelect | ContextSelect = {}) {
    const { options, ...rest } = input
    if (typeof options === 'function') return { ...rest, type, resolveOptions: options }
    if ('dependsOn' in input) throw new OperationError('INVALID_FIELD', 'dependsOn requires contextual options.')
    return { ...rest, type, ...(options && { options: options.map(item =>
      typeof item === 'string' ? { value: item, label: item } : item) }) }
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
export const decimal = chainable(scalar<Fields.DecimalField>()('decimal'), decimalRules)
export const money = scalar<Fields.MoneyField>()('money')
export const numberRange = scalar<Fields.NumberRangeField>()('numberRange')
export const decimalRange = scalar<Fields.DecimalRangeField>()('decimalRange')
export const date = scalar<Fields.DateField>()('date')
export const datetime = scalar<Fields.DateField>()('datetime')
type SimpleLink = Omit<Options<Fields.LinkField>, 'types' | 'models'>
type AdvancedLink = Pick<SimpleLink, 'localized' | 'immutable' | 'description' | 'required' | 'encrypted' | 'trackChanges'> & {
  readonly types: readonly Fields.LinkKind[]
  readonly models?: readonly string[]
  readonly label?: boolean
  readonly target?: boolean
  readonly rel?: boolean
}
function structuredLink({ types, models, label, target, rel, ...options }: AdvancedLink) {
  if ([label, target, rel].some(flag => flag !== undefined && typeof flag !== 'boolean'))
    throw new OperationError('INVALID_FIELD', 'Structured link attributes use boolean switches.')
  const choice = (values: string[]) => select({ required: false, options: values.map(value => ({ value, label: value })) })
  return group({ ...options, fields: {
    href: { type: 'link' as const, required: true, types, ...(models !== undefined && { models }) },
    ...(label && { label: text({ required: false, maxLength: 500 }) }),
    ...(target && { target: choice(['_self', '_blank']) }),
    ...(rel && { rel: choice(['noopener', 'noreferrer', 'nofollow', 'sponsored', 'ugc', 'noopener noreferrer']) }),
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

export type Reference = Omit<Options<RelationshipField>, 'relationTo' | 'hasMany' | 'weak'> & {
  readonly to: string | readonly [string, ...string[]]
  readonly many?: boolean
} & Pick<RelationshipField, 'inverse' | 'assignment' | 'filter'>

type ReferenceDefinition<T extends Reference> = Omit<T, 'to' | 'many'> &
  (T['to'] extends string ? { readonly type: 'relationship'; readonly relationTo: T['to'] }
    : { readonly type: 'polymorphicRelationship'; readonly targets: T['to'] }) &
  (T extends { many: true } ? { readonly hasMany: true } : { readonly hasMany?: boolean })

type ReferenceOptions = Omit<Reference, 'to'>
type AssociationOptions<F extends FieldMap> = Pick<ReferenceOptions, 'label' | 'description' | 'localized' | 'required' | 'immutable' | 'encrypted' | 'trackChanges'> & {
  readonly many: true
  readonly fields: F
  readonly minItems?: number
  readonly maxItems?: number
}
function association<const F extends FieldMap>(to: string, options: AssociationOptions<F>) {
  const { many, fields, minItems, maxItems, ...rest } = options
  if (many !== true || typeof to !== 'string' || !to.trim() || !fields || !Object.keys(fields).length ||
      Object.keys(rest).some(key => !['label', 'description', 'localized', 'required', 'immutable', 'encrypted', 'trackChanges'].includes(key)))
    throw new OperationError('INVALID_FIELD', 'Association fields require many: true, one target, and nonempty metadata. Use a separate model for inverse or assignment rules.')
  return array({ ...rest, uniqueBy: 'target', ...(minItems !== undefined && { minRows: minItems }),
    ...(maxItems !== undefined && { maxRows: maxItems }), fields: {
      target: { type: 'relationship' as const, relationTo: to, required: true },
      metadata: group({ fields, required: true }),
    } })
}
export function reference<const F extends FieldMap>(to: string, options: AssociationOptions<F>): ReturnType<typeof association<F>>
export function reference<const Target extends Reference['to'], const T extends ReferenceOptions = {}>(
  to: Target, options?: Exact<T, ReferenceOptions>,
): ReferenceDefinition<T & { readonly to: Target }>
export function reference(to: Reference['to'], options: ReferenceOptions | AssociationOptions<FieldMap> = {}): { readonly type: 'array' | 'relationship' | 'polymorphicRelationship'; readonly hasMany?: boolean; readonly relationTo?: string; readonly targets?: readonly string[] } {
  if ('fields' in options) {
    if (typeof to !== 'string') throw new OperationError('INVALID_FIELD', 'Association metadata requires a single target model.')
    return association(to, options)
  }
  const { many, ...rest } = options
  const targets = typeof to === 'string' ? [to] : to
  if (['to', 'weak', 'strong', 'cascade', 'restrict', 'onDelete', 'relationTo', 'hasMany'].some(key => key in options) || !Array.isArray(targets) || !targets.length || targets.some(target => typeof target !== 'string' || !target.trim()) || new Set(targets).size !== targets.length)
    throw new OperationError('INVALID_FIELD', 'Specify distinct non-empty reference targets and omit weak.')
  if (typeof to !== 'string' && (rest.inverse || rest.assignment || rest.filter))
    throw new OperationError('INVALID_FIELD', 'Inverse, assignment and filter require a single target model.')
  return {
    ...rest, ...(many ? { hasMany: true } : {}),
    ...(typeof to === 'string' ? { type: 'relationship' as const, relationTo: to }
      : { type: 'polymorphicRelationship' as const, targets: to }),
  }
}

export type FieldMap = Readonly<Record<string, Declaration>>
type NamedField<F> = F extends Field ? F : F & Field
type DataKeys<F> = F extends { optional(): unknown }
  ? 'optional' | 'nullable' | 'nullish' | 'default' | 'refine' | 'transform' | 'trim' | 'min' | 'max' | 'regex'
  : never
export type NamedFields<F extends FieldMap> = readonly {
  [K in keyof F]: NamedField<Omit<F[K], 'dashboard' | 'name' | 'inputSchema' | DataKeys<F[K]>> & { readonly name: K }>
}[keyof F][]

export function normalizeFields<F extends FieldMap>(fields: F, owner: string): NamedFields<F> {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    throw new OperationError('INVALID_FIELD', 'Declare fields as a keyed object.')
  return Object.entries(fields).map(([key, field]) => {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(key) || !field || typeof field !== 'object' ||
        ['name', 'admin', 'weak', 'strong', 'cascade', 'restrict', 'onDelete'].some(option => option in field))
      throw new OperationError('INVALID_FIELD', `Invalid declaration for "${owner}.${key}". Use a camelCase field key and dashboard presentation.`)
    const { dashboard, ...definition } = field
    const writable = field.type !== 'identifier' && field.type !== 'computed' && field.type !== 'generated'
    return { ...(writable && { required: true }), ...definition, name: key, ...(dashboard && { admin: dashboard }) }
  }) as unknown as NamedFields<F>
}

function composite<K extends 'group' | 'array'>(type: K) {
  type Shape = Omit<Options<K extends 'array' ? Fields.ArrayField : Fields.GroupField>, 'fields'> & { readonly fields: FieldMap }
  return <const T extends Shape>(options: Exact<T, Shape>) => {
    const { fields, ...rest } = options
    return { ...rest, type, fields: normalizeFields(options.fields as T['fields'], type) }
  }
}

export const group = composite('group')
export const array = composite('array')

export type BlockInput = Omit<Fields.Block, 'fields'> & { readonly fields: FieldMap }
type Blocks = Omit<Options<Fields.BlocksField>, 'blocks'> & { readonly blocks: readonly (BlockInput | string)[] }
type NormalizedBlock<B> = B extends BlockInput ? Omit<B, 'fields'> & { readonly fields: NamedFields<B['fields']> } : B
export function blocks<const T extends Blocks>(options: Exact<T, Blocks>): Omit<T, 'blocks'> & {
  readonly type: 'blocks'
  readonly blocks: readonly NormalizedBlock<T['blocks'][number]>[]
}
export function blocks(options: Blocks) {
  const { blocks, ...rest } = options
  return { ...rest, type: 'blocks' as const, blocks: blocks.map(block => typeof block === 'string'
    ? block : { ...block, fields: normalizeFields(block.fields, block.id) }) }
}

type MediaOptions = Omit<Options<Fields.AssetUsageField>, 'relationTo' | 'usage'> & ({ many?: false; usage?: Fields.AssetUsageField['usage'] } | { many: true; usage?: never }) & { readonly to?: string; readonly many?: boolean }
type MediaUsage = { readonly type: 'assetUsage'; readonly relationTo: string }
type MediaDefinition<T> = Omit<T, 'to' | 'many'> & (T extends { many: true }
  ? { readonly type: 'array'; readonly fields: readonly [MediaUsage & { readonly name: 'asset'; readonly required: true }] }
  : MediaUsage)
export function media<const T extends MediaOptions = {}>(options?: Exact<T, MediaOptions>): MediaDefinition<T>
export function media(options: MediaOptions = {}): MediaDefinition<{}> | MediaDefinition<{ many: true }> {
  const { to, many, ...rest } = options
  if (many && rest.usage) throw new OperationError('INVALID_FIELD', 'Configure usage on the media item inside an array.')
  if (to !== undefined && !to.trim()) throw new OperationError('INVALID_FIELD', 'Specify a non-empty Media target.')
  const usage = { type: 'assetUsage' as const, relationTo: to ?? '' }
  return many
    ? { ...rest, type: 'array' as const, fields: [{ ...usage, name: 'asset', required: true }] }
    : { ...rest, ...usage }
}

type Declaration = {
  readonly type: string
  readonly dashboard?: Field['admin']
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

type ModelOptions = Omit<BaseModel, 'id' | 'fields' | 'admin' | 'localization'> & {
  readonly name: string
  readonly singleton?: boolean
  readonly localization?: boolean | Fields.LocalizationMode
  readonly upload?: boolean | Fields.UploadOptions
  readonly dashboard?: ModelDashboardConfig
  readonly schema: FieldMap
}

export type Model = Fields.Model
type Localization<T> = T extends true ? 'document' : T extends false ? 'none' : T
type LocalScope<T> = T extends { localization: infer L extends NonNullable<ModelOptions['localization']> }
  ? { readonly localization: Localization<L> } : { readonly localization?: Fields.LocalizationMode }
export type ModelDeclaration<T extends ModelOptions> = Omit<T, 'schema' | 'dashboard' | 'singleton' | 'localization'> & LocalScope<T> & {
  extend<const F extends FieldMap>(addition: { readonly schema: F }): {
    readonly kind: 'model'
    readonly model: T['name']
    readonly fields: NamedFields<F>
  }
  readonly id: T['name']
  readonly singleton: T extends { singleton: infer S extends boolean } ? S : false
  readonly fields: NamedFields<T['schema']>
  readonly admin?: ModelAdminConfig
}

export function Model<const T extends ModelOptions>(options: Exact<T, ModelOptions> & {
  readonly indexes?: readonly (Fields.ModelIndex & {
    readonly fields: readonly (keyof T['schema'] | 'createdAt' | 'updatedAt' | `${string}.${string}`)[]
  })[]
} & (T extends { singleton: true } ? { upload?: never; hierarchy?: never; orderable?: never } : unknown)): ModelDeclaration<T>
export function Model(options: ModelOptions) {
  const { name, schema, dashboard, singleton = false, localization, ...rest } = options
  // Existing kebab-case identifiers must retain their stored paths and prefixes.
  if (typeof name !== 'string' || !/^(?:[a-z][a-zA-Z0-9]*|[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)+)$/.test(name))
    throw new OperationError('INVALID_MODEL', 'Use a camelCase model name.')
  if (typeof singleton !== 'boolean') throw new OperationError('INVALID_MODEL', 'Use a boolean singleton flag.')
  if (singleton && ['upload', 'hierarchy', 'orderable'].some(key => key in options))
    throw new OperationError('INVALID_MODEL', 'Only collections support uploads, hierarchy and ordering.')
  if (['id', 'admin', 'fields'].some(key => key in options))
    throw new OperationError('INVALID_MODEL', 'Use name, schema and dashboard in model declarations.')
  if ('rules' in options) throw new OperationError('INVALID_MODEL', 'Replace model rules with validate.')
  checkKeys<ModelOptions>(options, 'model.' + name, { technical: true, allowExtensions: true, encrypted: true, name: true, upload: true, dashboard: true, schema: true, singleton: true, migrations: true, tableName: true, idPrefix: true, access: true, search: true, indexes: true, validate: true, localization: true, hierarchy: true, orderable: true, path: true, lifecycle: true, publicationCompleteness: true, label: true, labels: true, description: true, content: true })
  const mode = localizationMode(localization)
  function extend<const F extends FieldMap>(addition: { readonly schema: F }) {
    checkKeys(addition, 'model.' + name + '.extend', { schema: true })
    const fields = normalizeFields(addition.schema, name)
    if (!fields.length) throw new OperationError('INVALID_MODEL', 'Add fields to extend "' + name + '".')
    return snapshot({ kind: 'model' as const, model: name, fields })
  }
  return Object.defineProperty({
    ...rest, name, id: name, singleton, extend,
    ...(mode !== undefined && { localization: mode }),
    ...(dashboard && { admin: normalizeDashboard(dashboard) }),
    fields: normalizeFields(schema, name),
  }, 'extend', { enumerable: false, writable: false, configurable: false })
}

export function FieldType<const T extends FieldTypeDefinition>(definition: Exact<T, FieldTypeDefinition>): T {
  return definition
}

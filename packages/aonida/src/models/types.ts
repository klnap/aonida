import { Module as authorModule } from './module-definition.js'
import type { JsonValue } from '../contracts/wire-types.js'
import type { DashboardI18nConfig, LocalizedDashboardText, TranslationMessages } from './i18n.js'
import type { OperationMessage } from '../errors.js'
import type { ContentAPIOptions, ContentFieldAccess } from '../../../modules/content/public/types.js'
import type { JobDefinition } from '../../../modules/jobs/jobs.js'
import type { NotificationDefinition } from '../../../modules/notifications/types.js'
import type { RedirectsConfiguration } from '../../../modules/redirects/redirects.js'

export type LocalizationMode = 'none' | 'field' | 'document'
export type { JsonValue } from '../contracts/wire-types.js'


export interface FieldComparison {
  readonly field: string
  readonly equals?: JsonValue
  readonly notEquals?: JsonValue
  readonly in?: readonly JsonValue[]
  readonly notIn?: readonly JsonValue[]
  readonly exists?: boolean
  readonly contains?: string
  readonly greaterThan?: number
  readonly greaterThanOrEqual?: number
  readonly lessThan?: number
  readonly lessThanOrEqual?: number
}
export type FieldCondition = FieldComparison | { readonly and: readonly FieldCondition[] } |
  { readonly or: readonly FieldCondition[] } | { readonly not: FieldCondition }
export type FieldRequirement = FieldCondition | ((context: {
  readonly document: Readonly<Record<string, JsonValue>>
  readonly parent: Readonly<Record<string, JsonValue>>
  readonly path: string
  readonly locale: string | undefined
}) => boolean)

export interface FieldAdminConfig {
  /** Three-letter display currency for number fields. Values stay in the configured currency units. */
  readonly currency?: string
  /** Exclude a field from machine translation, or explicitly opt a custom scalar string field in. */
  readonly translate?: boolean
  /** Stable display order among sibling fields. Ties retain schema declaration order. */
  readonly order?: number
  /** Presentation-only section shared by sibling fields with the same id. */
  readonly section?: {
    readonly id: string
    readonly label: LocalizedDashboardText
    readonly description?: LocalizedDashboardText
  }
  readonly conditionDescription?: LocalizedDashboardText
  readonly readOnly?: boolean | FieldCondition
  readonly hidden?: boolean
  readonly condition?: FieldCondition
}

/** Built-in semantic icon choices for block presentation. */
export type BlockIcon = 'text' | 'media' | 'quote' | 'code' | 'link' | 'document'

export interface AdminTabConfig {
  readonly id: string
  readonly label: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly placeholder?: LocalizedDashboardText
  readonly pattern?: string
  readonly fields: readonly string[]
}

export interface CollectionColumnConfig {
  readonly field: string
  /** Show a thumbnail from this root assetUsage field beside the column value. An assetUsage column shows its own thumbnail. */
  readonly thumbnail?: string
  readonly label?: LocalizedDashboardText
  readonly visible?: boolean
  readonly width?: 'compact' | 'standard' | 'wide'
}

/** Optional Dashboard-only organization for a model form and its collection table. */
export interface ModelAdminConfig {
  readonly views?: Readonly<Partial<Record<'list' | 'detail' | 'create', {
    readonly metadata: { readonly title: LocalizedDashboardText }
  }>>>
  readonly search?: false | { readonly exclude?: readonly string[] }
  /** Place configured root fields in tabs. Unassigned fields remain together in a General tab. */
  readonly tabs?: readonly AdminTabConfig[]
  /** Presentation of the identity column and optional scalar or asset columns. */
  readonly columns?: readonly CollectionColumnConfig[]
  /** Editor-only layout; elements never become fields or document values. Available only when tabs are not configured. */
  readonly layout?: readonly FormLayoutElement[]
}

export type FormLayoutElement =
  | { readonly type: 'preview' | 'statistic' | 'badge' | 'progress'; readonly id: string; readonly field: string; readonly label: LocalizedDashboardText }
  | { readonly type: 'row'; readonly legend?: LocalizedDashboardText; readonly collapsible?: boolean; readonly aside?: true; readonly fields: readonly string[]; readonly columns?: 2 | 3 | 4 }
  | { readonly type: 'heading'; readonly id: string; readonly label: LocalizedDashboardText; readonly description?: LocalizedDashboardText }
  | { readonly type: 'divider'; readonly id: string }
  | { readonly type: 'notice'; readonly id: string; readonly title: LocalizedDashboardText; readonly body: LocalizedDashboardText; readonly tone?: 'info' | 'warning' | 'success' }
  | { readonly type: 'extension'; readonly id: string; readonly extension: string; readonly props?: JsonValue }

export type FieldInitializer = (context: {
  readonly model: string
  readonly path: string
  readonly locale: string | undefined
  readonly actor: { readonly type: 'user' | 'system' | 'integration' | 'unknown'; readonly id: string | null }
}) => JsonValue | undefined

export interface FieldBase<TType extends string = string> {
  readonly name: string
  readonly type: TType
  readonly label?: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly placeholder?: LocalizedDashboardText
  readonly pattern?: string
  readonly prefix?: LocalizedDashboardText
  readonly suffix?: LocalizedDashboardText
  readonly nullable?: boolean
  readonly required?: boolean | FieldRequirement
  readonly inverse?: string
  readonly assignment?: 'non-overlapping'
  readonly filter?: RelationshipFilter
  /** Zod 4 rules for a supplied value. Requiredness is controlled separately by `required`. */
  readonly validate?: import('./validation.js').FieldValidation<TType>
  readonly localized?: boolean
  readonly defaultValue?: TType extends 'computed' | 'generated' | 'array' | 'blocks' ? never : JsonValue | FieldInitializer
  readonly access?: { readonly write: { readonly operations: readonly string[] } }
  readonly immutable?: TType extends 'computed' | 'generated' ? never : boolean
  /** Copies an unset value from a sibling field at create time; dynamic expressions are not evaluated. */
  readonly defaultFrom?: string
  readonly index?: TType extends 'measurement' | 'text' | 'textarea' | 'email' | 'telephone' | 'url' | 'slug' | 'identifier' | 'color' | 'icon' | 'code' | 'markdown' | 'link' | 'externalReference' | 'number' | 'integer' | 'percentage' | 'slider' | 'rating' | 'bigInteger' | 'decimal' | 'checkbox' | 'select' | 'radioGroup' | 'segmentedControl' | 'buttonGroup' | 'cardSelect' | 'alignment' | 'country' | 'language' | 'locale' | 'currency' | 'timezone' | 'date' | 'datetime' | 'time' | 'duration' | 'generated' ? boolean : never
  readonly unique?: TType extends 'group' | 'array' | 'blocks' ? never : boolean
  /** Excludes values from activity diffs and revision detail responses while preserving them in working content. */
  readonly trackChanges?: boolean
  readonly encrypted?: boolean
  /** Redact working values from diagnostics and secondary projections. Does not encrypt storage. */
  readonly sensitive?: TType extends 'identifier' | 'computed' | 'generated' | 'group' | 'array' | 'blocks' | 'table' | 'relationship' | 'polymorphicRelationship' | 'assetUsage' | 'richText' | 'link' | 'userReference' ? never : boolean
  /** Dashboard field presentation. A model's opt-in localized publication policy also respects conditions for localized completeness. */
  readonly admin?: FieldAdminConfig
  /** Explicit Content API exposure. Missing configuration denies public access. */
  readonly content?: ContentFieldAccess
}

export interface TextField extends FieldBase<'text' | 'textarea'> {
  readonly trim?: boolean
  readonly case?: 'upper' | 'lower' | 'preserve'
  readonly unicode?: 'NFC' | 'NFD' | 'NFKC' | 'NFKD'
  readonly normalize?: (value: string) => string
  readonly minLength?: number
  readonly maxLength?: number
  readonly minRows?: number
  readonly maxRows?: number
}

export interface IdentifierField extends Omit<FieldBase<'identifier'>, 'localized' | 'unique' | 'required' | 'defaultValue'> {
  readonly from: string
  /** Former root field name used to recover Dashboard view and column preferences. */
  readonly previousName?: string
  readonly localized?: never
  readonly unique?: never
  readonly required?: never
  readonly defaultValue?: never
}
export interface EmailField extends FieldBase<'email'> { readonly minLength?: number; readonly maxLength?: number }
export type TelephoneField = FieldBase<'telephone'> & import('./telephone.js').TelephoneOptions & {
  readonly minLength?: number
  readonly maxLength?: number
  readonly admin?: FieldAdminConfig & import('./telephone.js').TelephonePresentation
}
export interface URLField extends FieldBase<'url'> { readonly minLength?: number; readonly maxLength?: number }
export interface SlugField extends FieldBase<'slug'> {
  readonly source: string
  readonly minLength?: number
  readonly maxLength?: number
}
export interface ColorField extends FieldBase<'color'> {
  readonly alpha?: boolean
  readonly palette?: readonly string[]
}
export interface IconField extends FieldBase<'icon'> {}
export interface CodeField extends FieldBase<'code'> { readonly language?: 'javascript' | 'json' | 'text' }
export interface MarkdownField extends FieldBase<'markdown'> {}

export interface NumberField extends FieldBase<'number'> {
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly precision?: number
}

export interface IntegerField extends FieldBase<'integer'> { readonly min?: number; readonly max?: number; readonly step?: number }
export interface PercentageField extends FieldBase<'percentage'> { readonly min?: number; readonly max?: number; readonly step?: number; readonly precision?: number }
export interface SliderField extends FieldBase<'slider'> { readonly min: number; readonly max: number; readonly step?: number }
export interface RatingField extends FieldBase<'rating'> { readonly max?: number }

export interface CheckboxField extends FieldBase<'checkbox'> {}

export interface SelectOption {
  readonly label: LocalizedDashboardText
  readonly value: string
}

export interface DynamicOptionsSource {
  /** Sibling field name; its scalar value selects one bounded configured option list. */
  readonly field: string
  readonly choices: Readonly<Record<string, readonly SelectOption[]>>
}

interface ChoiceSource {
  readonly resolveOptions?: import('./validation.js').OptionSource
  readonly dependsOn?: readonly string[]
  readonly options?: readonly SelectOption[]
  readonly optionsFrom?: DynamicOptionsSource
}

export interface SelectField extends FieldBase<'select'>, ChoiceSource {}
export interface RadioGroupField extends FieldBase<'radioGroup'>, ChoiceSource {}
export interface SegmentedControlField extends FieldBase<'segmentedControl'>, ChoiceSource {}
export interface ButtonGroupField extends FieldBase<'buttonGroup'>, ChoiceSource {}
export interface CardSelectField extends FieldBase<'cardSelect'>, ChoiceSource {}
export interface MultiSelectField extends FieldBase<'multiSelect' | 'checkboxGroup'>, ChoiceSource { readonly minSelections?: number; readonly maxSelections?: number }
export type OptionField = RadioGroupField | SegmentedControlField | ButtonGroupField | CardSelectField
export type CheckboxGroupField = MultiSelectField & { readonly type: 'checkboxGroup' }
export interface AlignmentField extends FieldBase<'alignment'> {}

export interface PrimitiveListField extends FieldBase<'primitiveList'> {
  readonly itemType: 'string' | 'number' | 'boolean'
  readonly minItems?: number
  readonly maxItems?: number
  readonly uniqueItems?: boolean
}
export interface TagsField extends FieldBase<'tags'> { readonly minItems?: number; readonly maxItems?: number }
export interface DictionaryField extends FieldBase<'dictionary'> { readonly valueType: 'string' | 'number' | 'boolean' }
export interface CountryField extends FieldBase<'country'> {}
export interface LanguageField extends FieldBase<'language'> {}
export interface LocaleField extends FieldBase<'locale'> {}
export interface CurrencyField extends FieldBase<'currency'> {}
export interface TimezoneField extends FieldBase<'timezone'> {}
export interface TimeField extends FieldBase<'time'> {}
export interface MeasurementField extends FieldBase<'measurement'> {
  readonly unit: import('./unit-conversion.js').Unit
  readonly units?: readonly import('./unit-conversion.js').Unit[]
  readonly precision?: number
  readonly min?: number
  readonly max?: number
}

export interface DurationField extends FieldBase<'duration'> { readonly min?: number; readonly max?: number; readonly unit?: 'seconds' | 'minutes' | 'hours' }
export interface DateRangeField extends FieldBase<'dateRange'> {}
export interface DateTimeRangeField extends FieldBase<'dateTimeRange'> {}
export interface TimeRangeField extends FieldBase<'timeRange'> {}
export interface GeolocationField extends FieldBase<'geolocation'> {}
export interface AddressField extends FieldBase<'address'> {}
export type ExactRoundingMode = import('./exact-number.js').DecimalRoundingMode
export interface BigIntegerField extends FieldBase<'bigInteger'> { readonly precision?: number; readonly minValue?: string; readonly maxValue?: string }
export interface DecimalField extends FieldBase<'decimal'> {
  readonly precision?: number
  readonly scale?: number
  readonly roundingMode?: ExactRoundingMode
  readonly minValue?: string
  readonly maxValue?: string
}
export interface MoneyField extends FieldBase<'money'> {
  readonly precision?: number
  readonly scale?: number
  readonly roundingMode?: ExactRoundingMode
  readonly currencies?: readonly string[]
}
export interface NumberRangeField extends FieldBase<'numberRange'> { readonly min?: number; readonly max?: number }
export interface DecimalRangeField extends FieldBase<'decimalRange'> {
  readonly precision?: number
  readonly scale?: number
  readonly roundingMode?: ExactRoundingMode
  readonly minValue?: string
  readonly maxValue?: string
}

export interface DateField extends FieldBase<'date' | 'datetime'> {}

export type LinkKind = 'internal' | 'external' | 'media' | 'email' | 'telephone' | 'anchor'
export interface LinkField extends FieldBase<'link'> {
  readonly types?: readonly LinkKind[]
  readonly models?: readonly string[]
}

export interface JSONField extends FieldBase<'json'> {}

/** Normalized, non-destructive crop and focal-point metadata for an image, video or poster. */
export interface AssetUsageField extends FieldBase<'assetUsage'> {
  readonly usage?: import('./media-presets.js').MediaPolicy
  readonly relationTo: string
}

export interface MediaFramingField extends FieldBase<'mediaFraming'> {}

export interface RichTextConstraints {
  readonly minLength?: number
  readonly maxLength?: number
  readonly minWords?: number
  readonly maxWords?: number
  readonly allowedNodes?: readonly string[]
  readonly allowedMarks?: readonly string[]
  readonly headingLevels?: readonly (1 | 2 | 3 | 4 | 5 | 6)[]
  readonly linkProtocols?: readonly ('https' | 'http' | 'mailto' | 'tel' | 'cms' | 'relative')[]
}
export interface RichTextField extends FieldBase<'richText'>, RichTextConstraints {
  readonly editor?: {
    /** Add registered module features to the default rich-text toolset. */
    readonly features?: readonly string[]
    /** Disable selected built-in features for this field. */
    readonly exclude?: readonly ('table' | 'taskList')[]
  }
}

export interface GroupField extends FieldBase<'group'> {
  readonly fields: readonly Field[]
}

export interface ArrayField extends FieldBase<'array'> {
  readonly uniqueBy?: string | readonly string[]
  readonly fields: readonly Field[]
  readonly minRows?: number
  readonly maxRows?: number
}

export interface Block {
  readonly id: string
  readonly label?: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly icon?: BlockIcon
  /** Explicit, unconditional scalar fields used to identify an item in the editor. */
  readonly summary?: readonly string[]
  readonly fields: readonly Field[]
}

export interface BlocksField extends FieldBase<'blocks'> {
  readonly blocks: readonly (Block | string)[]
  readonly minRows?: number
  readonly maxRows?: number
}

export interface RelationshipField extends FieldBase<'relationship'> {
  readonly relationTo: string
  readonly hasMany?: boolean
  /** Allows a stable logical ID to remain stored when the independently owned target is unavailable. Defaults to false. */
  readonly weak?: boolean
  readonly inverse?: string
  readonly assignment?: 'non-overlapping'
  readonly filter?: RelationshipFilter
}

export interface RelationshipFilter {
  /** Root scalar field on the target model to match. */
  readonly targetField: string
  /** Same-scope scalar sibling on the source model. */
  readonly sourceField: string
}

/** A native identity reference when relationTo is omitted, or a legacy content relationship when supplied. */
export interface UserReferenceField extends FieldBase<'userReference'> {
  readonly relationTo?: string
  readonly hasMany?: boolean
  readonly weak?: boolean
  readonly inverse?: string
  readonly assignment?: 'non-overlapping'
  readonly filter?: RelationshipFilter
}

/** A relationship whose target model is selected per value; targets are still checked by the Operations Engine. */
export interface PolymorphicRelationshipField extends FieldBase<'polymorphicRelationship'> {
  readonly targets: readonly string[]
  readonly hasMany?: boolean
}

/** A bounded JSON tagged union. Each alternative has one primitive runtime type. */
export interface UnionField extends FieldBase<'union'> {
  readonly variants: readonly { readonly id: string; readonly label: LocalizedDashboardText; readonly valueType: 'string' | 'number' | 'boolean' }[]
}

/** An outbound HTTP(S) link; it never creates an internal document relationship. */
export interface ExternalReferenceField extends FieldBase<'externalReference'> {
  readonly allowedHosts?: readonly string[]
}

export type ComputationResultType = 'string' | 'number' | 'bigInteger' | 'decimal' | 'boolean' | 'date' | 'datetime' | 'money' | 'json'
export type ComputationExpression =
  | { readonly op: 'field'; readonly path: string }
  | { readonly op: 'literal'; readonly value: string | number | boolean | null; readonly valueType: Exclude<ComputationResultType, 'json' | 'money'> }
  | { readonly op: 'concat' | 'coalesce'; readonly values: readonly ComputationExpression[] }
  | { readonly op: 'add' | 'subtract' | 'multiply' | 'divide'; readonly left: ComputationExpression; readonly right: ComputationExpression }
  | { readonly op: 'equal' | 'notEqual' | 'lessThan' | 'lessThanOrEqual' | 'greaterThan' | 'greaterThanOrEqual'; readonly left: ComputationExpression; readonly right: ComputationExpression }
  | { readonly op: 'and' | 'or'; readonly values: readonly ComputationExpression[] }
  | { readonly op: 'not'; readonly value: ComputationExpression }
  | { readonly op: 'if'; readonly condition: ComputationExpression; readonly then: ComputationExpression; readonly else: ComputationExpression }
  | { readonly op: 'lookup'; readonly relation: string; readonly field: string }
  | { readonly op: 'aggregate'; readonly relation: string; readonly field?: string; readonly operation: 'count' | 'sum' | 'average' | 'min' | 'max' }

/** A declarative expression; interpreted by the bounded Operations Engine, never evaluated as code. */
export interface ComputedField extends FieldBase<'computed' | 'generated'> {
  readonly resultType: ComputationResultType
  readonly expression: ComputationExpression
  readonly precision?: number
  readonly scale?: number
  readonly roundingMode?: ExactRoundingMode
}

export type TableColumnField = TextField | NumberField | CheckboxField | SelectField | DateField | LinkField
export type TableColumnType = 'text' | 'textarea' | 'number' | 'checkbox' | 'select' | 'date' | 'datetime' | 'link'

export interface TableField extends FieldBase<'table'> {
  /** Omit columns to let editors manage a safe, serializable scalar schema. */
  readonly columns?: readonly TableColumnField[]
  readonly maxColumns?: number
  readonly maxRows?: number
  readonly allowedColumnTypes?: readonly TableColumnType[]
}

export interface CustomField extends FieldBase {
  readonly type: string
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly precision?: number
  readonly scale?: number
  readonly roundingMode?: ExactRoundingMode
  readonly minValue?: string
  readonly maxValue?: string
  readonly minLength?: number
  readonly maxLength?: number
  readonly minRows?: number
  readonly maxRows?: number
  readonly source?: string
  readonly alpha?: boolean
  readonly palette?: readonly string[]
  readonly language?: 'javascript' | 'json' | 'text'
  readonly minSelections?: number
  readonly maxSelections?: number
  readonly options?: readonly SelectOption[]
  readonly optionsFrom?: DynamicOptionsSource
  readonly itemType?: 'string' | 'number' | 'boolean'
  readonly valueType?: 'string' | 'number' | 'boolean'
  readonly minItems?: number
  readonly maxItems?: number
  readonly uniqueItems?: boolean
  readonly unit?: 'seconds' | 'minutes' | 'hours'
  readonly currencies?: readonly string[]
  readonly fields?: readonly Field[]
  readonly blocks?: readonly (Block | string)[]
  readonly relationTo?: string
  readonly targets?: readonly string[]
  readonly prefix?: LocalizedDashboardText
  readonly suffix?: LocalizedDashboardText
  readonly hasMany?: boolean
  readonly inverse?: string
  readonly assignment?: 'non-overlapping'
  readonly filter?: RelationshipFilter
  readonly variants?: UnionField['variants']
  readonly allowedHosts?: ExternalReferenceField['allowedHosts']
  readonly resultType?: ComputationResultType
  readonly expression?: ComputationExpression
}

export type Field =
  | TextField
  | IdentifierField
  | EmailField
  | TelephoneField
  | URLField
  | SlugField
  | ColorField
  | IconField
  | CodeField
  | MarkdownField
  | NumberField
  | IntegerField
  | PercentageField
  | SliderField
  | RatingField
  | CheckboxField
  | SelectField
  | RadioGroupField
  | SegmentedControlField
  | ButtonGroupField
  | CardSelectField
  | MultiSelectField
  | AlignmentField
  | PrimitiveListField
  | TagsField
  | DictionaryField
  | CountryField
  | LanguageField
  | LocaleField
  | CurrencyField
  | TimezoneField
  | TimeField
  | MeasurementField
  | DurationField
  | DateRangeField
  | DateTimeRangeField
  | TimeRangeField
  | GeolocationField
  | AddressField
  | BigIntegerField
  | DecimalField
  | MoneyField
  | NumberRangeField
  | DecimalRangeField
  | DateField
  | JSONField
  | LinkField
  | MediaFramingField
  | AssetUsageField
  | RichTextField
  | GroupField
  | ArrayField
  | BlocksField
  | RelationshipField
  | TableField
  | UserReferenceField
  | PolymorphicRelationshipField
  | UnionField
  | ExternalReferenceField
  | ComputedField
  | CustomField

export interface ModelIndex {
  readonly fields: readonly string[]
  readonly unique?: boolean
  readonly where?: { readonly field: string; readonly exists: boolean }
}

export interface BaseModel {
  readonly technical?: boolean
  readonly inheritDefaults?: boolean
  /** Expose this model in Presentation. Defaults are resolved from Config.defaults.presentation. */
  readonly presentation?: boolean
  /** Only listed modules may contribute additive fields. The model owner manages their storage. */
  readonly allowExtensions?: readonly string[]
  readonly encrypted?: boolean
  readonly tableName?: string
  readonly indexes?: readonly ModelIndex[]
  /** Reviewed migration directory relative to the App migration root or package-local file URL. */
  readonly migrations?: string | URL
  readonly id: string
  /** TypeID prefix for newly created documents. Defaults to the model ID in snake_case. */
  readonly idPrefix?: string
  /** Optional native record conditions. Omit a rule to retain unrestricted model grants. */
  readonly access?: import("../../../modules/auth/record-access.js").ModelRecordAccess
  readonly search?: import("../../../modules/content/search.js").ModelSearch | false
  readonly fields: readonly Field[]
  /** Zod 4 cross-field rules for the current model data. Keep requiredness on fields. */
  readonly validate?: import('./validation.js').ModelValidation
  readonly localization?: LocalizationMode
  readonly localized?: boolean
  readonly system?: { readonly createdAt?: boolean; readonly updatedAt?: boolean; readonly createdBy?: boolean; readonly updatedBy?: boolean }
  readonly retention?: import('./defaults.js').ModelRetention
  readonly hierarchy?: true
  /** Enables native runtime-managed ordering for this collection. Ordering sources and ranking scopes are configured in the Dashboard. */
  readonly orderable?: true
  readonly path?: { readonly mode: 'slug' | 'path' }
  /** Configure draft editing and historical snapshots independently. */
  readonly lifecycle?: import('./lifecycle.js').Lifecycle
  readonly publicationCompleteness?: PublicationCompleteness
  readonly label?: LocalizedDashboardText
  /** Optional editorial labels used by Dashboard. Provide both forms when natural-language actions need a singular name. */
  readonly labels?: { readonly singular: LocalizedDashboardText; readonly plural: LocalizedDashboardText }
  readonly description?: LocalizedDashboardText
  /** Dashboard-only presentation metadata; it never changes persisted or public content. */
  readonly admin?: ModelAdminConfig
  /** Enables public Content API reads; public fields must still opt in individually. */
  readonly content?: { readonly public: boolean }
}

export interface UploadOptions {
  /** Permitted managed storage purposes. An empty list disables new uploads. */
  readonly destinations?: readonly string[]
  readonly mimeTypes?: readonly string[]
  readonly maxSizeBytes?: number
}

export interface Collection extends BaseModel {
  /** @deprecated Use orderable and runtime-managed rankings. Retained for migration compatibility. */
  readonly manualOrderField?: string
  readonly singleton?: false
  /** Enables file upload and delivery for this collection. */
  readonly upload?: boolean | UploadOptions
}

export interface Singleton extends BaseModel {
  readonly singleton: true
}

export type Model = Collection | Singleton

export interface ModelAddition extends ModelExtension {
  readonly kind: 'model'
}

export interface ModelExtension {
  readonly kind?: 'model'
  readonly model: string
  readonly fields: readonly Field[]
}

export type LogicalDataType = 'string' | 'number' | 'bigInteger' | 'decimal' | 'boolean' | 'date' | 'datetime' | 'json' | 'richText' | 'group' | 'array' | 'blocks' | 'relationship'

export interface RichTextFeatureDefinition {
  /** The feature adds no references beyond standard child nodes and marks. */
  readonly referenceFree?: true
  readonly name: string
  readonly extensions: readonly import('@tiptap/core').AnyExtension[]
  /** Explicit public node and mark types and their permitted scalar attributes. */
  readonly publicContent?: {
    readonly nodes?: Readonly<Record<string, readonly string[]>>
    readonly marks?: Readonly<Record<string, readonly string[]>>
  }
  readonly slashCommands?: readonly {
    readonly title: string
    readonly group: string
    /** Registered module message keys. The literal title and group remain fallbacks. */
    readonly messages?: { readonly title: `modules.${string}`; readonly group?: `modules.${string}` }
    readonly keywords?: readonly string[]
    readonly command: (editor: import('@tiptap/core').Editor) => void
  }[]
}

export interface FieldTypeDefinition {
  /** Opts a reference-free scalar string type into explicit model search configuration. */
  readonly searchText?: true
  /** Declare that a custom field stores no content references. */
  readonly referenceFree?: true
  readonly type: string
  readonly dataType: LogicalDataType
  readonly allowedProperties?: readonly string[]
  readonly validate?: (field: Field) => void
  /** Validate a normalized value after the core data-type checks. Return a module translation on failure. */
  readonly validateValue?: (value: JsonValue, context: FieldValueValidationContext) => OperationMessage | undefined
}

export interface FieldValueValidationContext {
  readonly field: import('./schema.js').CompiledField
  readonly path: string
}

export interface SearchableFieldContribution {
  readonly model: string
  readonly fields: readonly string[]
}

export interface QualityRuleContext {
  readonly model: string
  readonly documentId: string
  readonly stage: 'draft' | 'published'
  readonly scope: 'shared' | 'localized'
  readonly locale?: string
  readonly data: Readonly<Record<string, JsonValue>>
}

export interface QualityFinding {
  readonly field: string
  /** Human-readable fallback retained for consumers that do not load module resources. */
  readonly message: string
  readonly presentation: OperationMessage
}

export interface QualityRule {
  /** Stable identifier unique within the registering module. */
  readonly id: string
  /** Advisory checks only. Publication blockers remain part of authoritative validation. */
  readonly evaluate: (context: QualityRuleContext) => readonly QualityFinding[]
}

export interface Module {
  /** Reviewed migration directory relative to the App migration root or package-local file URL. */
  readonly migrations?: string | URL
  readonly name: string
  readonly title?: string
  readonly description?: string
  readonly version?: string
  readonly author?: string
  readonly license?: string
  /** @internal Callable module definitions only. */
  readonly enabled?: boolean
  /** @internal Type-only marker for a missing configuration call. */
  readonly __requiresConfiguration?: never
  /** Parsed, immutable app-local options on normalized definitions. */
  readonly options?: Readonly<Record<string, unknown>>
  /** Private service factories. Keys are local to the owning module. */
  readonly services?: Readonly<Record<string, (context: ModuleServiceContext) => unknown>>
  /** Factory for the explicit public module API. */
  readonly api?: (context: ModuleServiceContext & { readonly services: Readonly<Record<string, unknown>> }) => object
  readonly modules?: { readonly required?: readonly string[]; readonly optional?: readonly string[] }
  /**
   * Per-application initialization for module-owned resources. The returned disposer runs once during shutdown,
   * after in-flight application work drains, in reverse dependency order. Keep module services in this module's
   * closure and use the App passed to operations instead of registering them in a global container.
   */
  readonly setup?: (context: ModuleSetupContext) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>
  readonly events?: readonly import('../application/instance.js').AppEvent<unknown>[]
  /** Per-app synchronous event subscriptions. Return a disposer when the module owns listener resources. */
  readonly subscriptions?: readonly ((app: import('../application/instance.js').App) => void | (() => void))[]
  readonly models?: readonly Model[]
  readonly inheritDefaults?: boolean
  readonly fields?: readonly FieldTypeDefinition[]
  readonly blocks?: readonly Block[]
  readonly richTextFeatures?: readonly RichTextFeatureDefinition[]
  readonly extensionPoints?: import('./module-extensions.js').ExtensionPoints
  readonly additions?: readonly import('./module-extensions.js').ModuleAddition[]
  readonly contributions?: Readonly<Record<string, readonly unknown[]>>
  readonly extensions?: readonly ModelExtension[]
  readonly dashboardTranslations?: Readonly<Record<string, TranslationMessages>>
  readonly searchableFields?: readonly SearchableFieldContribution[]
  readonly qualityRules?: readonly QualityRule[]
  /**
   * Capabilities owned by this module. The runtime validates these alongside Framework permissions and exposes
   * the resulting canonical registry to trusted server integrations. Registration never grants a capability.
   */
  readonly permissions?: Readonly<Record<string, LocalizedDashboardText>>
  /** Notification types contributed by this native module. */
  readonly notificationOverrides?: readonly import('../../../modules/notifications/overrides.js').EmailOverride[]
  readonly notificationChannels?: readonly import('../../../modules/notifications/channel-types.js').ChannelDefinition[]
  readonly notifications?: readonly NotificationDefinition[]
  readonly hooks?: readonly OperationHookRegistration[]
  /** Trusted server-side background handlers contributed by this module. */
  readonly workflows?: readonly import('../../../modules/workflows/contracts.js').AnyWorkflow[]
  readonly jobs?: readonly JobDefinition<any>[]
  /** Named application operations executed only through `app.api.execute()`. */
  readonly operations?: readonly import('../application/instance.js').Operation<any, any>[]
  /** Configuration for the optional native Redirects module (module id must be `redirects`). */
  readonly redirects?: RedirectsConfiguration
  /** @internal Native transfer lifecycle registration. */
  readonly initializeImportExport?: import("../../../modules/content-transfer/contracts.js").InitializeImportExport
}

export interface ModuleResolver<Peers extends object = object> {
  get<K extends Extract<keyof Peers, string>>(id: K): Peers[K]
  has<K extends Extract<keyof Peers, string>>(id: K): boolean
  optional<K extends Extract<keyof Peers, string>>(id: K): Peers[K] | undefined
  optional<K extends Extract<keyof Peers, string>, Result>(id: K, callback: (api: Peers[K]) => Result): Result | undefined
}

export const Module: typeof authorModule = authorModule

export interface ModuleServiceContext<Options = unknown, Peers extends object = Record<string, unknown>> {
  readonly options: Options
  readonly modules: ModuleResolver<Peers>
  readonly app: Omit<import('../application/instance.js').App, 'modules' | 'close' | 'processJobs' | 'processOutbox' | 'jobs'> & {
    readonly modules: ModuleResolver<Peers>
    readonly jobs: Omit<import('../application/instance.js').App['jobs'], 'processBatch'>
  }
  readonly signal: AbortSignal
  onDispose(dispose: () => void | Promise<void>): void
}

export interface ModuleSetupContext extends ModuleServiceContext {
  readonly services: Readonly<Record<string, unknown>>
  readonly app: import('../application/instance.js').App
  /** Aborted as shutdown begins so module-owned background work can stop before its disposer runs. */
  readonly signal: AbortSignal
}

/** A stable, server-enforced capability contributed by Framework or a registered module. */
export interface PermissionDefinition {
  /** Stable machine identity in `resource:action` form. */
  readonly id: string
  /** Stable resource identity used for grouping and future resource-level checks. */
  readonly resource: string
  /** Operation or capability within the resource. */
  readonly action: string
  /** Human-readable label shown by access-management interfaces. */
  readonly label: LocalizedDashboardText
  /** Stable presentation group, for example `content`, `system`, or a module identifier. */
  readonly group: string
  /** Marks capabilities whose assignment is protected by the owning system. */
  readonly protected?: boolean
}

export type OperationName = 'create' | 'update' | 'delete'
export type LifecycleOperation = 'publish' | 'unpublish' | 'discardDraft' | 'restoreRevision'
export interface PublicContentChange {
  readonly model: string
  readonly id: string
  readonly operation: LifecycleOperation | 'delete'
  readonly locales: readonly string[]
  readonly sharedChanged: boolean
  readonly occurredAt: string
}
export type PublicContentChangeHook = (event: PublicContentChange, services: { readonly app?: import('../application/instance.js').App; readonly email: import("../providers/email/index.js").EmailService }) => void | Promise<void>
export interface OperationHookContext {
  /** The application instance owning this operation. */
  readonly app?: import('../application/instance.js').App
  /** Shared server-side Email Service, available to registered modules from trusted operation hooks. */
  readonly email: import("../providers/email/index.js").EmailService
  readonly operation: OperationName
  readonly model: string
  readonly id?: string
  readonly locale?: string
  /** Current server execution identity. Never provided by a client payload. */
  readonly actor?: Readonly<{ type: 'user' | 'integration' | 'system' | 'unknown'; id?: string | null }> | undefined
  readonly data: Readonly<Record<string, JsonValue>>
  readonly metadata?: Readonly<Record<string, JsonValue>>
  /** Present on before and after hooks while the operation's database transaction is active. */
  readonly transaction?: import("../database/types.js").DatabaseTransaction
  /** Transaction-bound durable job registration, available to trusted lifecycle hooks. */
  readonly jobs?: import("../../../modules/jobs/jobs.js").JobTransactionAPI
}
export type OperationHook = (context: OperationHookContext) => void | Readonly<Record<string, JsonValue>> | Promise<void | Readonly<Record<string, JsonValue>>>
export interface OperationHookRegistration {
  readonly model: string
  readonly beforeCreate?: OperationHook
  readonly afterCreate?: OperationHook
  readonly beforeUpdate?: OperationHook
  readonly afterUpdate?: OperationHook
  readonly beforeDelete?: OperationHook
  readonly afterDelete?: OperationHook
  readonly onPublicContentChange?: PublicContentChangeHook
}

export type PublicationCompleteness = 'all-locales' | 'started-locales'
export interface LocaleMetadata {
  readonly label?: string
  readonly flag?: string
}

export interface AppDefinition {
  readonly extensions?: readonly (ModelAddition | import('./module-extensions.js').ModuleAddition)[]
  readonly defaults?: { readonly models?: import('./defaults.js').ModelDefaults; readonly model?: import('./defaults.js').LegacyModelDefaults; readonly presentation?: boolean }
  /** Enables and configures the cross-origin frontend Presentation integration. */
  readonly presentation?: {
    readonly url: string
    readonly secret: string | readonly [current: string, previous: string]
    readonly share?: { readonly ttl?: `${number}${'s' | 'm' | 'h' | 'd'}` }
    readonly breakpoints?: readonly number[]
  }
  readonly encryption?: import('../encryption.js').EncryptionConfig
  readonly inactiveModules?: readonly Module[]
  readonly providers?: {
    /** Optional worker transport. Never started by a web host or configuration inspection. */
    readonly queue?: {
      start(jobs: Pick<import("../../../modules/jobs/jobs.js").JobsAPI, 'processBatch'>): Promise<{ close(): Promise<void> }>
    }
    readonly cache?: import("../providers/cache/coordinator.js").CacheProvider
    readonly email?: import("../providers/email/index.js").EmailConfig | import("../providers/email/index.js").EmailAdapter
    /** Named storage instances. `media` defaults to LocalStorage at the application composition boundary. */
    readonly storage?: Readonly<Record<string, import("../providers/storage/types.js").StorageAdapter>>
    readonly translation?: import("../../../modules/localization/translation.js").TranslationProvider
    /** Optional external transfer transport. Native Upload remains active when omitted. */
    readonly upload?: import("../../../modules/media/upload-transport.js").UploadTransport
  }
  readonly media?: {
    /** Explicit server-side rendition processor. Browser processing remains the default. */
    readonly serverProcessor?: import("../../../modules/media/processor.js").ServerMediaProcessor
  }
  readonly dashboard?: { readonly i18n?: DashboardI18nConfig }
  /** Optional Field Engine schema for application-owned native user profile values stored in the IAM profile object. */
  readonly accessManagement?: { readonly userFields?: readonly Field[] }
  readonly models: readonly Model[]
  readonly modules?: readonly Module[]
  /** Optional, one-time developer initialization input. Persisted project state always takes precedence. */
  readonly initialization?: {
    readonly projectName?: string
    readonly locale?: { readonly code: string; readonly label?: string; readonly direction?: 'ltr' | 'rtl'; readonly flag?: string }
  }
  /** Optional advisory translation-review baseline locale; it must be registered before review is available. */
  readonly translationDrift?: { readonly sourceLocale: string }
  /**
   * @deprecated Compatibility input for one-time backfill of installations created before the runtime locale registry.
   * This is never synchronized after the database has been initialized.
   */
  readonly localization?: {
    readonly locales: readonly string[]
    readonly defaultLocale: string
    readonly localeMetadata?: Readonly<Record<string, LocaleMetadata>>
    /** @deprecated Set this through AppDefinition.translationDrift instead. */
    readonly translationDrift?: { readonly sourceLocale: string }
  }
  readonly database?: import("../database/types.js").DatabaseAdapterConfig
  readonly pagination?: import("@aonida/sdk/contracts").PaginationConfig
  readonly contentAPI?: Omit<ContentAPIOptions, 'pagination'>
  /** Translation policy and limits. Select the adapter through providers.translation. */
  readonly translation?: import("../../../modules/localization/translation.js").TranslationConfig
  /** Structured operational log. The application never logs secrets, documents or connection strings. */
  readonly logger?: import("../logging.js").Logger
  /** Optional asynchronous export of sanitized operational events, bounded per app. */
  readonly telemetry?: import("../telemetry.js").TelemetrySink
}

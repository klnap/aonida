import type { ContentMediaField } from '@aonida/sdk/contracts'
import type { JsonValue } from '@aonida/sdk/contracts'
import type { DashboardI18nConfig, LocalizedDashboardText, TranslationMessages } from './i18n.js'
import type { OperationMessage } from './errors.js'

export type LocalizationMode = 'none' | 'field' | 'document'

export type { JsonValue } from '@aonida/sdk/contracts'


export interface FieldAdminConfig {
  /** Three-letter display currency for number fields. Values stay in the configured currency units. */
  readonly currency?: string
  /** Set to false to exclude this field from provider translation. Shared, unique and slug fields are always excluded. */
  readonly translate?: false
  /** Stable display order among sibling fields. Ties retain schema declaration order. */
  readonly order?: number
  /** Presentation-only section shared by sibling fields with the same id. */
  readonly section?: {
    readonly id: string
    readonly label: LocalizedDashboardText
    readonly description?: LocalizedDashboardText
  }
  readonly conditionDescription?: LocalizedDashboardText
  readonly condition?: {
    /** A root field name, a path relative to this field's group, or `$root.<path>`. */
    readonly field: string
    readonly equals?: JsonValue
    readonly notEquals?: JsonValue
    readonly in?: readonly JsonValue[]
    readonly notIn?: readonly JsonValue[]
  }
}

/** Built-in semantic icon choices for block presentation. */
export type BlockIcon = 'text' | 'media' | 'quote' | 'code' | 'link' | 'document'

export interface AdminTabConfig {
  readonly id: string
  readonly label: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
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
  /** Place configured root fields in tabs. Unassigned fields remain together in a General tab. */
  readonly tabs?: readonly AdminTabConfig[]
  /** Presentation of the identity column and optional scalar or asset columns. */
  readonly columns?: readonly CollectionColumnConfig[]
}

export interface FieldBase<TType extends string = string> {
  readonly name: string
  readonly type: TType
  readonly label?: LocalizedDashboardText
  readonly description?: LocalizedDashboardText
  readonly required?: boolean
  readonly localized?: boolean
  readonly defaultValue?: JsonValue
  readonly unique?: boolean
  /** Excludes values from activity diffs and revision detail responses while preserving them in working content. */
  readonly trackChanges?: boolean
  /** Dashboard field presentation. A model's opt-in localized publication policy also respects conditions for localized completeness. */
  readonly admin?: FieldAdminConfig
  /** Explicit Content API exposure. Missing configuration denies public access. */
  readonly content?: ContentFieldAccess
}

export type ContentFilterOperator = 'equals' | 'notEquals' | 'in' | 'contains' | 'startsWith' | 'endsWith' |
  'gt' | 'gte' | 'lt' | 'lte' | 'exists'
export type { ContentMediaField } from '@aonida/sdk/contracts'
export interface ContentFieldAccess {
  readonly public: boolean
  readonly filter?: readonly ContentFilterOperator[]
  readonly sort?: boolean
  readonly search?: boolean
  /** Explicit media properties allowed for a public assetUsage field. */
  readonly media?: readonly ContentMediaField[]
}

export interface TextField extends FieldBase<'text' | 'textarea'> {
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

export interface NumberField extends FieldBase<'number'> {
  readonly min?: number
  readonly max?: number
}

export interface CheckboxField extends FieldBase<'checkbox'> {}

export interface SelectOption {
  readonly label: LocalizedDashboardText
  readonly value: string
}

export interface SelectField extends FieldBase<'select'> {
  readonly options: readonly SelectOption[]
}

export interface DateField extends FieldBase<'date' | 'datetime'> {}

export interface LinkField extends FieldBase<'link'> {}

export interface JSONField extends FieldBase<'json'> {}

/** Normalized, non-destructive crop and focal-point metadata for an image, video or poster. */
export interface AssetUsageField extends FieldBase<'assetUsage'> {
  readonly relationTo: string
}

export interface MediaFramingField extends FieldBase<'mediaFraming'> {}

export interface RichTextField extends FieldBase<'richText'> {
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
  readonly inverse?: string
  readonly assignment?: 'non-overlapping'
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
}

export type Field =
  | TextField
  | IdentifierField
  | NumberField
  | CheckboxField
  | SelectField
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
  | CustomField

/** Define a native structured table field. Omit columns for an editor-managed schema. */
export function table<T extends Omit<TableField, 'type'>>(options: T): T & { readonly type: 'table' } {
  return { ...options, type: 'table' }
}

export interface BaseModel {
  readonly id: string
  /** Optional native record conditions. Omit a rule to retain unrestricted model grants. */
  readonly access?: import('./record-access.js').ModelRecordAccess
  readonly search?: import('./search.js').ModelSearch | false
  readonly fields: readonly Field[]
  readonly localization?: LocalizationMode
  readonly hierarchy?: true
  /** Enables native runtime-managed ordering for this collection. Ordering sources and ranking scopes are configured in the Dashboard. */
  readonly orderable?: true
  readonly path?: { readonly mode: 'slug' | 'path' }
  /** Enables independent working and published states with immutable revision history. */
  readonly publishing?: boolean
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
  readonly storage?: string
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

export interface ModelExtension {
  readonly model: string
  readonly fields: readonly Field[]
}

export type LogicalDataType = 'string' | 'number' | 'boolean' | 'date' | 'datetime' | 'json' | 'richText' | 'group' | 'array' | 'blocks' | 'relationship'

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
  readonly id: string
  readonly dependencies?: readonly string[]
  readonly models?: readonly Model[]
  readonly fields?: readonly FieldTypeDefinition[]
  readonly blocks?: readonly Block[]
  readonly richTextFeatures?: readonly RichTextFeatureDefinition[]
  readonly extensions?: readonly ModelExtension[]
  readonly dashboardTranslations?: Readonly<Record<string, TranslationMessages>>
  readonly searchableFields?: readonly SearchableFieldContribution[]
  readonly qualityRules?: readonly QualityRule[]
  /**
   * Capabilities owned by this module. The runtime validates these alongside Core permissions and exposes
   * the resulting canonical registry to trusted server integrations. Registration never grants a capability.
   */
  readonly permissions?: readonly PermissionDefinition[]
  readonly hooks?: readonly OperationHookRegistration[]
  /** Trusted server-side background handlers contributed by this module. */
  readonly jobs?: readonly JobDefinition[]
  /** Configuration for the optional native Redirects module (module id must be `redirects`). */
  readonly redirects?: RedirectsConfiguration
}

export type RedirectPathOptions<TDocument extends Record<string, unknown> = Record<string, unknown>> =
  | { readonly path: string; readonly paths?: never; readonly getPath?: never; readonly localePrefixes?: Readonly<Record<string, string>> }
  | { readonly path?: never; readonly paths: Readonly<Record<string, string>>; readonly getPath?: never; readonly localePrefixes?: Readonly<Record<string, string>> }
  | { readonly path?: never; readonly paths?: never; readonly getPath: (context: { readonly document: TDocument; readonly locale?: string }) => string | null; readonly localePrefixes?: Readonly<Record<string, string>> }

export type RedirectModelPathOptions = RedirectPathOptions | { readonly scopes: Readonly<Record<string, RedirectPathOptions>> }

export interface RedirectsConfiguration {
  /** Model and singleton IDs mapped to explicit scope paths. Legacy direct path options use the `default` scope. */
  readonly paths?: Readonly<Record<string, RedirectModelPathOptions>>
  /** @deprecated Put prefixes on each scope's path options; retained for legacy default-scope mappings. */
  readonly localePrefixes?: Readonly<Record<string, string>>
}

/** A minimal runtime parser keeps job payload validation independent of a schema library. */
export interface JobInputSchema<Input> {
  parse(value: unknown): Input
}

export interface JobProgress {
  readonly percent?: number
  readonly phase?: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
}

export interface JobHandlerContext {
  readonly executionId: string
  readonly attempt: number
  readonly signal: AbortSignal
  /** Stable across automatic retries. Handlers should pass this to external systems that support idempotency. */
  readonly idempotencyKey: string
  readonly actor: { readonly type: 'user' | 'system'; readonly id?: string }
  reportProgress(progress: JobProgress): Promise<void>
}

export interface JobDefinition<Input = unknown, Result = JsonValue> {
  readonly name: string
  readonly input: JobInputSchema<Input>
  /** Optional result parser. Without it, the runtime still enforces JSON serialization and size bounds. */
  readonly result?: JobInputSchema<Result>
  readonly maxAttempts?: number
  /** Cooperative handler deadline. A timed-out handler is abandoned by the runner after its signal is aborted. */
  readonly timeoutMs?: number
  /** Opt a registered handler into administrator supplied schedule inputs. */
  readonly admin?: { readonly input?: boolean }
  /** Recheck a user actor's current authority immediately before execution. */
  readonly authorize?: (context: { readonly input: Input; readonly actor: { readonly type: 'user'; readonly id: string } }) => Promise<boolean>
  readonly run: (context: JobHandlerContext & { readonly input: Input }) => Promise<Result>
}

/** A stable, server-enforced capability contributed by Core or a registered module. */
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

/** A stable, server-enforced capability contributed by Core or a registered module. */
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
export type PublicContentChangeHook = (event: PublicContentChange, services: { readonly email: import('./email.js').EmailService }) => void | Promise<void>
export interface OperationHookContext {
  /** Shared server-side Email Service, available to registered modules from trusted operation hooks. */
  readonly email: import('./email.js').EmailService
  readonly operation: OperationName
  readonly model: string
  readonly id?: string
  readonly locale?: string
  readonly data: Readonly<Record<string, JsonValue>>
  readonly metadata?: Readonly<Record<string, JsonValue>>
  /** Present on before hooks while the operation's database transaction is active. */
  readonly transaction?: import('./database/types.js').DatabaseTransaction
  /** Transaction-bound durable job registration, available to trusted before hooks. */
  readonly jobs?: import('./jobs.js').JobTransactionAPI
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

export interface Config {
  /** One provider-independent email adapter used by authentication, modules, and trusted application code. */
  readonly email?: import('./email.js').EmailConfig | import('./email.js').EmailAdapter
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
    /** @deprecated Set this through Config.translationDrift instead. */
    readonly translationDrift?: { readonly sourceLocale: string }
  }
  readonly database?: import('./database/types.js').DatabaseAdapterConfig
  readonly storage?: readonly import('./storage/types.js').StorageAdapter[]
  readonly defaultStorage?: string
  /** Explicit optional server-side rendition processor; browser processing remains the default. */
  readonly serverMediaProcessor?: import('./media/server-processing.js').ServerMediaProcessor
  /** Optional external transfer transport. Native Upload remains active when omitted. */
  readonly uploadTransport?: import('./media/upload-transport.js').UploadTransport
  readonly contentAPI?: ContentAPIOptions
  /** Optional provider-neutral translation. Credentials belong to the adapter and never leave server code. */
  readonly translation?: import('./translation.js').TranslationConfig
  /** Structured operational log. The CMS never logs secrets, documents or connection strings. */
  readonly logger?: import('./logging.js').Logger
}

export interface ContentAPIOptions {
  /** Whether requests without a key may read explicitly public content. Defaults to true for existing public-content configurations. */
  readonly anonymous?: boolean
  /** At least 32 bytes of server-only entropy. Without it cursor pagination is unavailable. */
  readonly cursorSecret?: string
  /** Opt upload collections into delivery without making their documents publicly queryable. */
  readonly publicMediaCollections?: readonly string[]
  /**
   * Synchronous delivery policy for a ready asset in an eligible upload collection.
   * Return undefined for private assets. Return a stable absolute HTTP(S) URL
   * for assets the deployment has made anonymously deliverable.
   */
  /** Optional public delivery URL. Returning a third-party URL opts the referenced bytes into that provider's access policy. */
  readonly publicMediaUrl?: (resource: { readonly model: string; readonly id: string }, asset?: import('./content/database.js').ContentAssetDeliveryRecord) => string | undefined
  /** Exposes enabled redirect resolution to the explicitly public Content API when the Redirects module is registered. */
  readonly redirectsPublic?: boolean
}

export interface MediaUploadInput {
  readonly model: string
  readonly filename: string
  readonly contentType: string
  readonly kind?: import('./media/catalog.js').MediaKind
  readonly kinds?: readonly import('./media/catalog.js').MediaKind[]
  readonly body: ReadableStream<Uint8Array>
  readonly data: Readonly<Record<string, JsonValue>>
  readonly context?: import('./operations/types.js').OperationContext
}

export interface MediaReconcileReport {
  readonly indexed: number
  readonly cleaned: readonly { readonly model: string; readonly id: string }[]
  readonly issues: readonly { readonly model?: string; readonly storage?: string; readonly id: string; readonly status: 'missing' | 'orphan' | 'active' | 'staged' | 'cleanup-failed' | 'index-failed' | 'storage-unavailable' }[]
}

export interface MediaAPI {
  list(input?: import('./media/catalog.js').MediaCatalogQuery): Promise<import('./media/catalog.js').MediaCatalogPage>
  usage(input: import('./media/catalog.js').MediaIdentity & { readonly page?: number; readonly limit?: number; readonly context?: import('./operations/types.js').OperationContext }): Promise<import('./media/catalog.js').MediaUsagePage>
  deleteMany(input: readonly import('./media/catalog.js').MediaIdentity[], context?: import('./operations/types.js').OperationContext): Promise<readonly import('./media/catalog.js').MediaDeleteResult[]>
  listVisual(input: { readonly model: string; readonly page?: number; readonly search?: string; readonly kind?: 'image' | 'video'; readonly context?: import('./operations/types.js').OperationContext }): Promise<{
    readonly docs: readonly { readonly document: import('./operations/types.js').LocalDocument; readonly metadata: import('./media/api.js').MediaMetadata }[]
    readonly hasNext: boolean
  }>
  delete(input: { readonly model: string; readonly id: string; readonly context?: import('./operations/types.js').OperationContext }): Promise<boolean>
  reconcile(input?: { readonly stagedGraceMs?: number }): Promise<MediaReconcileReport>
  renditions(input: import('./media/catalog.js').MediaIdentity & { readonly context?: import('./operations/types.js').OperationContext }): Promise<readonly import('./media/rendition.js').MediaRendition[]>
  createRendition(input: import('./media/rendition.js').MediaRenditionInput): Promise<import('./media/rendition.js').MediaRendition>
  createServerRendition(input: import('./media/catalog.js').MediaIdentity & { readonly recipe: import('./media/recipe.js').MediaRecipe; readonly filename?: string; readonly signal?: AbortSignal }): Promise<import('./media/rendition.js').MediaRendition>
  createUploadTransfer(input: { readonly model: string; readonly filename: string; readonly contentType: string; readonly size: number; readonly subject: string; readonly origin: string }): Promise<import('./media/upload-transport.js').UploadTransfer>
  claimUploadTransfer(input: import('./media/catalog.js').MediaIdentity & { readonly ticket: string }): Promise<void>
  completeUploadTransfer(input: import('./media/catalog.js').MediaIdentity & { readonly ticket: string; readonly receipt: string; readonly subject: string }): Promise<{ readonly document: import('./operations/types.js').LocalDocument; readonly file: Omit<import('./storage/types.js').StorageObjectMetadata, 'key'> & { readonly width?: number; readonly height?: number; readonly kind: 'image' | 'video' | 'audio' | 'file' } }>
  cancelUploadTransfer(input: import('./media/catalog.js').MediaIdentity & { readonly ticket: string }): Promise<boolean>
  upload(input: MediaUploadInput): Promise<{ readonly document: import('./operations/types.js').LocalDocument; readonly file: Omit<import('./storage/types.js').StorageObjectMetadata, 'key'> & { readonly width?: number; readonly height?: number; readonly kind: 'image' | 'video' | 'audio' | 'file' } }>
  get(input: { readonly model: string; readonly id: string; readonly renditionId?: string; readonly start?: number; readonly end?: number; readonly context?: import('./operations/types.js').OperationContext }): Promise<Omit<import('./storage/types.js').StorageObjectBody, 'key'> | null>
  stat(input: { readonly model: string; readonly id: string; readonly renditionId?: string; readonly context?: import('./operations/types.js').OperationContext }): Promise<import('./media/api.js').MediaMetadata | null>
}

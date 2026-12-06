import { managementInputSchemas } from './management.js'
import type { ManagementInputName } from './management.js'

type Schema = Readonly<Record<string, unknown>>
interface Param { readonly name: string; readonly schema: Schema; readonly description?: string; readonly required?: boolean }
interface Operation {
  readonly id: string
  readonly method: 'get' | 'head' | 'put' | 'post' | 'patch' | 'delete'
  readonly path: string
  readonly summary: string
  /** Request body schema name from `managementInputSchemas`. */
  readonly input?: ManagementInputName
  readonly query?: readonly Param[]
  /** Success response: component schema name, status and optional description of non-JSON content. */
  readonly response: string
  readonly status?: 200 | 201
  /** Reads never mutate. Everything else needs same-origin JSON (or the binary upload) in the local Playground. */
  readonly effect?: string
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const str = { type: 'string' } as const
const bool = { type: 'boolean' } as const
const int = { type: 'integer' } as const
const json = { description: 'Any JSON value.' } as const
const obj = (properties: Record<string, unknown>, required: readonly string[] = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false }) as const
const list = (items: unknown) => ({ type: 'array', items }) as const
const envelope = (properties: Record<string, unknown>, required?: readonly string[]) =>
  obj({ contractVersion: { const: 1 }, ...properties }, required ?? ['contractVersion', ...Object.keys(properties)])

const q = (name: string, schema: Schema, description?: string): Param => ({ name, schema, ...(description ? { description } : {}) })
const stageParam = q('stage', { enum: ['draft', 'published'] }, 'Defaults to draft (the working projection). published requires a publishing model.')
const localeParam = q('locale', str, 'Explicit registered locale. Omitted: Core resolves the global default, which must be available for the model.')
const pageParam = q('page', { type: 'integer', minimum: 1, maximum: 1_000_000, default: 1 })

/** Component schemas for every response. Core-owned deep structures state their known members. */
const schemas: Record<string, Schema> = {
  Error: obj({ error: { type: 'object', properties: { code: str, message: str, params: { type: 'object' }, presentation: { type: 'object' }, errorReason: str, issues: list({ type: 'object' }), validation: { type: 'object' } }, required: ['code', 'message'], additionalProperties: false } }),
  JsonObject: { type: 'object', additionalProperties: true },
  ContentLocale: obj({ code: str, label: str, direction: { enum: ['ltr', 'rtl'] }, flag: str }, ['code', 'label', 'direction']),
  ModelLocalePolicy: managementInputSchemas.modelLocalePolicyReset.properties.expectedPolicy,
  ProjectSummary: obj({ initialized: bool, projectName: str, defaultLocale: str, initializedAt: str, locales: list(ref('ContentLocale')) }, ['initialized', 'locales']),
  ProjectResponse: envelope({ project: ref('ProjectSummary'), capabilities: list(str) }),
  DiagnosticsResponse: envelope({ components: obj({
    process: { const: 'available' },
    database: { enum: ['available', 'unavailable', 'unconfigured'] },
    schema: { enum: ['available', 'incompatible', 'unavailable', 'unknown'], description: 'From reading the project registry; incompatible means a required table or column is missing.' },
    project: { enum: ['initialized', 'uninitialized', 'unknown'] },
    migrations: { type: 'object', description: 'Needs the application migration manifest; state unavailable when it was not supplied.', required: ['state'], properties: { state: { enum: ['up-to-date', 'pending', 'incompatible', 'unavailable'] }, applied: int, pending: int, detail: str }, additionalProperties: false },
    storage: { enum: ['configured', 'unconfigured'], description: 'Wiring only; availability is not probed.' },
    translation: { enum: ['configured', 'unconfigured'], description: 'Wiring only; the provider is never called.' },
    outbox: { type: 'object', description: 'Persisted queue state, not worker health. degraded: terminal failures exist or due deliveries are overdue.', required: ['state'], properties: { state: { enum: ['unconfigured', 'available', 'degraded', 'unavailable'] }, pending: ref('BoundedCount'), claimed: ref('BoundedCount'), accepted: ref('BoundedCount'), skipped: ref('BoundedCount'), rejected: ref('BoundedCount'), exhausted: ref('BoundedCount'), oldestDueSeconds: { type: ['integer', 'null'] } }, additionalProperties: false },
    dispatcher: { const: 'unknown', description: 'A dispatcher is an external process and cannot be observed directly.' },
    authentication: obj({ schema: { enum: ['available', 'incompatible', 'unavailable'] }, administrator: { enum: ['provisioned', 'unprovisioned', 'unknown'] }, recovery: bool }),
  }) }),
  BoundedCount: obj({ count: int, capped: bool }),
  OutboxStatusResponse: envelope({ outbox: obj({ pending: ref('BoundedCount'), claimed: ref('BoundedCount'), accepted: ref('BoundedCount'), skipped: ref('BoundedCount'), rejected: ref('BoundedCount'), exhausted: ref('BoundedCount'), oldestDueSeconds: { type: ['integer', 'null'] } }) }),
  OutboxFailuresResponse: envelope({ failures: list(obj({ eventId: str, target: str, status: { enum: ['rejected', 'exhausted'] }, attempts: int, eventType: { type: ['string', 'null'] }, subject: { type: ['string', 'null'] }, lastOutcome: { type: ['string', 'null'] }, lastErrorCode: { type: ['string', 'null'] }, lastHttpStatus: { type: ['integer', 'null'] }, finishedAt: { type: ['string', 'null'] } })), page: int, limit: int, hasMore: bool }),
  OutboxRetryResponse: envelope({ retried: { const: true }, eventId: str, target: str }),
  LocalesResponse: envelope({ defaultLocale: str, locales: list(ref('ContentLocale')) }, ['contractVersion', 'locales']),
  LocaleResponse: envelope({ locale: ref('ContentLocale') }),
  LocaleDeleteResponse: envelope({ deleted: str }),
  ModelSummary: { type: 'object', description: 'Compiled model summary with effective locales and operation capabilities.', properties: { id: str, kind: { enum: ['collection', 'singleton'] }, localization: { enum: ['document', 'field', 'none'] }, localePolicy: ref('ModelLocalePolicy'), effectiveLocales: list(str), publishing: bool, contentPublic: bool, capabilities: obj({ find: bool, get: bool, create: bool, update: bool, localizedVariants: bool, publication: bool, revisions: bool, uploads: bool, search: bool }) }, required: ['id', 'kind', 'localization', 'effectiveLocales', 'publishing', 'contentPublic', 'capabilities'], additionalProperties: true },
  ModelListResponse: envelope({ models: list(ref('ModelSummary')), total: int }),
  ModelResponse: envelope({ model: { description: 'ModelSummary plus schemaVersion, authoritativeValidation and the recursive compiled field tree. Server validation remains authoritative.', allOf: [ref('ModelSummary'), { type: 'object', properties: { schemaVersion: { const: 1 }, authoritativeValidation: { const: 'server' }, fields: list({ type: 'object', required: ['name', 'path', 'type', 'dataType', 'localized', 'required', 'unique'], additionalProperties: true }) }, required: ['schemaVersion', 'authoritativeValidation', 'fields'] }] } }),
  ModelLocalePolicyResponse: envelope({ policy: ref('ModelLocalePolicy'), effectiveLocales: list(str) }),
  Document: { type: 'object', description: 'Document projection: system fields plus the model fields of the requested locale and stage.', properties: { id: str, createdAt: str, updatedAt: str, locale: str, localeId: str, version: int, status: { enum: ['draft', 'published', 'modified', 'missing'] } }, required: ['id', 'createdAt', 'updatedAt'], additionalProperties: json },
  DocumentResponse: envelope({ document: ref('Document') }),
  DocumentListResponse: envelope({ items: list(ref('Document')), total: int, page: int, limit: int }),
  MutationResult: obj({ model: str, id: str, locale: str, version: int, createdAt: str, updatedAt: str, status: { enum: ['draft', 'published', 'modified', 'missing'] }, changed: bool }, ['model', 'id']),
  MutationResponse: envelope({ result: ref('MutationResult') }),
  LocalizationResponse: envelope({ workspace: { type: 'object', description: 'Shared values plus one entry per effective locale with status, completeness and issues.', required: ['id', 'shared', 'locales', 'hasSharedChanges'], additionalProperties: true } }),
  QualityResponse: envelope({ issues: list({ type: 'object', required: ['severity'], properties: { severity: { enum: ['blocking', 'warning'] }, ruleId: str }, additionalProperties: true }) }),
  LifecycleResponse: envelope({ lifecycle: { type: 'object', required: ['id', 'version', 'status', 'locales'], properties: { id: str, version: int, status: { enum: ['draft', 'published', 'modified', 'missing'] }, publishedAt: str, locales: list({ type: 'object', required: ['locale', 'working', 'published', 'status'], additionalProperties: true }) }, additionalProperties: true } }),
  DependenciesResponse: envelope({ direction: { enum: ['incoming', 'outgoing'] }, stage: { enum: ['draft', 'published'] }, entries: list({ type: 'object', required: ['model', 'id', 'path', 'kind', 'sourceModel', 'sourceId', 'stage', 'scope'], additionalProperties: true }), complete: bool, unsupported: bool, hasMore: bool }),
  ImpactResponse: envelope({ impact: { type: 'object', description: 'Read-only analysis. The token is required by trash, restore and (when reported) publication writes and is rechecked transactionally.', required: ['status', 'issues', 'locales', 'sharedImpact', 'dependencies', 'token'], properties: { status: { enum: ['ready', 'warnings', 'blocked', 'unavailable'] }, token: { type: 'string', pattern: '^[a-f0-9]{64}$' }, version: int }, additionalProperties: true } }),
  RevisionsResponse: envelope({ result: obj({ docs: list(ref('Revision')), totalDocs: int, page: int, limit: int, totalPages: int }) }),
  Revision: { type: 'object', required: ['id', 'model', 'documentId', 'scope', 'operation', 'version', 'createdAt'], properties: { id: str, model: str, documentId: str, scope: { enum: ['document', 'shared', 'locale'] }, locale: str, operation: str, version: int, changedFields: list(str), snapshot: ref('JsonObject'), createdAt: str }, additionalProperties: true },
  RevisionResponse: envelope({ revision: ref('Revision') }),
  PublishAllResponse: envelope({ result: obj({ version: int, publishedLocales: list(str), sharedChanged: bool }) }),
  TrashResponse: envelope({ entries: list(obj({ model: str, id: str, title: str, locales: list(str), trashedAt: str, actorId: str, version: int }, ['model', 'id', 'title', 'locales', 'trashedAt'])), total: int, page: int }),
  DocumentTrashResponse: envelope({ model: str, id: str, trashed: bool }),
  TrashRestoreResponse: envelope({ restored: bool, model: str, id: str }),
  LocaleVariantDeleteResponse: envelope({ model: str, id: str, locale: str, deleted: bool }),
  CollectionChangeResponse: envelope({ token: str, records: list({ type: 'object', required: ['id', 'title', 'status'], properties: { id: str, title: str, status: str, reason: str, message: str }, additionalProperties: true }) }, ['contractVersion', 'records']),
  MediaEntry: { type: 'object', required: ['model', 'id', 'filename', 'createdAt', 'kind', 'file'], additionalProperties: true, properties: { model: str, id: str, filename: str, createdAt: str, kind: { enum: ['image', 'video', 'audio', 'file', null] }, file: { type: ['object', 'null'] } } },
  MediaListResponse: envelope({ result: obj({ docs: list(ref('MediaEntry')), total: int, page: int, limit: int }) }),
  MediaFileMetadata: { type: 'object', required: ['filename', 'size', 'contentType', 'createdAt', 'kind'], properties: { filename: str, size: int, contentType: str, createdAt: str, kind: { enum: ['image', 'video', 'audio', 'file'] }, width: int, height: int, duration: { type: 'number' }, format: str }, additionalProperties: true },
  MediaMetadataResponse: envelope({ metadata: ref('MediaFileMetadata') }),
  MediaUsageResponse: envelope({ usage: { type: 'object', required: ['ready', 'total', 'docs'], properties: { ready: bool, total: int, documents: int, working: int, published: int, historical: int, posters: int, docs: list({ type: 'object', additionalProperties: true }) }, additionalProperties: true } }),
  MediaUploadResponse: envelope({ model: str, id: str, file: ref('MediaFileMetadata') }),
  MediaUpdateResponse: envelope({ model: str, id: str, updatedAt: str }),
  MediaDeleteResponse: envelope({ model: str, id: str, deleted: bool }),
  ConfigurationLocale: obj({ code: str, label: str, direction: { enum: ['ltr', 'rtl'] }, flag: { type: ['string', 'null'], description: 'Omit to preserve. null clears a registered flag.' } }, ['code']),
  Configuration: { type: 'object', description: 'Portable configuration, format version 1. Present values are managed; absent ones are preserved. Exports are deterministic and always complete. Policy mode all is never expanded to a locale list.', properties: { version: { const: 1 }, localization: obj({ defaultLocale: str, locales: list(ref('ConfigurationLocale')) }, []), models: { type: 'object', additionalProperties: obj({ locales: ref('ModelLocalePolicy') }, []) } }, required: ['version'], additionalProperties: false },
  ConfigurationResponse: envelope({ configuration: ref('Configuration') }),
  ConfigurationChange: { type: 'object', description: 'op is locale.register (locale), locale.update (from, locale), default.set (from, to) or model.policy (model, from, to). Changes are ordered: register, update, default, then policies.', required: ['op', 'description'], properties: { op: { enum: ['locale.register', 'locale.update', 'default.set', 'model.policy'] }, description: str }, additionalProperties: true },
  ConfigurationPlan: { type: 'object', description: 'Portable, project-specific, read-only comparison. digest is an integrity check against hand edits, not a signature or credential.', required: ['planVersion', 'configurationVersion', 'target', 'desired', 'changes', 'unchanged', 'blockers', 'changesRequired', 'eligible', 'digest'], properties: { planVersion: { const: 1 }, configurationVersion: { const: 1 }, target: obj({ projectName: str, initializedAt: str }), desired: ref('Configuration'), changes: list(ref('ConfigurationChange')), unchanged: list(obj({ kind: { enum: ['locale', 'default', 'model'] }, id: str, description: str }, ['kind', 'description'])), blockers: list(obj({ code: str, message: str, model: str, locale: str }, ['code', 'message'])), changesRequired: bool, eligible: bool, digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, additionalProperties: false },
  ConfigurationPlanResponse: envelope({ plan: ref('ConfigurationPlan') }),
  ConfigurationApplyResponse: envelope({ result: obj({ status: { enum: ['applied', 'no-op'] }, changes: list(ref('ConfigurationChange')), configuration: ref('Configuration') }) }),
  TranslationStatusResponse: envelope({ available: bool, limits: obj({ maxUnitsPerRequest: int, maxCharactersPerRequest: int, maxCharactersPerOperation: int, timeoutMs: int, maxRequestsPerOperation: int, operationTimeoutMs: int }) }, ['contractVersion', 'available']),
  TranslationSuggestion: { type: 'object', description: 'Changes nothing. values holds complete localized values for the proposed fields only; save them with an ordinary guarded update.', required: ['model', 'id', 'sourceLocale', 'targetLocale', 'targetExists', 'fields', 'values', 'usage'], properties: { model: str, id: str, sourceLocale: str, targetLocale: str, version: int, targetExists: { type: 'boolean', description: 'false: create the target variant explicitly first.' }, fields: list({ type: 'object', required: ['field', 'status'], properties: { field: str, status: { enum: ['proposed', 'skipped'] }, reason: { enum: ['existing-target', 'empty-source', 'excluded', 'unsupported', 'no-translatable-text'] }, source: json, current: json, proposed: json }, additionalProperties: false }), values: ref('JsonObject'), usage: obj({ units: int, characters: int, requests: int }) }, additionalProperties: false },
  TranslationResponse: envelope({ suggestion: ref('TranslationSuggestion') }),
  OpenApiDocument: { type: 'object', additionalProperties: true },
}

const modelParam = { name: 'model', description: 'Model ID from GET /models.' }
const idParam = { name: 'id', description: 'Logical document ID (singletons: use /singleton).' }

const operations: readonly Operation[] = [
  { id: 'getProject', method: 'get', path: '/project', summary: 'Project state, locale registry and supported operation names.', response: 'ProjectResponse' },
  { id: 'getDiagnostics', method: 'get', path: '/diagnostics', summary: 'Bounded, read-only operational evidence: database, schema, project, migrations, storage and translation wiring, Outbox queue. configured/unconfigured describe wiring only.', response: 'DiagnosticsResponse' },
  { id: 'getOpenApi', method: 'get', path: '/openapi.json', summary: 'This document.', response: 'OpenApiDocument' },
  { id: 'listModels', method: 'get', path: '/models', summary: 'Compiled models with effective locales and capabilities.', response: 'ModelListResponse' },
  { id: 'getModel', method: 'get', path: '/models/{model}', summary: 'Compiled field structure of one model, including Shared/Localized placement.', response: 'ModelResponse' },
  { id: 'exportConfiguration', method: 'get', path: '/configuration', summary: 'Portable runtime configuration: locale registry, default locale and every localized model policy.', response: 'ConfigurationResponse' },
  { id: 'planConfiguration', method: 'post', path: '/configuration/plan', summary: 'Compare a desired configuration with this project. Read-only; nothing is stored.', input: 'configurationPlan', response: 'ConfigurationPlanResponse', effect: 'Persists nothing, so it stays available when local mutations are disabled. A plan binds to this project and to the current values of the resources it changes.' },
  { id: 'applyConfiguration', method: 'post', path: '/configuration/apply', summary: 'Apply a reviewed plan atomically.', input: 'configurationApply', response: 'ConfigurationApplyResponse', effect: 'One transaction through the same project operations as the locale endpoints, including their Outbox effects. The plan is recomputed in the transaction: 409 when the target changed since planning, 400 when the plan was edited, blocked or belongs to another project. Never deletes locales, publishes or touches documents. Not retried on an unknown outcome: export and plan again.' },
  { id: 'getTranslationStatus', method: 'get', path: '/translation', summary: 'Whether a translation adapter is configured, and its call limits. Makes no provider call and reveals no adapter details.', response: 'TranslationStatusResponse' },
  { id: 'translateField', method: 'post', path: '/models/{model}/documents/{id}/translation/field', summary: 'Suggest a translation of one localized field from the source into the target locale.', input: 'translation', response: 'TranslationResponse', effect: 'Calls the configured provider with the field text, which may include unpublished content, and may incur cost. Persists nothing, publishes nothing and is never retried. 503 without an adapter, 502 on provider failure or invalid provider output, 409 when the document changed during translation. Save accepted values with updateDocument (scope localized, expectedVersion from the suggestion).' },
  { id: 'translateDocument', method: 'post', path: '/models/{model}/documents/{id}/translation/document', summary: 'Suggest translations for every eligible localized field.', input: 'translation', response: 'TranslationResponse', effect: 'Same provider, cost and persistence semantics as translateField. Existing target content is skipped unless overwrite is true. Shared, unique, slug and opted-out fields are never translated.' },
  { id: 'translateMissing', method: 'post', path: '/models/{model}/documents/{id}/translation/missing', summary: 'Suggest translations only for values missing from the target.', input: 'translation', response: 'TranslationResponse', effect: 'Same provider, cost and persistence semantics as translateField. Meaningful existing target content is never replaced.' },
  { id: 'getOutboxStatus', method: 'get', path: '/outbox', summary: 'Persisted Outbox queue counts (bounded) and the age of the oldest due delivery.', response: 'OutboxStatusResponse', effect: 'Read-only. Says nothing about whether a worker is running. 404 when no Outbox is configured.' },
  { id: 'listOutboxFailures', method: 'get', path: '/outbox/failures', summary: 'Terminal deliveries (rejected or exhausted), newest first, without payloads.', query: [pageParam, q('limit', { type: 'integer', minimum: 1, maximum: 50, default: 20 })], response: 'OutboxFailuresResponse' },
  { id: 'retryOutboxDelivery', method: 'post', path: '/outbox/retry', summary: 'Requeue one terminal delivery.', input: 'outboxRetry', response: 'OutboxRetryResponse', effect: 'Explicit operator action. The event identity is kept (receivers deduplicate on source and id), attempts restart at zero for a fresh bounded budget, and the delivery stays subject to the normal lease and retry rules. 409 for an active or non-terminal delivery; successful deliveries are never touched. Delivery can repeat; this is not exactly-once.' },
  { id: 'listLocales', method: 'get', path: '/locales', summary: 'Registered locales and the global default.', response: 'LocalesResponse' },
  { id: 'getLocale', method: 'get', path: '/locales/{code}', summary: 'One registered locale.', response: 'LocaleResponse' },
  { id: 'createLocale', method: 'post', path: '/locales', summary: 'Register a locale.', input: 'localeCreate', response: 'LocaleResponse', status: 201, effect: 'Adds the locale to the registry. Creates no translations and publishes nothing.' },
  { id: 'updateLocale', method: 'put', path: '/locales/{code}', summary: 'Update locale label, direction or flag.', input: 'localeUpdate', response: 'LocaleResponse', effect: 'Presentation metadata only.' },
  { id: 'setDefaultLocale', method: 'put', path: '/default-locale', summary: 'Change the global default locale.', input: 'defaultLocale', response: 'ProjectResponse', effect: 'Changes which locale Core resolves when a request omits one.' },
  { id: 'deleteLocale', method: 'delete', path: '/locales/{code}', summary: 'Delete an unused, non-default locale.', response: 'LocaleDeleteResponse', effect: 'Rejected while the locale is the default or holds content.' },
  { id: 'getModelLocalePolicy', method: 'get', path: '/models/{model}/locales', summary: 'Explicit or dynamic-all locale policy of a localized model.', response: 'ModelLocalePolicyResponse' },
  { id: 'setModelLocalePolicy', method: 'put', path: '/models/{model}/locales', summary: 'Replace the model locale policy.', input: 'modelLocalePolicyUpdate', response: 'ModelLocalePolicyResponse', effect: 'Rejected with 409 when expectedPolicy is stale or the change would orphan content. Creates no variants.' },
  { id: 'resetModelLocalePolicy', method: 'delete', path: '/models/{model}/locales', summary: 'Return the model to the dynamic All policy.', input: 'modelLocalePolicyReset', response: 'ModelLocalePolicyResponse', effect: 'Same conflict protection as setModelLocalePolicy.' },
  { id: 'listMedia', method: 'get', path: '/media', summary: 'Media catalog across upload collections, sorted and paged in the database.', query: [q('models', str, 'Comma-separated upload model IDs.'), q('kinds', str, 'Comma-separated: image, video, audio, file.'), q('search', str), q('sort', { enum: ['-createdAt', 'createdAt', 'filename', '-filename', 'size', '-size'] }), pageParam, q('limit', int), q('from', str), q('to', str), q('minBytes', int), q('maxBytes', int)], response: 'MediaListResponse' },
  { id: 'getMediaMetadata', method: 'get', path: '/media/{model}/{id}/metadata', summary: 'File metadata of one asset. Storage keys are never returned.', response: 'MediaMetadataResponse' },
  { id: 'getMediaUsage', method: 'get', path: '/media/{model}/{id}/usage', summary: 'Working, published and historical references to an asset.', query: [pageParam, q('limit', int)], response: 'MediaUsageResponse' },
  { id: 'downloadMediaFile', method: 'get', path: '/media/{model}/{id}/file', summary: 'Stream the file. Supports a single byte Range. HEAD returns the headers only.', query: [q('download', { enum: ['0', '1'] }, '1 forces attachment disposition.')], response: 'binary' },
  { id: 'uploadMediaFile', method: 'post', path: '/media/{model}/upload', summary: 'Stream a file into an upload collection. The body is the raw file, not JSON or base64.', query: [{ name: 'filename', schema: str, required: true }, q('kind', { enum: ['image', 'video', 'audio', 'file'] }), q('kinds', str, 'Comma-separated accepted kinds.')], response: 'MediaUploadResponse', status: 201, effect: 'Creates the asset through the Media Engine (validation, metadata extraction, activity, Outbox).' },
  { id: 'updateMediaMetadata', method: 'patch', path: '/media/{model}/{id}/metadata', summary: 'Update asset document data.', input: 'mediaUpdate', response: 'MediaUpdateResponse', effect: '409 when expectedUpdatedAt no longer matches.' },
  { id: 'deleteMedia', method: 'delete', path: '/media/{model}/{id}', summary: 'Delete an unreferenced asset.', input: 'mediaDelete', response: 'MediaDeleteResponse', effect: 'Usage and integrity checks apply. Storage cleanup runs after commit.' },
  { id: 'listDocuments', method: 'get', path: '/models/{model}/documents', summary: 'Filter, sort and page a collection.', query: [localeParam, stageParam, pageParam, q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 }), q('fields', str, 'Comma-separated top-level fields, at most 50 unique names. System fields are always returned.'), q('where', str, 'JSON Where object, at most 8 KiB, 16 levels, 2048 nodes.'), q('sort', str, 'Comma-separated schema fields, at most 8, prefix - for descending. Default -updatedAt.')], response: 'DocumentListResponse' },
  { id: 'createDocument', method: 'post', path: '/models/{model}/documents', summary: 'Create a document in one locale (collections, not upload models).', input: 'documentCreate', response: 'MutationResponse', status: 201, effect: 'Creates a draft. Never publishes.' },
  { id: 'getDocument', method: 'get', path: '/models/{model}/documents/{id}', summary: 'Read one document in an explicit locale and stage.', query: [localeParam, stageParam], response: 'DocumentResponse' },
  { id: 'updateDocument', method: 'patch', path: '/models/{model}/documents/{id}', summary: 'Update shared or localized working data.', input: 'documentUpdate', response: 'MutationResponse', effect: 'expectedVersion is required for publishing models; 409 on mismatch. Never publishes.' },
  { id: 'getSingleton', method: 'get', path: '/models/{model}/singleton', summary: 'Read a singleton.', query: [localeParam, stageParam], response: 'DocumentResponse' },
  { id: 'saveSingleton', method: 'put', path: '/models/{model}/singleton', summary: 'Create or update a singleton.', input: 'documentUpdate', response: 'MutationResponse', effect: 'The first write needs no version. Later writes to a publishing singleton require expectedVersion.' },
  { id: 'getDocumentLocalization', method: 'get', path: '/models/{model}/documents/{id}/localization', summary: 'Shared values and every effective locale variant.', query: [stageParam], response: 'LocalizationResponse' },
  { id: 'getDocumentQuality', method: 'get', path: '/models/{model}/documents/{id}/quality', summary: 'Validation and content-quality issues for a locale.', query: [localeParam, stageParam], response: 'QualityResponse' },
  { id: 'getDocumentLifecycle', method: 'get', path: '/models/{model}/documents/{id}/lifecycle', summary: 'Version and per-locale publication state.', query: [localeParam], response: 'LifecycleResponse' },
  { id: 'listDocumentDependencies', method: 'get', path: '/models/{model}/documents/{id}/dependencies', summary: 'Incoming or outgoing references.', query: [{ name: 'direction', schema: { enum: ['incoming', 'outgoing'] }, required: true }, stageParam, localeParam, pageParam], response: 'DependenciesResponse' },
  { id: 'previewDocumentImpact', method: 'get', path: '/models/{model}/documents/{id}/impact', summary: 'Read-only impact of a consequential operation; returns the token the write requires.', query: [{ name: 'operation', schema: { enum: ['publish', 'publish-all', 'unpublish', 'trash', 'restore'] }, required: true }, localeParam, q('includeShared', { enum: ['true', 'false'] })], response: 'ImpactResponse' },
  { id: 'listDocumentRevisions', method: 'get', path: '/models/{model}/documents/{id}/revisions', summary: 'Revision history of a publishing model.', query: [localeParam, pageParam, q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 })], response: 'RevisionsResponse' },
  { id: 'getDocumentRevision', method: 'get', path: '/models/{model}/documents/{id}/revisions/{revisionId}', summary: 'One revision with its snapshot.', response: 'RevisionResponse' },
  { id: 'restoreDocumentRevision', method: 'post', path: '/models/{model}/documents/{id}/revisions/{revisionId}/restore', summary: 'Restore a revision into the working draft.', input: 'revisionRestore', response: 'MutationResponse', effect: 'Writes the draft only. Published content is unchanged until an explicit publish.' },
  { id: 'createDocumentLocale', method: 'post', path: '/models/{model}/documents/{id}/locales', summary: 'Explicitly create a locale variant.', input: 'documentCreateLocale', response: 'MutationResponse', status: 201, effect: 'Creates a draft variant. Never publishes.' },
  { id: 'deleteDocumentLocale', method: 'delete', path: '/models/{model}/documents/{id}/locales/{locale}', summary: 'Delete a locale variant.', input: 'documentDeleteLocale', response: 'LocaleVariantDeleteResponse', effect: 'Core refuses published, referenced or protected variants.' },
  { id: 'publishDocument', method: 'post', path: '/models/{model}/documents/{id}/publish', summary: 'Publish one locale.', input: 'documentPublish', response: 'MutationResponse', effect: 'Changes public content and enqueues Outbox events. A blocked impact is always rejected; a supplied impactToken must match the current impact (409 IMPACT_CHANGED).' },
  { id: 'publishAllDocumentLocales', method: 'post', path: '/models/{model}/documents/{id}/publish-all', summary: 'Publish every changed locale atomically.', input: 'documentPublishAll', response: 'PublishAllResponse', effect: 'Explicit all-variant publication. Shared changes need confirmShared.' },
  { id: 'unpublishDocument', method: 'post', path: '/models/{model}/documents/{id}/unpublish', summary: 'Unpublish one locale.', input: 'documentUnpublish', response: 'MutationResponse', effect: 'Removes the locale from public content. The draft is kept.' },
  { id: 'discardDocumentDraft', method: 'post', path: '/models/{model}/documents/{id}/discard-draft', summary: 'Reset the working draft to the published state.', input: 'revisionRestore', response: 'MutationResponse', effect: 'Destroys unpublished working changes for the target scope.' },
  { id: 'listTrash', method: 'get', path: '/trash', summary: 'Trashed documents.', query: [q('model', str), q('q', { type: 'string', maxLength: 120 }), pageParam], response: 'TrashResponse' },
  { id: 'trashDocument', method: 'post', path: '/models/{model}/documents/{id}/trash', summary: 'Move an unpublished document to Trash.', input: 'documentTrash', response: 'DocumentTrashResponse', effect: 'This transport requires the impactToken from previewDocumentImpact(operation=trash); Core rejects a blocked or changed impact. Permanent deletion is not available here.' },
  { id: 'restoreTrashedDocument', method: 'post', path: '/models/{model}/documents/{id}/trash/restore', summary: 'Restore a trashed document as an unpublished draft.', input: 'trashRestore', response: 'TrashRestoreResponse', effect: 'This transport requires the impactToken from previewDocumentImpact(operation=restore). Publishes nothing.' },
  { id: 'previewCollectionChange', method: 'post', path: '/models/{model}/collection-changes/preview', summary: 'Review a bounded bulk change (up to 50 documents) without writing.', input: 'collectionChange', response: 'CollectionChangeResponse', effect: 'Read-only. Returns a signed token bound to the reviewed versions.' },
  { id: 'executeCollectionChange', method: 'post', path: '/models/{model}/collection-changes/execute', summary: 'Apply a previously reviewed bulk change independently per document.', input: 'collectionChange', response: 'CollectionChangeResponse', effect: 'Each record reports its own outcome; stale versions conflict and nothing is retried.' },
]

const errorStatuses: Readonly<Record<string, string>> = {
  401: 'No valid session. Sign in at /api/auth/sign-in/email; programmatic credentials are not available yet.',
  403: 'A valid session without an administrator grant, a non-loopback Host, a cross-origin request, mutations disabled, or production mode.',
  400: 'Invalid input, unknown or duplicate parameter, or an Operation rejection (the error code says which).',
  404: 'Unknown model, document, revision or asset.',
  409: 'Version, policy or updatedAt conflict, or a protected-resource restriction.',
  413: 'Request or upload exceeds its size limit.',
  415: 'Mutation was not application/json.',
  500: 'Unexpected failure. No internal detail is returned.',
  503: 'Database unavailable.',
}

/** OpenAPI 3.1 description of the local Playground Management HTTP API, built from the shared contracts. */
export function managementOpenApi(): Record<string, unknown> {
  const inputs = Object.fromEntries(Object.entries(managementInputSchemas).map(([name, schema]) => [`${name[0]!.toUpperCase()}${name.slice(1)}Input`, schema]))
  const paths: Record<string, Record<string, unknown>> = {}
  for (const operation of operations) {
    const parameters: unknown[] = [...operation.path.matchAll(/\{(\w+)\}/g)].map(match => {
      const name = match[1]!
      return { name, in: 'path', required: true, schema: str, ...(name === 'model' ? { description: modelParam.description } : name === 'id' ? { description: idParam.description } : {}) }
    })
    for (const parameter of operation.query ?? []) parameters.push({ name: parameter.name, in: 'query', required: parameter.required === true, schema: parameter.schema, ...(parameter.description ? { description: parameter.description } : {}) })
    const upload = operation.id === 'uploadMediaFile'
    const status = String(operation.status ?? 200)
    const content = operation.response === 'binary'
      ? { '*/*': { schema: { type: 'string', contentEncoding: 'binary' } } }
      : { 'application/json': { schema: ref(operation.response) } }
    const mutates = operation.method !== 'get' && operation.method !== 'head'
    paths[`/api/admin/management/v1${operation.path}`] = {
      ...paths[`/api/admin/management/v1${operation.path}`],
      [operation.method]: {
        operationId: operation.id,
        summary: operation.summary,
        ...(operation.effect ? { description: operation.effect } : {}),
        tags: [operation.path.split('/')[1] ?? 'project'],
        ...(parameters.length ? { parameters } : {}),
        ...(operation.input ? { requestBody: { required: true, content: { 'application/json': { schema: ref(`${operation.input[0]!.toUpperCase()}${operation.input.slice(1)}Input`) } } } }
          : upload ? { requestBody: { required: true, content: { '*/*': { schema: { type: 'string', contentEncoding: 'binary' } } } } } : {}),
        responses: {
          [status]: { description: 'Success.', content },
          ...(operation.id === 'downloadMediaFile' ? { 206: { description: 'Partial content for a Range request.', content }, 416: { description: 'Range not satisfiable.' } } : {}),
          ...Object.fromEntries(Object.keys(errorStatuses).filter(code => mutates || !['413', '415'].includes(code)).map(code => [code, { $ref: `#/components/responses/Error${code}` }])),
        },
        'x-mutates': mutates,
      },
    }
  }
  // HEAD mirrors the file download headers without a body.
  const file = paths['/api/admin/management/v1/media/{model}/{id}/file']!
  file.head = { operationId: 'headMediaFile', summary: 'Headers of downloadMediaFile.', parameters: (file.get as { parameters: unknown[] }).parameters, responses: { 200: { description: 'Headers only.' }, 206: { description: 'Headers for a Range request.' }, 404: { description: 'Unknown asset.' } } }
  return {
    openapi: '3.1.0',
    info: {
      title: 'TBD-CMS Management API (local Playground)',
      version: '1',
      description: 'Management transport of the local Playground. Every operation requires an authenticated administrator session (cookie issued by Better Auth at /api/auth/sign-in/email) and is additionally restricted to loopback Hosts, refused in production mode and, for mutations, gated by DASHBOARD_LOCAL_MUTATIONS, a same-origin Origin header and application/json (except uploads). A signed-in account without an administrator grant receives 403. '
        + 'Loopback and Origin are restrictions, never authentication. The CLI and the local MCP server have no credential yet and receive 401 until scoped agent credentials exist. '
        + 'Every result and body is versioned by contractVersion 1. Mutations are never retried by clients: an unknown outcome must be inspected before retrying.',
    },
    security: [{ sessionCookie: [] }],
    servers: [{ url: 'http://127.0.0.1:{port}', variables: { port: { default: '4173' } } }],
    paths,
    components: {
      securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'tbd.session_token', description: 'HttpOnly session cookie set by sign-in. Not usable by non-browser clients until agent credentials exist.' } },
      schemas: { ...schemas, ...inputs },
      responses: Object.fromEntries(Object.entries(errorStatuses).map(([code, description]) => [`Error${code}`, { description, content: { 'application/json': { schema: ref('Error') } } }])),
    },
  }
}

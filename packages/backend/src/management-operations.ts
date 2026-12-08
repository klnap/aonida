import type { ManagementInputName } from './management.js'
import type { AccessRule } from './authorization.js'

// Pure data: every Management API operation with its contract and the access it requires. The HTTP adapter, the
// OpenAPI document and the authorization gate all read this one table, so an operation without access is a type error.

export type Schema = Readonly<Record<string, unknown>>
export interface Param { readonly name: string; readonly schema: Schema; readonly description?: string; readonly required?: boolean }
export interface ManagementOperation {
  readonly id: string
  readonly method: 'get' | 'head' | 'put' | 'post' | 'patch' | 'delete'
  readonly path: string
  readonly summary: string
  /** What a caller needs. `human` operations are never available to machine credentials. */
  readonly access: AccessRule
  /** Request body schema name from `managementInputSchemas`. */
  readonly input?: ManagementInputName
  readonly query?: readonly Param[]
  /** Success response: component schema name. */
  readonly response: string
  readonly status?: 200 | 201
  /** Reads never mutate. Everything else needs same-origin JSON (or the binary upload) in the local Playground. */
  readonly effect?: string
}

const str = { type: 'string' } as const
const int = { type: 'integer' } as const

const q = (name: string, schema: Schema, description?: string): Param => ({ name, schema, ...(description ? { description } : {}) })
const stageParam = q('stage', { enum: ['draft', 'published'] }, 'Defaults to draft (the working projection). published requires a publishing model.')
const localeParam = q('locale', str, 'Explicit registered locale. Omitted: Core resolves the global default, which must be available for the model.')
const pageParam = q('page', { type: 'integer', minimum: 1, maximum: 1_000_000, default: 1 })


export const modelParam = { name: 'model', description: 'Model ID from GET /models.' }
export const idParam = { name: 'id', description: 'Logical document ID (singletons: use /singleton).' }


export const managementOperations: readonly ManagementOperation[] = [
  { id: 'getProject', access: { permission: 'schema:read' }, method: 'get', path: '/project', summary: 'Project state, locale registry and supported operation names.', response: 'ProjectResponse' },
  { id: 'listAccessPermissions', access: { permission: 'schema:read' }, method: 'get', path: '/access/permissions', summary: 'Registered Core, model, field and module permission metadata.', response: 'AccessPermissionListResponse' },
  { id: 'listAccessRoles', access: { permission: 'human' }, method: 'get', path: '/access/roles', summary: 'Roles and registered permission grants.', response: 'AccessRoleListResponse' },
  { id: 'createAccessRole', access: { permission: 'human' }, method: 'post', path: '/access/roles', summary: 'Create a role. Only the protected Owner may change roles.', input: 'roleCreate', response: 'AccessRoleResponse', status: 201 },
  { id: 'updateAccessRole', access: { permission: 'human' }, method: 'put', path: '/access/roles/{id}', summary: 'Replace a role using optimistic concurrency.', input: 'roleUpdate', response: 'AccessRoleResponse' },
  { id: 'deleteAccessRole', access: { permission: 'human' }, method: 'delete', path: '/access/roles/{id}', summary: 'Delete an unassigned role.', response: 'AccessRoleDeleteResponse' },
  { id: 'listAccessRoleMembers', access: { permission: 'human' }, method: 'get', path: '/access/roles/{id}/members', summary: 'List users assigned to a role.', response: 'AccessRoleMembersResponse' },
  { id: 'replaceUserRoles', access: { permission: 'human' }, method: 'put', path: '/access/users/{userId}/roles', summary: 'Replace a user’s role assignments.', input: 'roleAssignments', response: 'AccessUserRolesResponse' },
  { id: 'getDiagnostics', access: { permission: 'human' }, method: 'get', path: '/diagnostics', summary: 'Bounded, read-only operational evidence: database, schema, project, migrations, storage and translation wiring, Outbox queue. configured/unconfigured describe wiring only.', response: 'DiagnosticsResponse' },
  { id: 'getOpenApi', access: { permission: 'schema:read' }, method: 'get', path: '/openapi.json', summary: 'This document.', response: 'OpenApiDocument' },
  { id: 'listModels', access: { permission: 'schema:read' }, method: 'get', path: '/models', summary: 'Compiled models with effective locales and capabilities.', response: 'ModelListResponse' },
  { id: 'getModel', access: { permission: 'schema:read', model: true }, method: 'get', path: '/models/{model}', summary: 'Compiled field structure of one model, including Shared/Localized placement.', response: 'ModelResponse' },
  { id: 'exportConfiguration', access: { permission: 'configuration:read', allModels: true, allLocales: true }, method: 'get', path: '/configuration', summary: 'Portable runtime configuration: locale registry, default locale and every localized model policy.', response: 'ConfigurationResponse' },
  { id: 'planConfiguration', access: { permission: 'configuration:read', allModels: true, allLocales: true }, method: 'post', path: '/configuration/plan', summary: 'Compare a desired configuration with this project. Read-only; nothing is stored.', input: 'configurationPlan', response: 'ConfigurationPlanResponse', effect: 'Persists nothing, so it stays available when local mutations are disabled. A plan binds to this project and to the current values of the resources it changes.' },
  { id: 'applyConfiguration', access: { permission: 'configuration:write', allModels: true, allLocales: true }, method: 'post', path: '/configuration/apply', summary: 'Apply a reviewed plan atomically.', input: 'configurationApply', response: 'ConfigurationApplyResponse', effect: 'One transaction through the same project operations as the locale endpoints, including their Outbox effects. The plan is recomputed in the transaction: 409 when the target changed since planning, 400 when the plan was edited, blocked or belongs to another project. Never deletes locales, publishes or touches documents. Not retried on an unknown outcome: export and plan again.' },
  { id: 'getTranslationStatus', access: { permission: 'schema:read' }, method: 'get', path: '/translation', summary: 'Whether a translation adapter is configured, and its call limits. Makes no provider call and reveals no adapter details.', response: 'TranslationStatusResponse' },
  { id: 'translateField', access: { permission: 'translation:generate', model: true, locales: 'source-target' }, method: 'post', path: '/models/{model}/documents/{id}/translation/field', summary: 'Suggest a translation of one localized field from the source into the target locale.', input: 'translation', response: 'TranslationResponse', effect: 'Calls the configured provider with the field text, which may include unpublished content, and may incur cost. Persists nothing, publishes nothing and is never retried. 503 without an adapter, 502 on provider failure or invalid provider output, 409 when the document changed during translation. Save accepted values with updateDocument (scope localized, expectedVersion from the suggestion).' },
  { id: 'translateDocument', access: { permission: 'translation:generate', model: true, locales: 'source-target' }, method: 'post', path: '/models/{model}/documents/{id}/translation/document', summary: 'Suggest translations for every eligible localized field.', input: 'translation', response: 'TranslationResponse', effect: 'Same provider, cost and persistence semantics as translateField. Existing target content is skipped unless overwrite is true. Shared, unique, slug and opted-out fields are never translated.' },
  { id: 'translateMissing', access: { permission: 'translation:generate', model: true, locales: 'source-target' }, method: 'post', path: '/models/{model}/documents/{id}/translation/missing', summary: 'Suggest translations only for values missing from the target.', input: 'translation', response: 'TranslationResponse', effect: 'Same provider, cost and persistence semantics as translateField. Meaningful existing target content is never replaced.' },
  { id: 'getOutboxStatus', access: { permission: 'human' }, method: 'get', path: '/outbox', summary: 'Persisted Outbox queue counts (bounded) and the age of the oldest due delivery.', response: 'OutboxStatusResponse', effect: 'Read-only. Says nothing about whether a worker is running. 404 when no Outbox is configured.' },
  { id: 'listOutboxFailures', access: { permission: 'human' }, method: 'get', path: '/outbox/failures', summary: 'Terminal deliveries (rejected or exhausted), newest first, without payloads.', query: [pageParam, q('limit', { type: 'integer', minimum: 1, maximum: 50, default: 20 })], response: 'OutboxFailuresResponse' },
  { id: 'retryOutboxDelivery', access: { permission: 'human' }, method: 'post', path: '/outbox/retry', summary: 'Requeue one terminal delivery.', input: 'outboxRetry', response: 'OutboxRetryResponse', effect: 'Explicit operator action. The event identity is kept (receivers deduplicate on source and id), attempts restart at zero for a fresh bounded budget, and the delivery stays subject to the normal lease and retry rules. 409 for an active or non-terminal delivery; successful deliveries are never touched. Delivery can repeat; this is not exactly-once.' },
  { id: 'listCredentials', access: { permission: 'human' }, method: 'get', path: '/credentials', summary: 'Safe metadata of machine credentials. Secrets are never returned.', response: 'CredentialListResponse', effect: 'Human administrators only.' },
  { id: 'createCredential', access: { permission: 'human' }, method: 'post', path: '/credentials', summary: 'Issue a scoped, expiring machine credential.', input: 'credentialCreate', response: 'CredentialCreateResponse', status: 201, effect: 'Human administrators only. The complete secret is returned once and cannot be read again. The credential is its own machine principal with exactly the granted permissions, models and locales; it never inherits its issuer\'s administrator authority and cannot create human sessions.' },
  { id: 'revokeCredential', access: { permission: 'human' }, method: 'post', path: '/credentials/{id}/revoke', summary: 'Revoke a credential.', response: 'CredentialRevokeResponse', effect: 'Human administrators only. Takes effect on the next verification; work already authorized and in progress is not cancelled.' },
  { id: 'listApplications', access: { permission: 'human' }, method: 'get', path: '/applications', summary: 'Registered OAuth applications for Remote MCP and the access each administrator granted them.', response: 'ApplicationListResponse', effect: 'Human administrators only. Never returns client secrets or tokens. remote.enabled is false when Remote MCP is not configured.' },
  { id: 'registerApplication', access: { permission: 'human' }, method: 'post', path: '/applications', summary: 'Register a public OAuth application (authorization code with PKCE).', input: 'applicationRegister', response: 'ApplicationRegisterResponse', status: 201, effect: 'Human administrators only. Registration grants no access: an administrator must still consent, choosing permissions, models and locales. 404 when Remote MCP is not configured.' },
  { id: 'removeApplication', access: { permission: 'human' }, method: 'delete', path: '/applications/{id}', summary: 'Remove an application and every grant, refresh token and consent it holds.', response: 'ApplicationRemoveResponse', effect: 'Human administrators only. The next Remote MCP request with an existing access token is refused, and no new token can be issued.' },
  { id: 'listLocales', access: { permission: 'schema:read' }, method: 'get', path: '/locales', summary: 'Registered locales and the global default.', response: 'LocalesResponse' },
  { id: 'getLocale', access: { permission: 'schema:read' }, method: 'get', path: '/locales/{code}', summary: 'One registered locale.', response: 'LocaleResponse' },
  { id: 'createLocale', access: { permission: 'human' }, method: 'post', path: '/locales', summary: 'Register a locale.', input: 'localeCreate', response: 'LocaleResponse', status: 201, effect: 'Adds the locale to the registry. Creates no translations and publishes nothing.' },
  { id: 'updateLocale', access: { permission: 'human' }, method: 'put', path: '/locales/{code}', summary: 'Update locale label, direction or flag.', input: 'localeUpdate', response: 'LocaleResponse', effect: 'Presentation metadata only.' },
  { id: 'setDefaultLocale', access: { permission: 'human' }, method: 'put', path: '/default-locale', summary: 'Change the global default locale.', input: 'defaultLocale', response: 'ProjectResponse', effect: 'Changes which locale Core resolves when a request omits one.' },
  { id: 'deleteLocale', access: { permission: 'human' }, method: 'delete', path: '/locales/{code}', summary: 'Delete an unused, non-default locale.', response: 'LocaleDeleteResponse', effect: 'Rejected while the locale is the default or holds content.' },
  { id: 'getModelLocalePolicy', access: { permission: 'configuration:read', model: true }, method: 'get', path: '/models/{model}/locales', summary: 'Explicit or dynamic-all locale policy of a localized model.', response: 'ModelLocalePolicyResponse' },
  { id: 'setModelLocalePolicy', access: { permission: 'human' }, method: 'put', path: '/models/{model}/locales', summary: 'Replace the model locale policy.', input: 'modelLocalePolicyUpdate', response: 'ModelLocalePolicyResponse', effect: 'Rejected with 409 when expectedPolicy is stale or the change would orphan content. Creates no variants.' },
  { id: 'resetModelLocalePolicy', access: { permission: 'human' }, method: 'delete', path: '/models/{model}/locales', summary: 'Return the model to the dynamic All policy.', input: 'modelLocalePolicyReset', response: 'ModelLocalePolicyResponse', effect: 'Same conflict protection as setModelLocalePolicy.' },
  { id: 'listMedia', access: { permission: 'media:read', mediaModels: true }, method: 'get', path: '/media', summary: 'Media catalog across upload collections, sorted and paged in the database.', query: [q('models', str, 'Comma-separated upload model IDs.'), q('kinds', str, 'Comma-separated: image, video, audio, file.'), q('search', str), q('sort', { enum: ['-createdAt', 'createdAt', 'filename', '-filename', 'size', '-size'] }), pageParam, q('limit', int), q('from', str), q('to', str), q('minBytes', int), q('maxBytes', int)], response: 'MediaListResponse' },
  { id: 'getMediaMetadata', access: { permission: 'media:read', model: true }, method: 'get', path: '/media/{model}/{id}/metadata', summary: 'File metadata of one asset. Storage keys are never returned.', response: 'MediaMetadataResponse' },
  { id: 'getMediaUsage', access: { permission: 'media:read', model: true, allModels: true }, method: 'get', path: '/media/{model}/{id}/usage', summary: 'Working, published and historical references to an asset.', query: [pageParam, q('limit', int)], response: 'MediaUsageResponse' },
  { id: 'listMediaRenditions', access: { permission: 'media:read', model: true }, method: 'get', path: '/media/{model}/{id}/renditions', summary: 'List immutable processed versions of an asset.', response: 'MediaRenditionsResponse' },
  { id: 'createMediaRendition', access: { permission: 'media:write', model: true }, method: 'post', path: '/media/{model}/{id}/renditions', summary: 'Store a processed binary rendition and its validated recipe.', query: [{ name: 'recipe', schema: str, required: true }, { name: 'filename', schema: str }], response: 'MediaRenditionResponse', status: 201, effect: 'The server verifies the processed binary before finalizing the rendition.' },
  { id: 'downloadMediaFile', access: { permission: 'media:read', model: true }, method: 'get', path: '/media/{model}/{id}/file', summary: 'Stream the original or a rendition. Supports a single byte Range. HEAD returns the headers only.', query: [q('download', { enum: ['0', '1'] }, '1 forces attachment disposition.'), q('rendition', str, 'Optional immutable rendition ID.')], response: 'binary' },
  { id: 'uploadMediaFile', access: { permission: 'media:write', model: true }, method: 'post', path: '/media/{model}/upload', summary: 'Stream a file into an upload collection. The body is the raw file, not JSON or base64.', query: [{ name: 'filename', schema: str, required: true }, q('kind', { enum: ['image', 'video', 'audio', 'file'] }), q('kinds', str, 'Comma-separated accepted kinds.')], response: 'MediaUploadResponse', status: 201, effect: 'Creates the asset through the Media Engine (validation, metadata extraction, activity, Outbox).' },
  { id: 'updateMediaMetadata', access: { permission: 'media:write', model: true }, method: 'patch', path: '/media/{model}/{id}/metadata', summary: 'Update asset document data.', input: 'mediaUpdate', response: 'MediaUpdateResponse', effect: '409 when expectedUpdatedAt no longer matches.' },
  { id: 'deleteMedia', access: { permission: 'media:delete', model: true }, method: 'delete', path: '/media/{model}/{id}', summary: 'Delete an unreferenced asset.', input: 'mediaDelete', response: 'MediaDeleteResponse', effect: 'Usage and integrity checks apply. Storage cleanup runs after commit.' },
  { id: 'listDocuments', access: { permission: 'documents:read', model: true, locale: 'query' }, method: 'get', path: '/models/{model}/documents', summary: 'Filter, sort and page a collection.', query: [localeParam, stageParam, pageParam, q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 }), q('fields', str, 'Comma-separated top-level fields, at most 50 unique names. System fields are always returned.'), q('where', str, 'JSON Where object, at most 8 KiB, 16 levels, 2048 nodes.'), q('sort', str, 'Comma-separated schema fields, at most 8, prefix - for descending. Default -updatedAt.')], response: 'DocumentListResponse' },
  { id: 'createDocument', access: { permission: 'documents:write', model: true, locale: 'body' }, method: 'post', path: '/models/{model}/documents', summary: 'Create a document in one locale (collections, not upload models).', input: 'documentCreate', response: 'MutationResponse', status: 201, effect: 'Creates a draft. Never publishes.' },
  { id: 'getDocument', access: { permission: 'documents:read', model: true, locale: 'query' }, method: 'get', path: '/models/{model}/documents/{id}', summary: 'Read one document in an explicit locale and stage.', query: [localeParam, stageParam], response: 'DocumentResponse' },
  { id: 'updateDocument', access: { permission: 'documents:write', model: true, locale: 'body', shared: true }, method: 'patch', path: '/models/{model}/documents/{id}', summary: 'Update shared or localized working data.', input: 'documentUpdate', response: 'MutationResponse', effect: 'expectedVersion is required for publishing models; 409 on mismatch. Never publishes.' },
  { id: 'getSingleton', access: { permission: 'documents:read', model: true, locale: 'query' }, method: 'get', path: '/models/{model}/singleton', summary: 'Read a singleton.', query: [localeParam, stageParam], response: 'DocumentResponse' },
  { id: 'saveSingleton', access: { permission: 'documents:write', model: true, locale: 'body', shared: true }, method: 'put', path: '/models/{model}/singleton', summary: 'Create or update a singleton.', input: 'documentUpdate', response: 'MutationResponse', effect: 'The first write needs no version. Later writes to a publishing singleton require expectedVersion.' },
  { id: 'getDocumentLocalization', access: { permission: 'documents:read', model: true, allLocales: true }, method: 'get', path: '/models/{model}/documents/{id}/localization', summary: 'Shared values and every effective locale variant.', query: [stageParam], response: 'LocalizationResponse' },
  { id: 'getDocumentQuality', access: { permission: 'documents:read', model: true, locale: 'query' }, method: 'get', path: '/models/{model}/documents/{id}/quality', summary: 'Validation and content-quality issues for a locale.', query: [localeParam, stageParam], response: 'QualityResponse' },
  { id: 'getDocumentLifecycle', access: { permission: 'documents:read', model: true, allLocales: true }, method: 'get', path: '/models/{model}/documents/{id}/lifecycle', summary: 'Version and per-locale publication state.', query: [localeParam], response: 'LifecycleResponse' },
  { id: 'listDocumentDependencies', access: { permission: 'references:read', allModels: true, allLocales: true }, method: 'get', path: '/models/{model}/documents/{id}/dependencies', summary: 'Incoming or outgoing references.', query: [{ name: 'direction', schema: { enum: ['incoming', 'outgoing'] }, required: true }, stageParam, localeParam, pageParam], response: 'DependenciesResponse' },
  { id: 'previewDocumentImpact', access: { permission: 'references:read', allModels: true, allLocales: true }, method: 'get', path: '/models/{model}/documents/{id}/impact', summary: 'Read-only impact of a consequential operation; returns the token the write requires.', query: [{ name: 'operation', schema: { enum: ['publish', 'publish-all', 'unpublish', 'trash', 'restore'] }, required: true }, localeParam, q('includeShared', { enum: ['true', 'false'] })], response: 'ImpactResponse' },
  { id: 'listDocumentRevisions', access: { permission: 'revisions:read', model: true, locale: 'query' }, method: 'get', path: '/models/{model}/documents/{id}/revisions', summary: 'Revision history of a publishing model.', query: [localeParam, pageParam, q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 })], response: 'RevisionsResponse' },
  { id: 'getDocumentRevision', access: { permission: 'revisions:read', model: true, allLocales: true }, method: 'get', path: '/models/{model}/documents/{id}/revisions/{revisionId}', summary: 'One revision with its snapshot.', response: 'RevisionResponse' },
  { id: 'restoreDocumentRevision', access: { permission: 'revisions:restore', model: true, locale: 'body', shared: true }, method: 'post', path: '/models/{model}/documents/{id}/revisions/{revisionId}/restore', summary: 'Restore a revision into the working draft.', input: 'revisionRestore', response: 'MutationResponse', effect: 'Writes the draft only. Published content is unchanged until an explicit publish.' },
  { id: 'createDocumentLocale', access: { permission: 'documents:write', model: true, locale: 'body' }, method: 'post', path: '/models/{model}/documents/{id}/locales', summary: 'Explicitly create a locale variant.', input: 'documentCreateLocale', response: 'MutationResponse', status: 201, effect: 'Creates a draft variant. Never publishes.' },
  { id: 'deleteDocumentLocale', access: { permission: 'documents:delete', model: true, locale: 'path' }, method: 'delete', path: '/models/{model}/documents/{id}/locales/{locale}', summary: 'Delete a locale variant.', input: 'documentDeleteLocale', response: 'LocaleVariantDeleteResponse', effect: 'Core refuses published, referenced or protected variants.' },
  { id: 'publishDocument', access: { permission: 'publication:publish', model: true, locale: 'body', shared: true }, method: 'post', path: '/models/{model}/documents/{id}/publish', summary: 'Publish one locale.', input: 'documentPublish', response: 'MutationResponse', effect: 'Changes public content and enqueues Outbox events. A blocked impact is always rejected; a supplied impactToken must match the current impact (409 IMPACT_CHANGED).' },
  { id: 'publishAllDocumentLocales', access: { permission: 'publication:publish', model: true, allLocales: true }, method: 'post', path: '/models/{model}/documents/{id}/publish-all', summary: 'Publish every changed locale atomically.', input: 'documentPublishAll', response: 'PublishAllResponse', effect: 'Explicit all-variant publication. Shared changes need confirmShared.' },
  { id: 'unpublishDocument', access: { permission: 'publication:unpublish', model: true, locale: 'body' }, method: 'post', path: '/models/{model}/documents/{id}/unpublish', summary: 'Unpublish one locale.', input: 'documentUnpublish', response: 'MutationResponse', effect: 'Removes the locale from public content. The draft is kept.' },
  { id: 'discardDocumentDraft', access: { permission: 'documents:delete', model: true, locale: 'body', shared: true }, method: 'post', path: '/models/{model}/documents/{id}/discard-draft', summary: 'Reset the working draft to the published state.', input: 'revisionRestore', response: 'MutationResponse', effect: 'Destroys unpublished working changes for the target scope.' },
  { id: 'listTrash', access: { permission: 'trash:read', allModels: true, allLocales: true }, method: 'get', path: '/trash', summary: 'Trashed documents.', query: [q('model', str), q('q', { type: 'string', maxLength: 120 }), pageParam], response: 'TrashResponse' },
  { id: 'trashDocument', access: { permission: 'trash:write', model: true, allLocales: true }, method: 'post', path: '/models/{model}/documents/{id}/trash', summary: 'Move an unpublished document to Trash.', input: 'documentTrash', response: 'DocumentTrashResponse', effect: 'This transport requires the impactToken from previewDocumentImpact(operation=trash); Core rejects a blocked or changed impact. Permanent deletion is not available here.' },
  { id: 'restoreTrashedDocument', access: { permission: 'trash:write', model: true, allLocales: true }, method: 'post', path: '/models/{model}/documents/{id}/trash/restore', summary: 'Restore a trashed document as an unpublished draft.', input: 'trashRestore', response: 'TrashRestoreResponse', effect: 'This transport requires the impactToken from previewDocumentImpact(operation=restore). Publishes nothing.' },
  { id: 'previewCollectionChange', access: { permission: 'human' }, method: 'post', path: '/models/{model}/collection-changes/preview', summary: 'Review a bounded bulk change (up to 50 documents) without writing.', input: 'collectionChange', response: 'CollectionChangeResponse', effect: 'Read-only. Returns a signed token bound to the reviewed versions.' },
  { id: 'executeCollectionChange', access: { permission: 'human' }, method: 'post', path: '/models/{model}/collection-changes/execute', summary: 'Apply a previously reviewed bulk change independently per document.', input: 'collectionChange', response: 'CollectionChangeResponse', effect: 'Each record reports its own outcome; stale versions conflict and nothing is retried.' },
]

export const managementBasePath = '/api/admin/management/v1'

interface CompiledOperation { readonly operation: ManagementOperation; readonly pattern: RegExp; readonly names: readonly string[]; readonly literals: number }
const compiled: readonly CompiledOperation[] = managementOperations.map(operation => {
  const names: string[] = []
  const source = operation.path.split('/').map(segment => {
    const match = /^\{(\w+)\}$/.exec(segment)
    if (match) { names.push(match[1]!); return '([^/]+)' }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { operation, pattern: new RegExp(`^${managementBasePath.replace(/\//g, '\\/')}${source}$`), names, literals: operation.path.split('/').filter(segment => !segment.startsWith('{')).length }
})

/** Resolves a request to its operation and path parameters, or undefined. Unmatched requests are denied to machines. */
export function matchManagementOperation(method: string, pathname: string): { readonly operation: ManagementOperation; readonly params: Readonly<Record<string, string>> } | undefined {
  const wanted = method.toLowerCase() === 'head' ? 'get' : method.toLowerCase()
  let best: { entry: CompiledOperation; params: Record<string, string> } | undefined
  for (const entry of compiled) {
    if (entry.operation.method !== wanted) continue
    const found = entry.pattern.exec(pathname)
    if (!found) continue
    if (!best || entry.literals > best.entry.literals) {
      let params: Record<string, string>
      try { params = Object.fromEntries(entry.names.map((name, index) => [name, decodeURIComponent(found[index + 1]!)])) } catch { continue }
      best = { entry, params }
    }
  }
  return best ? { operation: best.entry.operation, params: best.params } : undefined
}

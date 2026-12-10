import { canReadLocalComputation } from '@aonida/runtime'
import { parseMediaFilterExpression } from '@aonida/runtime/browser'
import { collectionFilterWhere, filterExpressionLimit, filterGroups, parseFilterExpression, statusFilterWhere } from '@aonida/runtime/dashboard-contract'
import type { FilterExpression } from '@aonida/runtime/dashboard-contract'
import { parseByteRange } from './media-range.js'
import { createHash, timingSafeEqual } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { attemptLimiter, ConsentError, ProvisioningError } from '@aonida/modules/auth'
import type { AdminAuthentication } from '@aonida/modules/auth'
import { authorizeAccess, authorizeHumanPermissions, fieldPermissionId, isPermission, matchManagementOperation, principalActor } from '@aonida/runtime'
import { authorizeRoleFieldWrite, roleHasEveryFieldGrant } from '@aonida/runtime'
import type { AccessDecision, ManagementApplicationListResponse, ManagementApplicationRegisterResponse, ManagementApplicationRemoveResponse, ManagementContentReleaseResponse, ManagementContentReleasesResponse, ManagementCredentialCreateResponse, ManagementCredentialListResponse, ManagementCredentialRevokeResponse, ManagementJobResponse, ManagementPublicationSchedulesResponse, ManagementPublicationScheduleResponse, RestrictedPrincipal, TrustedPrincipal, TransferAuthorization, HumanPrincipal, MachineAccess, ManagementAccessRoleTeamsResponse, ManagementAccessBulkChangeResponse, ManagementAccessTeamCandidatesResponse, ManagementAccessTeamDeleteResponse, ManagementAccessTeamListResponse, ManagementAccessTeamMembersChangeResponse, ManagementAccessTeamMembersResponse, ManagementAccessTeamResponse, ManagementAccessTeamRolesChangeResponse, ManagementAccessTeamRolesResponse, ManagementAccessUserTeamsChangeResponse, ManagementAccessAssignableTeamRolesResponse, ManagementCredentialRotateResponse, ManagementCredentialUpdateResponse } from '@aonida/runtime'
import { effectiveModelLocales, managementLocalesResponse, managementOpenApi, managementModelSchema, managementModelSummaries, managementProjectResponse, modelLocalePolicy, publicQuerySchema, validateManagementInput } from '@aonida/runtime'
import { changePresetLibrary, PresetError } from './query-playground.js'
import { mediaKinds, mediaSorts } from '@aonida/runtime/media'
import type { MediaCatalogQuery, MediaKind, MediaSort } from '@aonida/runtime/media'
import { createImageThumbnail } from '@aonida/runtime/media/image-processing'
import { Hono } from 'hono'
import { OperationError, canonicalLocaleCode, searchFilename, diffContent, isDocumentId, localeFlagUrl, resolveDashboardI18n, resolveDashboardText } from '@aonida/runtime'
import type { ContentLocaleInput, ImpactInput, IntegrityIssue, CompiledField, CompiledModel, CompiledSchema, JsonValue, LocalDocument, ManagementInputName, ManagementDiagnosticsResponse, ManagementDocumentCreateInput, ManagementDocumentDependenciesResponse, ManagementDocumentImpactResponse, ManagementDocumentLifecycleInput, ManagementDocumentLifecycleResponse, ManagementDocumentListItem, ManagementDocumentListResponse, ManagementDocumentMutationResponse, ManagementDocumentResponse, ManagementDocumentMutationResult, ManagementDocumentUpdateInput, ManagementCollectionChangeResponse, ManagementOutboxFailuresResponse, ManagementOutboxRetryResponse, ManagementOutboxStatusResponse, ManagementTranslationResponse, ManagementTranslationStatusResponse, ManagementConfigurationApplyResponse, ManagementConfigurationPlanResponse, ManagementConfigurationResponse, ManagementDocumentLocalizationResponse, ManagementDocumentQualityResponse, ManagementDocumentTrashResponse, ManagementLocaleVariantDeleteResponse, ManagementMediaDeleteResponse, ManagementMediaUpdateResponse, ManagementPublishAllResponse, ManagementLocaleDeleteResponse, ManagementLocaleResponse, ManagementLocalesResponse, ManagementMediaListResponse, ManagementMediaMetadataResponse, ManagementMediaUsageResponse, ManagementMediaUploadResponse, ManagementMediaRenditionsResponse, ManagementMediaRenditionResponse, ManagementModelListResponse, ManagementModelLocalePolicyResponse, ManagementModelLocalePolicyUpdateInput, ManagementModelResponse, ManagementTrashResponse, ManagementTrashRestoreResponse, Runtime, TranslationFilter, Where } from '@aonida/runtime'
import type { DashboardBootstrap, DashboardField, DashboardModel, DashboardSearchReference, HierarchyPlacement, HierarchySnapshot } from '@aonida/runtime/dashboard-contract'
import { isTableIdentity, layoutScopePattern, parseLayoutPreference, parseTablePerspectives, readNumericCollectionFilter } from '@aonida/runtime/dashboard-contract'
import type { LayoutPreference } from '@aonida/runtime/dashboard-contract'
import { editorialFeedDefaultLimit, editorialFeedMaxLimit, editorialFeedModes } from '@aonida/runtime/database'
import type { EditorialFeedGrant, ModelLocalePolicy } from '@aonida/runtime/database'

import { collectionChanges } from './collection-changes.js'
import { groupCalendarProjectionRequests } from './editorial-calendar-projection.js'
import { canReadCommentAnchor, discussion } from './comments.js'
import type { CommentAccess } from './comments.js'
import { canReadNotificationModel, visibleNotificationResources } from './notification-access.js'

export { authorizeRoleFieldWrite }

class PayloadTooLargeError extends Error {}

function translationFieldPermissions(runtime: Runtime, operation: string, modelId: string, body: Record<string, unknown>) {
  const model = runtime.schema.models.find(candidate => candidate.id === modelId)
  if (!model) return []
  const selected = operation === 'translateField'
    ? typeof body.field === 'string' ? [body.field] : []
    : body.fields !== undefined
      ? Array.isArray(body.fields) && body.fields.every((name): name is string => typeof name === 'string') ? body.fields : []
      : runtime.translation.eligibleFields(modelId)
  const result: { read: string; write: string }[] = []
  result.push({ read: `model.${permissionSegment(modelId)}:read`, write: `model.${permissionSegment(modelId)}:update` })
  const visit = (field: CompiledField, path: string, block?: string): void => {
    result.push({ read: fieldPermissionId(modelId, path, 'read', block), write: fieldPermissionId(modelId, path, 'write', block) })
    if (field.type === 'group' || field.type === 'array') {
      for (const child of field.fields ?? []) if (child.localized) visit(child, `${path}.${child.name}`, block)
    }
    if (field.type === 'blocks') for (const definition of field.blocks ?? []) {
      for (const child of definition.fields) if (child.localized) visit(child, `${path}.${child.name}`, definition.id)
    }
  }
  for (const name of selected) {
    const field = model.fields.find(candidate => candidate.name === name)
    if (!field) return []
    visit(field, field.name)
  }
  return result
}

// One server-generated id per request. A caller-supplied X-Request-Id is never trusted as an identity.
const requests = new AsyncLocalStorage<{ id: string; logger: Runtime['logger'] }>()
// The authenticated administrator of the current request, set once by the gate below. Core never sees a session.
const principals = new AsyncLocalStorage<TrustedPrincipal>()
// Requests the server itself built after authenticating a principal elsewhere (Remote MCP). Membership is by object
// identity, so nothing a caller sends, in any header or body, can place a request here.
const trustedRequests = new WeakMap<Request, RestrictedPrincipal>()
export function trustInternalRequest(request: Request, principal: RestrictedPrincipal): Request {
  trustedRequests.set(request, principal)
  return request
}

// Image source Blobs are held only while the single bounded thumbnail slot is active.
let thumbnailProcessing = false
const thumbnailWaiters: Array<() => void> = []
async function withThumbnailProcessingSlot<T>(operation: () => Promise<T>): Promise<T> {
  if (thumbnailProcessing) {
    if (thumbnailWaiters.length >= 64) throw new OperationError('INVALID_OPERATION', 'Too many image thumbnails are being prepared.')
    await new Promise<void>(resolve => thumbnailWaiters.push(resolve))
  } else {
    thumbnailProcessing = true
  }
  try { return await operation() }
  finally {
    const next = thumbnailWaiters.shift()
    if (next) next()
    else thumbnailProcessing = false
  }
}

export function createAdminAPI(runtime: Runtime, options: { readonly origin?: string; readonly production?: boolean; readonly allowLocalMutations?: boolean; readonly allowLocalSearch?: boolean; readonly allowLocalEditorialFeed?: boolean; readonly allowQueryPlayground?: boolean; readonly authentication: AdminAuthentication; readonly comments?: (request: Request, principal: HumanPrincipal) => CommentAccess | undefined | Promise<CommentAccess | undefined> }): Hono {
  const app = new Hono()
  let activeTransfers = 0
  const maxConcurrentTransfers = 2
  const thumbnailCache = new Map<string, Blob>()
  const thumbnailJobs = new Map<string, Promise<Blob>>()
  const getCachedThumbnail = async (key: string, create: () => Promise<Blob>): Promise<Blob> => {
    const cached = thumbnailCache.get(key)
    if (cached) {
      thumbnailCache.delete(key)
      thumbnailCache.set(key, cached)
      return cached
    }
    const active = thumbnailJobs.get(key)
    if (active) return active
    const job = create().then(thumbnail => {
      const oldest = thumbnailCache.keys().next()
      if (thumbnailCache.size >= 256 && !oldest.done) thumbnailCache.delete(oldest.value)
      thumbnailCache.set(key, thumbnail)
      return thumbnail
    })
    thumbnailJobs.set(key, job)
    try { return await job } finally { thumbnailJobs.delete(key) }
  }
  const originPolicy = options.origin ? new URL(options.origin) : undefined
  const production = options.production ?? process.env.NODE_ENV === 'production'
  const acceptHost = (host: string) => originPolicy ? host.toLowerCase() === originPolicy.host.toLowerCase() : /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
  const allowInvitationAttempt = attemptLimiter(10, 60_000)
  app.use('/api/admin/*', async (context, next) => {
    const requestId = crypto.randomUUID()
    context.header('X-Request-Id', requestId)
    await requests.run({ id: requestId, logger: runtime.logger }, next)
  })
  app.use('/api/admin/*', async (context, next) => {
    if (!/^\/api\/admin\/management\/v1\/(?:models\/[^/]+\/content-transfer\/(?:inspect|validate|import(?:-job)?|export(?:-job)?)|content-transfer\/jobs\/[^/]+\/artifact)$/.test(context.req.path)) return next()
    if (activeTransfers >= maxConcurrentTransfers) return errorResponse(context, 429, 'TRANSFER_BUSY', 'Two content transfers are already running. Retry after one completes.')
    activeTransfers++
    try { await next() } finally { activeTransfers-- }
  })
  const setupToken = process.env.AONIDA_SETUP_TOKEN ?? process.env.DASHBOARD_SETUP_TOKEN
  if (setupToken !== undefined && !/^[A-Za-z0-9_-]{43,}$/.test(setupToken)) {
    throw new Error('AONIDA_SETUP_TOKEN must be an operator-provisioned base64url credential containing at least 32 random bytes.')
  }
  const authentication = options.authentication
  // The actor is always the authenticated principal. Reading it outside an authenticated request fails closed.
  const dashboardContext = { source: 'studio' as const, get actor() {
    const principal = principals.getStore()
    if (!principal) throw new Error('An authenticated principal is required.')
    return principalActor(principal)
  }, get authorization() {
    const principal = principals.getStore()
    if (!principal) throw new Error('An authenticated principal is required.')
    return principal.type === 'user' ? {
      roles: principal.roles ?? [], permissions: principal.permissions, superAdmin: principal.superAdmin,
    } : {
      roles: [],
      permissions: allSecretFieldPermissions(runtime.schema.models, principal),
      superAdmin: false,
      models: principal.access.models,
      locales: principal.access.locales,
    }
  } }
  const recordCapabilities = async (model: string, id: string, locale: string | undefined, stage: 'draft' | 'published', trashed = false) => {
    const compiled = runtime.schema.models.find(candidate => candidate.id === model)
    const can = async (operation: 'update' | 'delete' | 'restore' | 'publish' | 'unpublish'): Promise<boolean> => {
      if (trashed && operation !== 'restore') return false
      if ((operation === 'publish' || operation === 'unpublish') && !compiled?.publishing) return false
      if (compiled?.access?.[operation] === undefined) return true
      try {
        await runtime.api.assertRecordAccess({ operation, model, id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
        return true
      } catch (error) {
        if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED') return false
        throw error
      }
    }
    const [update, remove, restore, publish, unpublish] = await Promise.all([
      can('update'), can('delete'), can('restore'), can('publish'), can('unpublish'),
    ])
    return { update, delete: remove, restore, publish, unpublish }
  }
  const validateContentKeyGrants = async (kind: 'secret' | 'publishable', input: { models: '*' | readonly string[]; locales: '*' | readonly string[]; contentGrants?: readonly import('@aonida/runtime').PublishableModelGrant[]; fieldGrants?: readonly import('@aonida/runtime').SecretFieldGrant[] }, requireSecretFields = false) => {
    if (kind === 'secret') {
      if (input.contentGrants !== undefined) throw new OperationError('INVALID_OPERATION', 'Field grants are configured separately for Secret Keys.')
      if (input.fieldGrants === undefined) {
        if (requireSecretFields) throw new OperationError('INVALID_OPERATION', 'Secret Keys require an explicit field permission matrix.')
        return
      }
      const seenModels = new Set<string>()
      for (const grant of input.fieldGrants) {
        const model = runtime.schema.models.find(candidate => candidate.id === grant.model)
        if (!model || seenModels.has(grant.model) || input.models !== '*' && !input.models.includes(grant.model)) {
          throw new OperationError('INVALID_OPERATION', `Model "${grant.model}" is not in this Secret Key's model scope.`)
        }
        seenModels.add(grant.model)
        const available = new Set(secretFieldPaths(model.fields))
        const seenPaths = new Set<string>()
        for (const field of grant.fields) {
          if (!available.has(field.path) || seenPaths.has(field.path)) throw new OperationError('INVALID_OPERATION', `Field "${field.path}" is not a unique field in model "${model.id}".`)
          seenPaths.add(field.path)
        }
      }
      return
    }
    if (input.fieldGrants !== undefined) throw new OperationError('INVALID_OPERATION', 'Field grants are configured separately for Secret Keys.')
    if (!input.contentGrants?.length) throw new OperationError('INVALID_OPERATION', 'Choose at least one explicitly public model grant.')
    const project = await runtime.project.get()
    const seenModels = new Set<string>()
    for (const grant of input.contentGrants) {
      const model = runtime.schema.models.find(candidate => candidate.id === grant.model)
      if (!model?.contentPublic || seenModels.has(grant.model) || input.models !== '*' && !input.models.includes(grant.model)) {
        throw new OperationError('INVALID_OPERATION', `Model "${grant.model}" is not in this Publishable Key's public model allowlist.`)
      }
      seenModels.add(grant.model)
      if (model.singleton ? grant.operations.some(operation => operation !== 'singleton') : grant.operations.includes('singleton')) {
        throw new OperationError('INVALID_OPERATION', `The operation grant for "${model.id}" does not match its collection or singleton type.`)
      }
      const effective = effectiveModelLocales(model, project)
      if (grant.locales !== '*' && grant.locales.some(locale => !effective.includes(locale) || input.locales !== '*' && !input.locales.includes(locale))) {
        throw new OperationError('INVALID_OPERATION', `A locale grant for "${model.id}" is outside the configured locale scope.`)
      }
      const paths = new Set<string>()
      const available = new Map<string, CompiledField>()
      const visit = (fields: readonly CompiledField[]) => { for (const field of fields) { available.set(field.path, field); visit(field.fields ?? []); for (const block of field.blocks ?? []) visit(block.fields) } }
      visit(model.fields)
      for (const fieldGrant of grant.fields) {
        const field = available.get(fieldGrant.path)
        if (!field?.content?.public || paths.has(fieldGrant.path) || fieldGrant.filter && !field.content.filter?.length || fieldGrant.sort && field.content.sort !== true || fieldGrant.search && field.content.search !== true) {
          throw new OperationError('INVALID_OPERATION', `Field "${fieldGrant.path}" is not explicitly public with the requested query capabilities.`)
        }
        paths.add(fieldGrant.path)
      }
    }
  }

  function secretFieldPaths(fields: readonly CompiledField[]): string[] {
    return fields.flatMap(field => {
      return [field.path, ...secretFieldPaths(field.fields ?? []), ...(field.blocks ?? []).flatMap(block => secretFieldPaths(block.fields))]
    })
  }

  const canPurgeTrash = () => !production && options.allowLocalMutations === true &&
    Boolean(runtime.database?.documents.integrity?.permanentDeletion)
  const canSearchDashboard = () => !production && options.allowLocalSearch === true
  const editorialFeed = !production && options.allowLocalEditorialFeed === true
    ? runtime.database?.editorialFeed : undefined

  const presetStore = !production && options.allowLocalMutations && options.allowQueryPlayground
    ? runtime.database?.queryPresets : undefined
  const installation = presetStore?.installation().catch(() => undefined)
  const dashboardI18n = resolveDashboardI18n(runtime.config.dashboard?.i18n, runtime.modules.ordered)
  const models = new Map(runtime.schema.models.map(model => [model.id, projectModel(model, runtime.schema.models)]))
  // The trusted Playground is the only caller that grants all configured editorial fields.
  const searchGrants = runtime.schema.models.flatMap(model => model.search ? [{
    model: model.id, fields: [...model.search.fields.map(field => field.path), ...(model.search.filename ? [searchFilename] : [])],
    matchIdentity: true, ids: 'all' as const,
  }] : [])

  app.use('/api/admin/*', async (context, next) => {
    const host = context.req.header('host') ?? ''
    if (!acceptHost(host)) return errorResponse(context, 403, 'HOST_REJECTED', 'The request Host does not match the application origin.')
    const origin = context.req.header('origin')
    if (context.req.method !== 'GET' && context.req.method !== 'HEAD') {
      const path = new URL(context.req.url).pathname
      const setupRequest = path === '/api/admin/setup' || path === '/api/admin/setup/administrator'
      const authorizedSetup = setupRequest && setupToken !== undefined && hasSetupCredential(context.req.raw, setupToken)
      if (setupRequest && !authorizedSetup) return errorResponse(context, 403, 'SETUP_AUTHORITY_REQUIRED', 'Project initialization requires the operator-provisioned setup credential.')
      const readOnlyPlanning = path === '/api/admin/management/v1/configuration/plan'
      const jobAdministration = /^\/api\/admin\/management\/v1\/(?:jobs\/[^/]+\/(?:cancel|retry)|content-transfer\/jobs\/[^/]+\/cancel|schedules(?:\/[^/]+(?:\/active)?)?)$/.test(path)
      // Deciding on a connection request changes no content, so a read-only installation can still connect read-only clients.
      const consentDecision = path === '/api/admin/oauth/consent'
      // Layout preferences are personal Dashboard settings, not content, so they stay editable on a read-only installation.
      const layoutPreference = path.startsWith('/api/admin/layouts/')
      const tablePerspective = path.startsWith('/api/admin/perspectives/') || path === '/api/admin/notifications/read-state' || path === '/api/admin/notification-preferences'
      if (!authorizedSetup && !readOnlyPlanning && !consentDecision && !layoutPreference && !jobAdministration && !tablePerspective && !options.allowLocalMutations) return errorResponse(context, 403, 'MUTATIONS_DISABLED', 'Dashboard content mutations are disabled for this installation.')
      if (authorizedSetup && path === '/api/admin/setup' && (await runtime.project.get()).initialized) return errorResponse(context, 409, 'PROJECT_ALREADY_INITIALIZED', 'This project is already initialized. The setup credential can no longer be used.')
      if (!origin) return errorResponse(context, 403, 'ORIGIN_REQUIRED', 'Mutation requests require a same-origin Origin header.')
      const fetchSite = context.req.header('sec-fetch-site')
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return errorResponse(context, 403, 'ORIGIN_REJECTED', 'Cross-origin mutation requests are not accepted.')
      const uploadRequest = context.req.method === 'POST' && (/\/models\/[^/]+\/assets$/.test(path) || /\/management\/v1\/media\/[^/]+\/upload$/.test(path) || /\/management\/v1\/media\/[^/]+\/[^/]+\/renditions$/.test(path) || /\/management\/v1\/models\/[^/]+\/content-transfer\/(inspect|validate|import|import-job)$/.test(path))
      const contentType = context.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (!uploadRequest && contentType !== 'application/json') return errorResponse(context, 415, 'JSON_REQUIRED', 'Mutation requests must use application/json.')
      const contentLengthHeader = context.req.header('content-length')
      const transferUpload = /\/content-transfer\/(inspect|validate|import|import-job)$/.test(path)
      if (contentLengthHeader !== undefined && (!/^\d+$/.test(contentLengthHeader) || Number(contentLengthHeader) > (transferUpload ? 17 * 1024 * 1024 : uploadRequest ? 100 * 1024 * 1024 : 1_048_576))) return errorResponse(context, 413, 'REQUEST_TOO_LARGE', 'The request exceeds its size limit.')
    }
    if (origin) {
      try {
        const parsed = new URL(origin)
        if (parsed.origin !== (originPolicy?.origin ?? `http://${host.toLowerCase()}`) || origin !== parsed.origin) return errorResponse(context, 403, 'ORIGIN_REJECTED', 'The request Origin does not match the Dashboard origin.')
      } catch {
        return errorResponse(context, 403, 'ORIGIN_REJECTED', 'The request Origin is invalid.')
      }
    }
    await next()
  })

  // Authorization gate. Everything under /api/admin requires an authenticated administrator, except the bootstrap
  // (which answers only with what a signed-out browser needs) and the token-protected setup routes. A missing session is
  // 401, a valid session without an administrator grant is 403. Loopback, Origin and DASHBOARD_LOCAL_MUTATIONS above
  // only restrict further; none of them grants identity.
  const publicAdminPaths = new Set(['/api/admin/bootstrap', '/api/admin/setup', '/api/admin/setup/administrator'])
  const canonicalLocale = (value: unknown): string | undefined => { try { return typeof value === 'string' ? Intl.getCanonicalLocales(value)[0] : undefined } catch { return undefined } }
  /** Machine credentials may only call classified Management operations, and only within their permissions, models and locales. */
  async function authorizeRestricted(context: { req: { raw: Request; method: string } }, principal: RestrictedPrincipal): Promise<AccessDecision> {
    const url = new URL(context.req.raw.url)
    const matched = matchManagementOperation(context.req.method, url.pathname)
    // Dashboard routes, setup and anything unclassified stay with signed-in administrators.
    if (!matched) return { allowed: false, reason: 'This route is available to signed-in administrators only.' }
    const rule = matched.operation.access
    if (rule.humanOnly) return { allowed: false, reason: 'This operation requires a signed-in user.' }
    let body: Record<string, unknown> = {}
    if (!matched.operation.multipartBody && (rule.locale === 'body' || rule.locales || rule.shared || rule.fieldAccess || principal.type === 'machine' && principal.kind === 'secret' && principal.access.fields !== undefined && ['POST', 'PUT', 'PATCH'].includes(context.req.method))) {
      const length = Number(context.req.raw.headers.get('content-length') ?? 0)
      if (length <= 1_048_576) {
        try { const parsed: unknown = JSON.parse(await context.req.raw.clone().text()); if (isRecord(parsed)) body = parsed } catch { /* the handler answers invalid JSON */ }
      }
    }
    const locale = rule.locale === 'query' ? canonicalLocale(url.searchParams.get('locale')) : rule.locale === 'path' ? canonicalLocale(matched.params.locale) : rule.locale === 'body' ? canonicalLocale(body.locale) : undefined
    const locales = rule.locales ? [canonicalLocale(body.sourceLocale), canonicalLocale(body.targetLocale)].filter((value): value is string => value !== undefined) : undefined
    const fieldPermissions = rule.fieldAccess && matched.params.model
      ? translationFieldPermissions(runtime, matched.operation.id, matched.params.model, body)
      : undefined
    const grantedFieldPermissions = rule.fieldAccess && principal.type === 'machine' && principal.kind === 'secret' && principal.access.fields !== undefined && matched.params.model
      ? secretFieldPermissions(matched.params.model, runtime.schema.models.find(model => model.id === matched.params.model)?.fields ?? [], principal.access.fields.find(grant => grant.model === matched.params.model)?.fields ?? [], runtime.schema.models, principal.access.fields, principal.access.models)
      : undefined
    const decision = authorizeAccess(principal, rule, {
      ...(matched.params.model ? { model: matched.params.model } : {}),
      ...(locale ? { locale } : {}), ...(locales ? { locales } : {}),
      ...(fieldPermissions ? { fieldPermissions } : {}),
      ...(grantedFieldPermissions ? { grantedFieldPermissions } : {}),
      ...(url.searchParams.get('stage') ? { stage: url.searchParams.get('stage')! } : {}),
      ...(rule.mediaModels ? { models: (url.searchParams.get('models') ?? '').split(',').filter(Boolean) } : {}),
      ...(typeof body.scope === 'string' ? { scope: body.scope } : {}), includeShared: body.includeShared === true,
    })
    if (!decision.allowed || principal.type !== 'machine' || principal.kind !== 'secret' || principal.access.fields === undefined) return decision
    if (rule.permission === 'transfer:import' || rule.permission === 'transfer:export') return decision
    const fieldGrants = principal.access.fields
    const operation = matched.operation.id
    if (operation === 'listTrash') {
      const modelId = url.searchParams.get('model')
      const model = modelId && runtime.schema.models.find(candidate => candidate.id === modelId)
      if (!model || model.upload || model.singleton || !roleHasEveryFieldGrant(model.id, model.fields,
        secretFieldPermissions(model.id, model.fields, principal.access.fields.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, principal.access.fields, principal.access.models), 'read')) {
        return { allowed: false, reason: 'Secret Key Trash reads require one model and read grants for every field.' }
      }
      return { allowed: true }
    }
    if (operation === 'listMedia') {
      const modelIds = (url.searchParams.get('models') ?? '').split(',').filter(Boolean)
      if (!modelIds.length || modelIds.some(id => {
        const model = runtime.schema.models.find(candidate => candidate.id === id)
        return !model?.upload || !roleHasEveryFieldGrant(model.id, model.fields,
          secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, principal.access.models), 'read')
      })) return { allowed: false, reason: 'Secret Key Media reads require explicit upload models and read grants for every asset field.' }
      return { allowed: true }
    }
    if (operation === 'getMediaUsage') {
      const allReadable = runtime.schema.models.every(model => roleHasEveryFieldGrant(model.id, model.fields,
        secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, principal.access.models), 'read'))
      return allReadable ? { allowed: true } : { allowed: false, reason: 'Media usage reads require read grants for every field in every model.' }
    }
    if (!matched.params.model) {
      if (operation === 'listDocumentDependencies' || operation === 'previewDocumentImpact') {
        const allReadable = runtime.schema.models.every(model => roleHasEveryFieldGrant(model.id, model.fields,
          secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, principal.access.models), 'read'))
        return allReadable ? { allowed: true } : { allowed: false, reason: 'This cross-model operation requires read grants for every field in every model.' }
      }
      return decision
    }
    const model = runtime.schema.models.find(candidate => candidate.id === matched.params.model)
    if (!model) return { allowed: false, reason: 'The credential model no longer exists.' }
    const grants = secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, principal.access.models)
    if (operation === 'listDocuments') {
      const readable = new Set(roleReadableFields(model.id, model.fields, grants))
      const requested = url.searchParams.get('fields')?.split(',') ?? [...readable]
      if (requested.some(field => !readable.has(field))) return { allowed: false, reason: 'The Secret Key cannot read one or more requested fields.' }
      let where: Where | undefined
      try { where = url.searchParams.has('where') ? parseWhereParameter(url.searchParams.get('where')!) : undefined }
      catch { return { allowed: false, reason: 'The Secret Key query filter is invalid.' } }
      if (where && [...whereFieldNames(where)].some(path => !isRoleQueryablePath(model.id, model.fields, path, grants))) return { allowed: false, reason: 'The Secret Key cannot filter by one or more fields.' }
      const sort = url.searchParams.get('sort')?.split(',') ?? []
      if (sort.some(value => { const path = value.startsWith('-') ? value.slice(1) : value; return !['id', 'createdAt', 'updatedAt'].includes(path) && !isRoleQueryablePath(model.id, model.fields, path, grants) })) {
        return { allowed: false, reason: 'The Secret Key cannot sort by one or more fields.' }
      }
      if (containsReadableRelationship(model.id, model.fields, grants) && !roleCanReadRelationshipTargets(model.fields, runtime.schema.models, allSecretFieldPermissions(runtime.schema.models, principal))) {
        return { allowed: false, reason: 'Relationship projections require read grants on every target model and field.' }
      }
      return { allowed: true }
    }
    if (operation === 'getDocument' || operation === 'getSingleton') {
      if (containsReadableRelationship(model.id, model.fields, grants) && !roleCanReadRelationshipTargets(model.fields, runtime.schema.models, allSecretFieldPermissions(runtime.schema.models, principal))) {
        return { allowed: false, reason: 'Relationship projections require read grants on every target model and field.' }
      }
      return { allowed: true }
    }
    if (operation === 'createDocument' || operation === 'updateDocument' || operation === 'saveSingleton') {
      if (!isRecord(body.data)) return { allowed: false, reason: 'A Secret Key content write requires a data object.' }
      const localizedScope = body.scope === 'localized' ? true : body.scope === 'shared' ? false : undefined
      for (const [key, value] of Object.entries(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        if (!field || localizedScope !== undefined && field.localized !== localizedScope ||
          !authorizeRoleFieldWrite(model.id, field, value, grants, field.name, undefined, localizedScope)) {
          return { allowed: false, reason: `The Secret Key cannot write the ${key} field or one of its nested fields.` }
        }
      }
      return { allowed: true }
    }
    if (operation === 'updateMediaMetadata') {
      if (!isRecord(body.data)) return { allowed: false, reason: 'A Secret Key media update requires a data object.' }
      for (const [key, value] of Object.entries(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        if (!field || !authorizeRoleFieldWrite(model.id, field, value, grants)) return { allowed: false, reason: `The Secret Key cannot write the ${key} asset field or one of its nested fields.` }
      }
      return { allowed: true }
    }
    if (operation === 'uploadMediaFile' || operation === 'createMediaRendition' || operation === 'downloadMediaFile' || operation === 'deleteMedia') return { allowed: true }
    if (operation === 'publishDocument' || operation === 'publishAllDocumentLocales') {
      return roleHasEveryFieldGrant(model.id, model.fields, grants, 'read') && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
        ? { allowed: true }
        : { allowed: false, reason: 'Publishing requires read and write grants for every model field.' }
    }
    if (operation === 'unpublishDocument') return { allowed: true }
    if (operation === 'getDocumentLocalization' || operation === 'getDocumentQuality' || operation === 'getDocumentLifecycle' || operation === 'getDocumentRevision' || operation === 'listDocumentRevisions') {
      return roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')
        ? { allowed: true }
        : { allowed: false, reason: 'This operation returns model-wide content and requires read grants for every field.' }
    }
    if (rule.permission === 'documents:delete' || rule.permission === 'trash:write' || rule.permission === 'revisions:restore') {
      return roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
        ? { allowed: true }
        : { allowed: false, reason: 'This operation may replace or restore model content and requires write grants for every field.' }
    }
    if (rule.permission === 'documents:read' || rule.permission === 'revisions:read' || rule.permission === 'references:read' || rule.permission === 'media:read') {
      return roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')
        ? { allowed: true }
        : { allowed: false, reason: 'This operation may expose model content and requires read grants for every field.' }
    }
    return { allowed: false, reason: 'This Management operation is not available with a field-restricted Secret Key.' }
  }
  /**
   * Role users are admitted only to explicitly classified, safe Management operations. Until the rest of the operation
   * surface has field, locale, relationship and module visibility policies, it stays Super Admin-only.
   */
  async function authorizeRoleManagement(context: { req: { raw: Request; method: string } }, principal: HumanPrincipal): Promise<AccessDecision> {
    const url = new URL(context.req.raw.url)
    if (context.req.method === 'POST' && url.pathname === '/api/admin/media/delete') {
      const body = await readBoundedJson(context.req.raw, 1_048_576)
      if (!isRecord(body) || !Array.isArray(body.assets) || body.assets.length < 1 || body.assets.length > 100) {
        return { allowed: false, reason: 'Media deletion requires 1 to 100 explicit asset identities.' }
      }
      const grant = authorizeHumanPermissions(principal, ['media:delete'])
      if (!grant.allowed) return grant
      for (const asset of body.assets) {
        if (!isRecord(asset) || typeof asset.model !== 'string' || typeof asset.id !== 'string') {
          return { allowed: false, reason: 'Every media deletion item must name a model and asset id.' }
        }
        const model = runtime.schema.models.find(candidate => candidate.id === asset.model)
        if (!model?.upload || !authorizeHumanPermissions(principal, [`model.${permissionSegment(model.id)}:delete`]).allowed) {
          return { allowed: false, reason: 'The user cannot delete one or more selected assets.' }
        }
      }
      return { allowed: true }
    }
    const matched = matchManagementOperation(context.req.method, url.pathname)
    if (!matched) return { allowed: false, reason: 'This route remains available to the protected Super Admin only.' }
    const rule = matched.operation.access
    if (matched.operation.id === 'listEditorialCalendar') {
      const required = ['publication:schedule-manage', 'documents:read']
      const modelId = url.searchParams.get('model')
      if (modelId) required.push(`model.${permissionSegment(modelId)}:read`)
      return authorizeHumanPermissions(principal, required)
    }
    if (matched.operation.id === 'lookupActiveIdentities') {
      if (principal.type !== 'user') return { allowed: false, reason: 'Identity directory lookup requires a signed-in human user.' }
      const modelId = url.searchParams.get('model')
      const path = url.searchParams.get('field')
      const model = runtime.schema.models.find(candidate => candidate.id === modelId)
      const field = model && path ? nativeUserReferencePermission(model.fields, path) : undefined
      if (!model || !field) return { allowed: false, reason: 'Identity lookup requires a registered native user-reference field.' }
      const modelWrite = authorizeHumanPermissions(principal,
        [`model.${permissionSegment(model.id)}:create`, `model.${permissionSegment(model.id)}:update`], true)
      if (!modelWrite.allowed) return modelWrite
      return authorizeHumanPermissions(principal, [fieldPermissionId(model.id, field.path, 'write', field.block)])
    }
    if (matched.operation.id === 'getOwnProfile' || matched.operation.id === 'updateOwnProfile') return { allowed: true }
    if (['getContentTransferJob', 'cancelContentTransferJob', 'downloadContentTransferJob'].includes(matched.operation.id)) {
      return authorizeHumanPermissions(principal, ['transfer:import', 'transfer:export'], true)
    }
    if (rule.permission === 'human') return { allowed: false, reason: 'This operation is available to the protected Super Admin only.' }
    if (rule.humanOnly) return authorizeHumanPermissions(principal, [rule.permission])
    if (matched.operation.id.startsWith('listAccessTeam') || matched.operation.id === 'listAssignableTeamRoles' || matched.operation.id === 'listAccessRoleTeams' || matched.operation.id === 'listAccessUserTeams' ||
      matched.operation.id === 'createAccessTeam' || matched.operation.id === 'updateAccessTeam' || matched.operation.id === 'deleteAccessTeam' ||
      matched.operation.id === 'changeAccessTeamMembers' || matched.operation.id === 'changeAccessTeamRoles' || matched.operation.id === 'changeAccessUserTeams') {
      return authorizeHumanPermissions(principal, [rule.permission])
    }
    if (matched.operation.id === 'listModels' || matched.operation.id === 'getModel' ||
      matched.operation.id === 'getProject' || matched.operation.id === 'listAccessPermissions' || matched.operation.id === 'getOpenApi') {
      return authorizeHumanPermissions(principal, [rule.permission])
    }
    if (rule.permission === 'transfer:import' || rule.permission === 'transfer:export') {
      return authorizeHumanPermissions(principal, [rule.permission])
    }
    const operationId = matched.operation.id
    if (operationId === 'translateField' || operationId === 'translateDocument' || operationId === 'translateMissing') {
      const modelId = matched.params.model
      const model = modelId ? runtime.schema.models.find(candidate => candidate.id === modelId) : undefined
      if (!model) return { allowed: false, reason: 'The translation model is unavailable.' }
      const body = await readBoundedJson(context.req.raw, 1_048_576)
      if (!isRecord(body)) return { allowed: false, reason: 'A translation request body is required.' }
      const fields = translationFieldPermissions(runtime, operationId, model.id, body)
      const required = ['translation:generate', 'documents:read', 'documents:write',
        `model.${permissionSegment(model.id)}:read`, `model.${permissionSegment(model.id)}:update`,
        ...fields.flatMap(field => [field.read, field.write])]
      return authorizeHumanPermissions(principal, required)
    }
    const mediaOperations = new Set(['listMedia', 'getMediaMetadata', 'getMediaUsage', 'listMediaRenditions', 'createMediaRendition',
      'downloadMediaFile', 'uploadMediaFile', 'updateMediaMetadata', 'deleteMedia'])
    if (mediaOperations.has(operationId)) {
      const needs: 'media:read' | 'media:write' | 'media:delete' = operationId === 'uploadMediaFile' || operationId === 'createMediaRendition' || operationId === 'updateMediaMetadata'
        ? 'media:write' : operationId === 'deleteMedia' ? 'media:delete' : 'media:read'
      const mediaGrant = authorizeHumanPermissions(principal, [needs])
      if (!mediaGrant.allowed) return mediaGrant
      if (operationId === 'listMedia') {
        const selected = (url.searchParams.get('models') ?? '').split(',').filter(Boolean)
        if (!selected.length || new Set(selected).size !== selected.length) return { allowed: false, reason: 'Role-authorized Media queries must name unique upload collections.' }
        for (const id of selected) {
          const model = runtime.schema.models.find(candidate => candidate.id === id)
          if (!model?.upload || !authorizeHumanPermissions(principal, [`model.${permissionSegment(id)}:read`]).allowed) {
            return { allowed: false, reason: 'The user cannot read one or more selected upload collections.' }
          }
          if (!roleHasEveryFieldGrant(id, model.fields, principal.permissions, 'read')) {
            return { allowed: false, reason: 'Media catalogs require read grants for every asset metadata field.' }
          }
        }
        return { allowed: true }
      }
      const model = runtime.schema.models.find(candidate => candidate.id === matched.params.model)
      if (!model?.upload) return { allowed: false, reason: 'Media access requires an upload collection.' }
      const action = operationId === 'uploadMediaFile' ? 'create' : operationId === 'deleteMedia' ? 'delete' : operationId === 'updateMediaMetadata' || operationId === 'createMediaRendition' ? 'update' : 'read'
      const modelGrant = authorizeHumanPermissions(principal, [`model.${permissionSegment(model.id)}:${action}`])
      if (!modelGrant.allowed) return modelGrant
      if (action === 'read' && !roleHasEveryFieldGrant(model.id, model.fields, principal.permissions, 'read')) {
        return { allowed: false, reason: 'Media reads require read grants for every asset metadata field.' }
      }
      if (operationId === 'getMediaUsage') {
        if (!authorizeHumanPermissions(principal, ['references:read']).allowed ||
          runtime.schema.models.some(candidate => candidate.upload && !authorizeHumanPermissions(principal, ['media:read']).allowed ||
            !authorizeHumanPermissions(principal, [`model.${permissionSegment(candidate.id)}:read`]).allowed ||
            !roleHasEveryFieldGrant(candidate.id, candidate.fields, principal.permissions, 'read'))) {
          return { allowed: false, reason: 'Media usage spans models and requires read access to every model and references.' }
        }
      }
      if (operationId === 'getMediaMetadata' && !roleHasEveryFieldGrant(model.id, model.fields, principal.permissions, 'read')) {
        return { allowed: false, reason: 'Media metadata requires read grants for every asset field.' }
      }
      if (operationId === 'updateMediaMetadata') {
        const body = await readBoundedJson(context.req.raw, 1_048_576)
        if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'A role-authorized metadata update requires a data object.' }
        for (const [key, value] of Object.entries(body.data)) {
          const field = model.fields.find(candidate => candidate.name === key)
          if (!field || !authorizeRoleFieldWrite(model.id, field, value, principal.permissions)) {
            return { allowed: false, reason: `The user cannot write the ${key} asset field or one of its nested fields.` }
          }
        }
      }
      return { allowed: true }
    }
    if (operationId === 'listTrash') {
      const modelId = url.searchParams.get('model')
      if (!modelId) return { allowed: false, reason: 'Role-authorized Trash queries must name one permitted model.' }
      const model = runtime.schema.models.find(candidate => candidate.id === modelId)
      if (!model || model.upload || model.singleton || model.hierarchy || model.fields.some(field => !isRoleSupportedField(field))) {
        return { allowed: false, reason: 'This model does not have a supported role-authorized Trash policy.' }
      }
      const trashRead = authorizeHumanPermissions(principal, [rule.permission])
      if (!trashRead.allowed) return trashRead
      const modelRead = authorizeHumanPermissions(principal, [`model.${permissionSegment(model.id)}:read`])
      if (!modelRead.allowed) return modelRead
      if (!roleHasEveryFieldGrant(model.id, model.fields, principal.permissions, 'read')) {
        return { allowed: false, reason: 'Trash titles require read access to every field in this model.' }
      }
      return { allowed: true }
    }
    if (!['listDocuments', 'getDocument', 'createDocument', 'updateDocument',
      'getSingleton', 'saveSingleton',
      'getDocumentLocalization', 'getDocumentQuality', 'getDocumentLifecycle', 'listDocumentRevisions',
      'getDocumentRevision', 'restoreDocumentRevision', 'publishDocument', 'publishAllDocumentLocales',
      'unpublishDocument', 'discardDocumentDraft', 'trashDocument', 'restoreTrashedDocument', 'previewDocumentImpact',
      'createDocumentLocale', 'deleteDocumentLocale'].includes(operationId)) {
      return { allowed: false, reason: 'This Management operation does not yet have a complete human visibility policy.' }
    }
    const modelId = matched.params.model
    const model = runtime.schema.models.find(candidate => candidate.id === modelId)
    if (!model || model.hierarchy || model.fields.some(field => !isRoleSupportedField(field))) {
      return { allowed: false, reason: 'Role-based content requires supported scalar or structured fields without hierarchy or upload behavior.' }
    }
    if (!roleCanReadRelationshipTargets(model.fields, runtime.schema.models, principal.permissions)) {
      return { allowed: false, reason: 'Relationship access requires read grants for every referenced model and its fields.' }
    }
    const hasModelGrant = (action: string, corePermission: string) => authorizeHumanPermissions(principal, [corePermission, `model.${permissionSegment(model.id)}:${action}`], true)
    const requireAllFields = (action: 'read' | 'write') => roleHasEveryFieldGrant(model.id, model.fields, principal.permissions, action)
    if (model.upload && (operationId === 'getDocument' || operationId === 'updateDocument')) {
      const mediaGrant = authorizeHumanPermissions(principal, [operationId === 'getDocument' ? 'media:read' : 'media:write'])
      if (!mediaGrant.allowed) return mediaGrant
      const actionGrant = authorizeHumanPermissions(principal, [`model.${permissionSegment(model.id)}:${operationId === 'getDocument' ? 'read' : 'update'}`])
      if (!actionGrant.allowed) return actionGrant
      if (operationId === 'getDocument') {
        if (!requireAllFields('read')) return { allowed: false, reason: 'Reading asset records requires read grants for every asset field.' }
        return { allowed: true }
      }
      const body = await readBoundedJson(context.req.raw, 1_048_576)
      if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'Asset metadata writes require a data object.' }
      for (const [key, value] of Object.entries(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        if (!field || !authorizeRoleFieldWrite(model.id, field, value, principal.permissions)) {
          return { allowed: false, reason: `The user cannot write the ${key} asset field or one of its nested fields.` }
        }
      }
      return { allowed: true }
    }
    if (model.upload) return { allowed: false, reason: 'Upload collections are available only through the Media operations.' }
    if (operationId === 'getSingleton') {
      if (!model.singleton) return { allowed: false, reason: 'Singleton access requires a singleton model.' }
      const grant = hasModelGrant('read', rule.permission)
      if (!grant.allowed) return grant
      if (!requireAllFields('read')) return { allowed: false, reason: 'Reading a singleton requires read grants for every field.' }
      if (model.localization !== 'none' && !canonicalLocale(url.searchParams.get('locale')) && url.searchParams.get('workspace') !== 'all') {
        return { allowed: false, reason: 'Localized singleton reads require an explicit locale or all-locales workspace.' }
      }
      if (url.searchParams.get('stage') === 'published' && (!model.publishing ||
        !authorizeHumanPermissions(principal, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed)) {
        return { allowed: false, reason: 'Published singleton reads require publication access for this model.' }
      }
      if (model.localization !== 'none' && url.searchParams.get('locale')) {
        const locale = canonicalLocale(url.searchParams.get('locale'))
        if (!locale || !(await runtime.project.get()).locales.some(entry => entry.code === locale)) {
          return { allowed: false, reason: 'The requested singleton locale is not registered.' }
        }
      }
      return { allowed: true }
    }
    if (operationId === 'saveSingleton') {
      if (!model.singleton) return { allowed: false, reason: 'Singleton writes require a singleton model.' }
      const body = await readBoundedJson(context.req.raw, 1_048_576)
      if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'A singleton write requires a data object.' }
      const grant = hasModelGrant('update', rule.permission)
      if (!grant.allowed) return grant
      const scope = body.scope
      if (model.localization === 'none' && (scope !== undefined || body.locale !== undefined)) {
        return { allowed: false, reason: 'A nonlocalized singleton does not accept locale or scope overrides.' }
      }
      if (model.localization !== 'none' && scope !== undefined && scope !== 'localized' && scope !== 'shared') {
        return { allowed: false, reason: 'Singleton writes require a valid shared or localized scope.' }
      }
      if ((scope === 'shared' && body.locale !== undefined) || (scope === 'localized' && !canonicalLocale(body.locale))) {
        return { allowed: false, reason: 'Singleton write locale and scope do not match.' }
      }
      if (typeof body.locale === 'string') {
        const locale = canonicalLocale(body.locale)
        if (!locale || !(await runtime.project.get()).locales.some(entry => entry.code === locale)) {
          return { allowed: false, reason: 'The requested singleton locale is not registered.' }
        }
      }
      for (const [key, value] of Object.entries(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        const localizedScope = scope === 'shared' ? false : scope === 'localized' ? true : model.localization === 'none' ? undefined : field?.localized
        if (!field || localizedScope !== undefined && field.localized !== localizedScope ||
          !authorizeRoleFieldWrite(model.id, field, value, principal.permissions, field.name, undefined, localizedScope)) {
          return { allowed: false, reason: `The user cannot write the ${key} singleton field or one of its nested fields.` }
        }
      }
      return { allowed: true }
    }
    if (operationId === 'getDocumentQuality' || operationId === 'getDocumentLifecycle' || operationId === 'listDocumentRevisions' ||
      operationId === 'getDocumentRevision' || operationId === 'restoreDocumentRevision' || operationId === 'publishDocument' ||
      operationId === 'publishAllDocumentLocales' || operationId === 'unpublishDocument' || operationId === 'discardDocumentDraft' ||
      operationId === 'trashDocument' || operationId === 'restoreTrashedDocument' || operationId === 'getDocumentLocalization' || operationId === 'previewDocumentImpact' ||
      operationId === 'createDocumentLocale' || operationId === 'deleteDocumentLocale') {
      const permission = rule.permission
      const impact = operationId === 'previewDocumentImpact' ? url.searchParams.get('operation') : undefined
      if (operationId === 'previewDocumentImpact' && !['publish', 'publish-all', 'unpublish', 'trash', 'restore'].includes(impact ?? '')) {
        return { allowed: false, reason: 'Unsupported impact previews require Super Admin authorization.' }
      }
      const action = operationId === 'publishDocument' || operationId === 'publishAllDocumentLocales' || impact === 'publish' || impact === 'publish-all' ? 'publish'
        : operationId === 'unpublishDocument' || impact === 'unpublish' ? 'unpublish'
          : operationId === 'trashDocument' || impact === 'trash' ? 'delete'
            : operationId === 'restoreTrashedDocument' || impact === 'restore' || operationId === 'restoreDocumentRevision' ? 'update'
              : operationId === 'discardDocumentDraft' || operationId === 'deleteDocumentLocale' ? 'delete'
                : operationId === 'createDocumentLocale' ? 'update' : 'read'
      const separateModelAction = operationId === 'listDocumentRevisions' || operationId === 'getDocumentRevision' ||
        operationId === 'restoreDocumentRevision' || operationId === 'publishDocument' || operationId === 'publishAllDocumentLocales' ||
        operationId === 'unpublishDocument' || operationId === 'trashDocument' || operationId === 'restoreTrashedDocument' ||
        operationId === 'previewDocumentImpact'
      let grant = hasModelGrant(action, permission)
      if (separateModelAction) {
        grant = authorizeHumanPermissions(principal, [permission])
        if (grant.allowed) grant = authorizeHumanPermissions(principal, [`model.${permissionSegment(model.id)}:${action}`])
      }
      if (grant.allowed && operationId === 'previewDocumentImpact') {
        const impactPermission = impact === 'publish' || impact === 'publish-all' ? 'publication:publish'
          : impact === 'unpublish' ? 'publication:unpublish' : 'trash:write'
        grant = authorizeHumanPermissions(principal, [impactPermission])
      }
      if (!grant.allowed) return grant
      if ((operationId.includes('Revision') || operationId === 'restoreDocumentRevision') && !model.publishing) {
        return { allowed: false, reason: 'Revision operations require a publishing model.' }
      }
      if ((operationId.startsWith('publish') || operationId === 'unpublishDocument' || operationId === 'getDocumentLifecycle') && !model.publishing) {
        return { allowed: false, reason: 'Publication operations require a publishing model.' }
      }
      if ((operationId === 'getDocumentLocalization' || operationId === 'publishAllDocumentLocales') && model.localization === 'none') {
        return { allowed: false, reason: 'This model has no locale variants.' }
      }
      if (operationId === 'getDocumentRevision' && !requireAllFields('read') ||
        operationId === 'restoreDocumentRevision' && !requireAllFields('write') ||
        (operationId === 'publishDocument' || operationId === 'publishAllDocumentLocales') && !requireAllFields('write') ||
        operationId === 'previewDocumentImpact' && (impact === 'publish' || impact === 'publish-all') && !requireAllFields('write') ||
        operationId === 'getDocumentLocalization' && !requireAllFields('read') ||
        operationId === 'getDocumentQuality' && !requireAllFields('read') ||
        operationId === 'previewDocumentImpact' && (impact === 'trash' || impact === 'restore') && (!requireAllFields('read') || !requireAllFields('write')) ||
        (operationId === 'trashDocument' || operationId === 'restoreTrashedDocument' || operationId === 'discardDocumentDraft') && !requireAllFields('write')) {
        return { allowed: false, reason: 'This operation exposes or changes the full document and requires grants for every field.' }
      }
      if (operationId === 'publishAllDocumentLocales' || operationId === 'getDocumentLocalization') {
        const stage = url.searchParams.get('stage')
        if (stage === 'published' && !authorizeHumanPermissions(principal, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed) {
          return { allowed: false, reason: 'Reading every locale at the published stage requires publication access for this model.' }
        }
      }
      if ((operationId === 'createDocumentLocale' || operationId === 'deleteDocumentLocale') && model.localization === 'none') {
        return { allowed: false, reason: 'Locale variants require a localized model.' }
      }
      if (operationId === 'createDocumentLocale') {
        const body = await readBoundedJson(context.req.raw, 1_048_576)
        if (!isRecord(body) || !isRecord(body.data) || !canonicalLocale(body.locale)) return { allowed: false, reason: 'Creating a locale variant requires one locale and a data object.' }
        for (const [key, value] of Object.entries(body.data)) {
          const field = model.fields.find(candidate => candidate.name === key)
          if (!field || !authorizeRoleFieldWrite(model.id, field, value, principal.permissions, field.name, undefined, true)) {
            return { allowed: false, reason: `The user cannot write the localized ${key} field or one of its nested fields.` }
          }
        }
      }
      if (operationId === 'deleteDocumentLocale' && !requireAllFields('write')) {
        return { allowed: false, reason: 'Deleting a locale variant requires write access to every model field.' }
      }
      return { allowed: true }
    }
    if ((operationId === 'listDocuments' || operationId === 'createDocument') && model.singleton) {
      return { allowed: false, reason: 'This operation requires a collection model.' }
    }
    if (model.localization === 'none' && url.searchParams.has('locale')) {
      return { allowed: false, reason: 'This model does not accept a locale override.' }
    }
    if (url.searchParams.get('stage') === 'published' && (!model.publishing ||
      !authorizeHumanPermissions(principal, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed)) {
      return { allowed: false, reason: 'Published content requires publication access for this model.' }
    }
    if (model.localization !== 'none') {
      const allLocales = url.searchParams.get('workspace') === 'all' || url.searchParams.get('allLocales') === 'true'
      const locale = canonicalLocale(url.searchParams.get('locale'))
      if (!locale && !allLocales) return { allowed: false, reason: 'Role-authorized reads of localized content require one explicit locale or the all-locales workspace.' }
      const project = await runtime.project.get()
      if (locale && !project.locales.some(entry => entry.code === locale)) return { allowed: false, reason: 'The requested locale is not registered.' }
      if (allLocales && !roleHasEveryFieldGrant(model.id, model.fields, principal.permissions, 'read')) {
        return { allowed: false, reason: 'The all-locales workspace requires read grants for every model field.' }
      }
    }
    if (operationId === 'createDocument' || operationId === 'updateDocument') {
      const body = await readBoundedJson(context.req.raw, 1_048_576)
      if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'A role-authorized content write requires a data object.' }
      if (body.includeShared !== undefined) return { allowed: false, reason: 'Role-authorized writes cannot override shared-field inclusion.' }
      if (model.localization === 'none' && (body.locale !== undefined || body.scope !== undefined)) {
        return { allowed: false, reason: 'This model does not accept locale or scope overrides.' }
      }
      if (model.localization !== 'none') {
        if (operationId === 'createDocument') {
          const locale = canonicalLocale(body.locale)
          if (!locale) return { allowed: false, reason: 'Creating a localized document requires one explicit locale.' }
        } else if (body.scope !== 'shared' && body.scope !== 'localized') {
          return { allowed: false, reason: 'Updating localized content requires an explicit shared or localized scope.' }
        }
        if (body.scope === 'shared' && body.locale !== undefined) return { allowed: false, reason: 'Shared-field updates must omit locale.' }
        if (body.scope === 'localized' && !canonicalLocale(body.locale)) return { allowed: false, reason: 'Localized-field updates require one explicit locale.' }
      }
      const action = operationId === 'createDocument' ? 'create' : 'update'
      const actionGrant = authorizeHumanPermissions(principal, [rule.permission, `model.${permissionSegment(model.id)}:${action}`], true)
      if (!actionGrant.allowed) return actionGrant
      for (const key of Object.keys(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        const localizedScope = body.scope === 'localized' ? true : body.scope === 'shared' ? false : undefined
        if (!field || localizedScope !== undefined && field.localized !== localizedScope ||
          !authorizeRoleFieldWrite(model.id, field, body.data[key], principal.permissions, field.name, undefined, localizedScope)) {
          return { allowed: false, reason: `The user cannot write the ${key} field or one of its nested fields.` }
        }
      }
      return { allowed: true }
    }
    const modelPermission = `model.${permissionSegment(model.id)}:read`
    const modelGrant = authorizeHumanPermissions(principal, [rule.permission, modelPermission], true)
    if (!modelGrant.allowed) return modelGrant
    const readable = roleReadableFields(model.id, model.fields, principal.permissions)
    if (readable.length !== model.fields.length || !roleHasEveryFieldGrant(model.id, model.fields, principal.permissions, 'read')) {
      return { allowed: false, reason: 'This operation returns full records and requires read access to every field in the model.' }
    }
    return { allowed: true }
  }
  // Authorization gate. Everything under /api/admin requires a trusted principal: a signed-in administrator, or a machine
  // credential with explicit permissions. Only the bootstrap (a signed-out browser receives just the sign-in state) and the
  // token-protected setup routes are open. Status mapping: 401 no valid credential (or an ambiguous session-plus-key),
  // 403 valid but not permitted, 429 key rate limit. Loopback, Origin and DASHBOARD_LOCAL_MUTATIONS above only restrict
  // further; none of them grants identity or authority.
  app.use('/api/admin/*', async (context, next) => {
    if (publicAdminPaths.has(new URL(context.req.url).pathname)) return next()
    const trusted = trustedRequests.get(context.req.raw)
    let resolved = trusted
      ? authentication.isTrustedPrincipal(trusted)
        ? { status: 'ok' as const, principal: trusted, setCookies: [] as readonly string[] }
        : { status: 'forbidden' as const }
      : await authentication.principal(context.req.raw)
    const requestUrl = new URL(context.req.raw.url)
    const ownNotifications = context.req.method === 'GET' && (/^\/api\/admin\/notifications(?:\/[a-z0-9-]+)?$/.test(requestUrl.pathname) || requestUrl.pathname === '/api/admin/notification-preferences') ||
      context.req.method === 'POST' && requestUrl.pathname === '/api/admin/notifications/read-state' ||
      context.req.method === 'PUT' && requestUrl.pathname === '/api/admin/notification-preferences'
    const personalTablePreference = /^(GET|PUT)$/.test(context.req.method) && /^\/api\/admin\/perspectives\/[^/]+$/.test(requestUrl.pathname)
    const commentRequest = /^(GET|POST)$/.test(context.req.method) && /^\/api\/admin\/models\/[^/]+\/documents\/[^/]+\/comments$/.test(requestUrl.pathname)
    if (resolved.status === 'forbidden' && !context.req.raw.headers.has('x-api-key') &&
      (personalTablePreference || ownNotifications || requestUrl.pathname.startsWith('/api/admin/management/v1/') || requestUrl.pathname.startsWith('/api/admin/models/') ||
        requestUrl.pathname.startsWith('/api/admin/media/') || requestUrl.pathname === '/api/admin/media' || requestUrl.pathname === '/api/admin/trash') && authentication.sessionIdentity) {
      const identity = await authentication.sessionIdentity(context.req.raw)
      if (identity.status === 'ok') {
        const effective = await runtime.accessManagement.resolveUser(identity.user.id)
        if (effective?.status === 'active') {
          const rolePrincipal: HumanPrincipal = Object.freeze({
            type: 'user', id: `user:${identity.user.id}`, name: identity.user.name, email: identity.user.email,
            superAdmin: false, permissions: Object.freeze([...effective.permissions]), roles: Object.freeze(effective.roles.map(role => role.id)),
          })
          let rolePath = requestUrl.pathname.replace('/api/admin/models/', '/api/admin/management/v1/models/')
            .replace(/\/documents\/([^/]+)\/translations$/, '/documents/$1/localization')
            .replace(/\/documents\/([^/]+)\/(?:activity|comparison)$/, '/documents/$1/revisions/role-check')
            .replace(/\/documents\/([^/]+)\/restore-trash$/, '/documents/$1/trash/restore')
          let roleMethod = context.req.method
          if (/^\/api\/admin\/models\/[^/]+\/documents\/[^/]+\/translate$/.test(requestUrl.pathname) && roleMethod === 'POST') {
            const body = await readBoundedJson(context.req.raw.clone(), 1_048_576)
            const mode = isRecord(body) ? body.mode : undefined
            const operation = mode === 'field' ? 'field' : mode === 'document' ? 'document' : mode === 'missing' ? 'missing' : undefined
            if (operation) rolePath = requestUrl.pathname.replace('/api/admin/models/', '/api/admin/management/v1/models/').replace(/\/translate$/, `/translation/${operation}`)
          }
          if (requestUrl.pathname === '/api/admin/media') rolePath = '/api/admin/management/v1/media'
          if (requestUrl.pathname.startsWith('/api/admin/media/')) rolePath = requestUrl.pathname.replace('/api/admin/media/', '/api/admin/management/v1/media/')
          const assetCollection = requestUrl.pathname.match(/^\/api\/admin\/models\/([^/]+)\/assets$/)
          const assetMetadata = requestUrl.pathname.match(/^\/api\/admin\/models\/([^/]+)\/assets\/([^/]+)\/(?:metadata|thumbnail)$/)
          const assetFile = requestUrl.pathname.match(/^\/api\/admin\/models\/([^/]+)\/assets\/([^/]+)$/)
          if (assetCollection && roleMethod === 'GET') {
            rolePath = '/api/admin/management/v1/media'
            const params = new URLSearchParams(requestUrl.search)
            params.set('models', assetCollection[1]!)
            requestUrl.search = params.toString()
          } else if (assetCollection && roleMethod === 'POST') {
            rolePath = `/api/admin/management/v1/media/${assetCollection[1]}/upload`
          } else if (assetMetadata) {
            rolePath = `/api/admin/management/v1/media/${assetMetadata[1]}/${assetMetadata[2]}/metadata`
          } else if (assetFile) {
            rolePath = `/api/admin/management/v1/media/${assetFile[1]}/${assetFile[2]}/file`
          }
          if (requestUrl.pathname === '/api/admin/media/delete') rolePath = requestUrl.pathname
          if (requestUrl.pathname.endsWith('/singleton') && roleMethod === 'POST') roleMethod = 'PUT'
          if (requestUrl.pathname === '/api/admin/trash') rolePath = '/api/admin/management/v1/trash'
          if (requestUrl.pathname.endsWith('/integrity') && requestUrl.searchParams.get('view') === 'impact') rolePath = rolePath.replace(/\/integrity$/, '/impact')
          if (roleMethod === 'DELETE' && /\/documents\/[^/]+$/.test(requestUrl.pathname)) {
            const body = await readBoundedJson(context.req.raw.clone(), 1_048_576)
            if (isRecord(body) && body.includeTrashReceipt === true) {
              rolePath = `${rolePath}/trash`
              roleMethod = 'POST'
            }
          }
          const roleContext = requestUrl.pathname.startsWith('/api/admin/models/') || requestUrl.pathname.startsWith('/api/admin/media') || requestUrl.pathname === '/api/admin/trash'
            ? { req: { raw: new Request(new URL(`${rolePath}${requestUrl.search}`, requestUrl), context.req.raw.clone()), method: roleMethod } }
            : context
          const decision = personalTablePreference || ownNotifications || commentRequest ? { allowed: true as const } : await authorizeRoleManagement(roleContext, rolePrincipal)
          if (!decision.allowed) return errorResponse(context, 403, 'FORBIDDEN', decision.reason)
          resolved = { status: 'ok', principal: rolePrincipal, setCookies: identity.setCookies }
        }
      }
    }
    if (resolved.status === 'unauthenticated') return errorResponse(context, 401, 'UNAUTHENTICATED', 'Sign in, or send a valid x-api-key credential.')
    if (resolved.status === 'ambiguous') return errorResponse(context, 401, 'AMBIGUOUS_CREDENTIALS', 'Send either a session cookie or an x-api-key credential, not both.')
    if (resolved.status === 'rate-limited') return errorResponse(context, 429, 'RATE_LIMITED', 'The credential exceeded its rate limit.')
    if (resolved.status === 'forbidden') return errorResponse(context, 403, 'FORBIDDEN', 'This account is not authorized to manage the CMS.')
    if (resolved.status === 'unavailable') return errorResponse(context, 503, 'AUTHENTICATION_UNAVAILABLE', 'Authentication is unavailable. Check that the authentication migrations have been applied.')
    if (resolved.principal.type !== 'user') {
      const decision = await authorizeRestricted(context, resolved.principal)
      if (!decision.allowed) return errorResponse(context, 403, 'FORBIDDEN', decision.reason)
    }
    await principals.run(resolved.principal, next)
    for (const cookie of resolved.setCookies) context.header('Set-Cookie', cookie, { append: true })
  })

  // Better Auth owns /api/auth. Only an allow-list of its routes is reachable (see authentication.ts).
  app.all('/api/auth/*', async context => {
    const host = context.req.header('host') ?? ''
    if (!acceptHost(host)) return errorResponse(context, 403, 'HOST_REJECTED', 'The request Host does not match the application origin.')
    const server = context.env as { requestIP?: (request: Request) => { address: string } | null } | undefined
    return authentication.handle(context.req.raw, server?.requestIP?.(context.req.raw)?.address)
  })

  // Invitation tokens are the only public account-establishment path. Better Auth's ordinary sign-up HTTP endpoint
  // remains disabled, and accepted invitees receive no administrator grant.
  app.use('/api/invitations/*', async (context, next) => {
    const host = context.req.header('host') ?? ''
    if (!acceptHost(host)) return errorResponse(context, 403, 'HOST_REJECTED', 'The request Host does not match the application origin.')
    const origin = context.req.header('origin')
    if (!origin || origin !== (originPolicy?.origin ?? `http://${host.toLowerCase()}`)) return errorResponse(context, 403, 'ORIGIN_REJECTED', 'Invitation acceptance requires a same-origin browser request.')
    const fetchSite = context.req.header('sec-fetch-site')
    if (fetchSite && fetchSite !== 'same-origin') return errorResponse(context, 403, 'ORIGIN_REJECTED', 'Cross-origin invitation requests are not accepted.')
    const length = context.req.header('content-length')
    if (length && (!/^\d+$/.test(length) || Number(length) > 16_384)) return errorResponse(context, 413, 'REQUEST_TOO_LARGE', 'The invitation request exceeds its size limit.')
    const server = context.env as { requestIP?: (request: Request) => { address: string } | null } | undefined
    const address = authentication.resolveClientAddress(context.req.raw, server?.requestIP?.(context.req.raw)?.address)
    if (address && !allowInvitationAttempt(address)) return errorResponse(context, 429, 'RATE_LIMITED', 'Too many invitation attempts. Wait a minute and try again.')
    await next()
  })
  app.post('/api/invitations/accept', async context => {
    try {
      const input = await managementBody(context.req.raw, 'invitationAccept')
      const invitation = await runtime.accessManagement.inspectInvitation(input.token)
      if (!invitation) throw new OperationError('INVALID_OPERATION', 'This invitation is invalid or has expired.')
      const userId = await authentication.establishInvitedAccount({
        email: invitation.email, firstName: input.firstName, lastName: input.lastName, password: input.password,
      })
      await runtime.accessManagement.acceptInvitation({ token: input.token, userId, firstName: input.firstName, lastName: input.lastName })
      context.header('Cache-Control', 'no-store')
      return context.json({ accepted: true }, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/bootstrap', async context => {
    context.header('Cache-Control', 'private, no-store')
    const project = await runtime.project.get()
    const resolved = await authentication.humanPrincipal(context.req.raw)
    const status = await authentication.status()
    let principal: HumanPrincipal | undefined = resolved.status === 'ok' ? resolved.principal : undefined
    let setCookies: readonly string[] = resolved.status === 'ok' ? resolved.setCookies : []
    let roleModels: readonly DashboardModel[] | undefined
    if (!principal && authentication.sessionIdentity) {
      const identity = await authentication.sessionIdentity(context.req.raw)
      if (identity.status === 'ok') {
        const effective = await runtime.accessManagement.resolveUser(identity.user.id)
        if (effective?.status === 'active' && !effective.superAdmin) {
          const rolePrincipal: HumanPrincipal = { type: 'user', id: `user:${identity.user.id}`, name: identity.user.name,
            email: identity.user.email, superAdmin: false, permissions: effective.permissions, roles: effective.roles.map(role => role.id) }
          roleModels = roleDashboardModels(projectSchema(runtime.schema, project), runtime.schema, rolePrincipal.permissions)
          if (roleModels.length) {
            principal = rolePrincipal
            setCookies = identity.setCookies
          }
        }
      }
    }
    const authenticationState = {
      status: status.schema !== 'available' ? 'unavailable' : status.superAdmin === 'unprovisioned' ? 'setup-required'
        : principal ? 'authenticated' : resolved.status === 'unauthenticated' ? 'signed-out' : resolved.status,
      recovery: authentication.recoveryEnabled, emailOtp: authentication.otpEnabled, minPasswordLength: authentication.minPasswordLength,
      ...(principal ? { account: { name: principal.name, email: principal.email } } : {}),
    }
    if (!principal) {
      // Signed-out browsers learn only what the sign-in and setup screens need.
      return context.json({ authentication: authenticationState, projectInitialized: project.initialized, setupAvailable: setupToken !== undefined && status.superAdmin === 'unprovisioned', dashboardI18n })
    }
    const administrator = principal.superAdmin
    const queryPlaygroundScope = administrator ? await installation : undefined
    const comments = principal?.type === 'user' && runtime.database?.documents.comments && await options.comments?.(context.req.raw, principal)
    for (const cookie of setCookies) context.header('Set-Cookie', cookie, { append: true })
    const schema = projectSchema(runtime.schema, project)
    return context.json({ ...schema, ...(administrator ? {} : { models: roleModels ?? [] }), project, projectInitialized: project.initialized,
      authentication: authenticationState, administrator, dashboardI18n,
      permissions: administrator ? runtime.permissions.all().map(permission => permission.id) : principal.permissions,
      ...(administrator ? { dashboardSearch: canSearchDashboard(), dashboardEditorialFeed: Boolean(editorialFeed),
        serverMediaProcessing: Boolean(runtime.config.serverMediaProcessor),
        ...(runtime.config.uploadTransport ? { uploadTransport: { id: runtime.config.uploadTransport.id } } : {}),
        jobs: runtime.modules.ordered.flatMap(module => module.jobs ?? []).map(job => ({ name: job.name, adminInput: job.admin?.input === true })),
      } : {}),
      ...(administrator && queryPlaygroundScope ? { queryPlayground: true, queryPlaygroundScope } : {}), ...(administrator && (originPolicy || !production) ? {
      workspaceIdentity: principal.id, dashboardModules: runtime.modules.ordered.map(module => module.id),
    } : !administrator ? { workspaceIdentity: principal.id,
      dashboardModules: runtime.transfer && authorizeHumanPermissions(principal, ['transfer:import', 'transfer:export'], true).allowed ? ['content-transfer'] : [],
    } : {}),
      ...(runtime.transferBackground ? { backgroundContentTransfer: true } : {}),
      mutationsAllowed: options.allowLocalMutations === true,
      ...(options.allowLocalMutations === true && runtime.translation.status().available &&
        authorizeHumanPermissions(principal, ['translation:generate', 'documents:read', 'documents:write']).allowed ? { translationAvailable: true } : {}),
      ...(administrator ? { permanentDeletionAllowed: canPurgeTrash() } : {}), ...(comments ? { comments: true } : {}),
      ...(administrator && options.allowLocalMutations ? { recoveryIdentity: principal.id } : {}) })
  })

  // Versioned, machine-oriented discovery for trusted local development clients.
  // This remains inside the Playground's loopback-only boundary; it is not production auth.
  app.use('/api/admin/management/v1/*', async (context, next) => {
    context.header('Cache-Control', 'private, no-store')
    if (!originPolicy && production) return errorResponse(context, 403, 'LOCAL_ONLY', 'This management adapter requires an explicit application origin in production.')
    await next()
  })

  app.get('/api/admin/management/v1/openapi.json', context => context.json(managementOpenApi()))

  app.get('/api/admin/management/v1/access/permissions', context => context.json({ contractVersion: 1, permissions: runtime.permissions.all() }))
  app.get('/api/admin/management/v1/account/profile', async context => {
    try {
      const user = await runtime.accessManagement.getOwnProfile(humanIssuer())
      if (!user) throw new OperationError('OPERATION_NOT_FOUND', 'No active account exists.')
      return context.json({ contractVersion: 1, profile: ownProfile(user) })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/account/profile', async context => {
    try {
      const input = await managementBody(context.req.raw, 'accountProfileUpdate')
      const actorId = humanIssuer()
      const user = await runtime.accessManagement.updateOwnProfile({ ...input, userId: actorId, actorId })
      return context.json({ contractVersion: 1, profile: ownProfile(user) })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/roles', async context => {
    try { return context.json({ contractVersion: 1, roles: await runtime.accessManagement.listRoles() }) }
    catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/access/roles', async context => {
    try {
      const input = await managementBody(context.req.raw, 'roleCreate')
      const role = await runtime.accessManagement.createRole({ ...input, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, role }, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/roles/:id', async context => {
    try {
      const input = await managementBody(context.req.raw, 'roleUpdate')
      const role = await runtime.accessManagement.updateRole({ ...input, id: context.req.param('id'), actorId: humanIssuer() })
      return context.json({ contractVersion: 1, role })
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/management/v1/access/roles/:id', async context => {
    try {
      const id = context.req.param('id')
      await runtime.accessManagement.deleteRole({ id, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, deleted: true, id })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/roles/:id/members', async context => {
    try { return context.json({ contractVersion: 1, members: await runtime.accessManagement.roleMembers(context.req.param('id')) }) }
    catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/roles/:id/teams', async context => {
    try {
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listRoleTeams({ roleId: context.req.param('id'), ...(query ? { query } : {}), page, limit })
      return context.json({ contractVersion: 1, ...result, page, limit } satisfies ManagementAccessRoleTeamsResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/users', async context => {
    try {
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      const query = context.req.query('q')
      const roleId = context.req.query('roleId')
      const roleAssignment = context.req.query('roleAssignment')
      const teamId = context.req.query('teamId')
      const withoutTeams = context.req.query('withoutTeams')
      const status = context.req.query('status')
      if (status !== undefined && status !== 'active' && status !== 'inactive') throw new OperationError('INVALID_OPERATION', 'User status filter is invalid.')
      if (roleAssignment !== undefined && roleAssignment !== 'direct' && roleAssignment !== 'effective') throw new OperationError('INVALID_OPERATION', 'Role assignment filter is invalid.')
      if (withoutTeams !== undefined && withoutTeams !== 'true' && withoutTeams !== 'false') throw new OperationError('INVALID_OPERATION', 'Team membership filter is invalid.')
      const result = await runtime.accessManagement.listUsers({
        ...(query ? { query } : {}),
        ...(status ? { status } : {}),
        ...(roleId ? { roleId } : {}), page, limit,
        ...(roleAssignment ? { roleAssignment } : {}), ...(teamId ? { teamId } : {}), ...(withoutTeams === 'true' ? { withoutTeams: true } : {}),
      })
      return context.json({ contractVersion: 1, users: result.users, profileFields: runtime.accessManagement.userFields.map(projectField), total: result.total, page, limit })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/identity-directory/users', async context => {
    try {
      const model = context.req.query('model')
      const field = context.req.query('field')
      if (!model || !field) throw new OperationError('INVALID_OPERATION', 'Identity lookup requires a model and native user-reference field.')
      const query = context.req.query('q')
      if (query !== undefined && query.length > 120) throw new OperationError('INVALID_OPERATION', 'Identity search accepts at most 120 characters.')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      if (limit > 50) throw new OperationError('INVALID_OPERATION', 'Identity search returns at most 50 users.')
      const users = await runtime.accessManagement.lookupActiveUsers({ ...(query === undefined ? {} : { query }), limit })
      return context.json({ contractVersion: 1, users: users.map(({ id, name }) => ({ id, name })) })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/teams', async context => {
    try {
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listTeams({ ...(query ? { query } : {}), page, limit })
      return context.json({ contractVersion: 1, ...result, page, limit } satisfies ManagementAccessTeamListResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/access/teams', async context => {
    try {
      const input = await managementBody(context.req.raw, 'teamCreate')
      const team = await runtime.accessManagement.createTeam(input)
      return context.json({ contractVersion: 1, team } satisfies ManagementAccessTeamResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/teams/:id', async context => {
    try {
      const input = await managementBody(context.req.raw, 'teamUpdate')
      const team = await runtime.accessManagement.updateTeam({ ...input, id: context.req.param('id') })
      return context.json({ contractVersion: 1, team } satisfies ManagementAccessTeamResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/management/v1/access/teams/:id', async context => {
    try {
      const id = context.req.param('id')
      await runtime.accessManagement.deleteTeam(id)
      return context.json({ contractVersion: 1, deleted: true, id } satisfies ManagementAccessTeamDeleteResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/teams/:id/members', async context => {
    try {
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listTeamMembers({ teamId: context.req.param('id'), ...(query ? { query } : {}), page, limit })
      return context.json({ contractVersion: 1, ...result, page, limit } satisfies ManagementAccessTeamMembersResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/teams/:id/members', async context => {
    try {
      const input = await managementBody(context.req.raw, 'teamMembershipChange')
      const teamId = context.req.param('id')
      await runtime.accessManagement.changeTeamMembers({ teamId, ...input, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, teamId, updated: true } satisfies ManagementAccessTeamMembersChangeResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/teams/:id/roles', async context => {
    try {
      const teamId = context.req.param('id')
      const roles = await runtime.accessManagement.listTeamRoles(teamId)
      return context.json({ contractVersion: 1, teamId, roles } satisfies ManagementAccessTeamRolesResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/team-role-options', async context => {
    try {
      const roles = await runtime.accessManagement.listAssignableTeamRoles(humanIssuer())
      return context.json({ contractVersion: 1, roles } satisfies ManagementAccessAssignableTeamRolesResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/teams/:id/roles', async context => {
    try {
      const input = await managementBody(context.req.raw, 'teamRoleChange')
      const teamId = context.req.param('id')
      await runtime.accessManagement.changeTeamRoles({ teamId, ...input, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, teamId, updated: true } satisfies ManagementAccessTeamRolesChangeResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/team-users', async context => {
    try {
      const query = context.req.query('q')
      const limit = parseInteger(context.req.query('limit') ?? null, 50, 'limit')
      const users = await runtime.accessManagement.listTeamCandidates({ ...(query ? { query } : {}), limit })
      return context.json({ contractVersion: 1, users } satisfies ManagementAccessTeamCandidatesResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/users/:userId/teams', async context => {
    try {
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listUserTeams({ userId: context.req.param('userId'), ...(query ? { query } : {}), page, limit })
      return context.json({ contractVersion: 1, ...result, page, limit } satisfies ManagementAccessTeamListResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/users/:userId/teams', async context => {
    try {
      const input = await managementBody(context.req.raw, 'userTeamMembershipChange')
      const userId = context.req.param('userId')
      await runtime.accessManagement.changeUserTeams({ userId, ...input, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, userId, updated: true } satisfies ManagementAccessUserTeamsChangeResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/invitations', async context => {
    try {
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      const status = context.req.query('status')
      if (status !== undefined && !['pending', 'accepted', 'expired', 'revoked'].includes(status)) throw new OperationError('INVALID_OPERATION', 'Invitation status filter is invalid.')
      const result = await runtime.accessManagement.listInvitations({ page, limit, ...(status ? { status: status as 'pending' | 'accepted' | 'expired' | 'revoked' } : {}) })
      return context.json({ contractVersion: 1, ...result, page, limit })
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/access/invitations', async context => {
    let created: Awaited<ReturnType<typeof runtime.accessManagement.createInvitation>> | undefined
    try {
      if (!runtime.email.deliveryAvailable) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Configure a delivering Email adapter before sending invitations.')
      const input = await managementBody(context.req.raw, 'invitationCreate')
      created = await runtime.accessManagement.createInvitation({ ...input, actorId: humanIssuer() })
      const requestUrl = new URL(context.req.url)
      const base = originPolicy?.origin ?? requestUrl.origin
      const link = new URL('/dashboard/', base)
      link.hash = new URLSearchParams({ invitation: created.token }).toString()
      const delivered = await runtime.email.sendTemplate({ kind: 'invitation', to: created.invitation.email, data: { url: link.toString(), expiresAt: created.invitation.expiresAt } })
      if (!delivered.accepted) throw new Error('Email delivery was not accepted.')
      return context.json({ contractVersion: 1, invitation: created.invitation }, 201)
    } catch (error) {
      if (created) {
        try { await runtime.accessManagement.revokeInvitation({ id: created.invitation.id, actorId: humanIssuer() }) }
        catch { /* The original failure is returned; the pending token is unusable without a delivered link. */ }
      }
      return handleError(context, error)
    }
  })
  app.delete('/api/admin/management/v1/access/invitations/:id', async context => {
    try {
      await runtime.accessManagement.revokeInvitation({ id: context.req.param('id'), actorId: humanIssuer() })
      return context.json({ contractVersion: 1, revoked: true, id: context.req.param('id') })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/users/:userId', async context => {
    try {
      const input = await managementBody(context.req.raw, 'userUpdate')
      const user = await runtime.accessManagement.updateUser({ ...input, userId: context.req.param('userId'), actorId: humanIssuer() })
      return context.json({ contractVersion: 1, user: { ...user, permissions: (await runtime.accessManagement.resolveUser(user.userId))?.permissions ?? [] } })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/users/:userId/sessions', async context => {
    try {
      const userId = context.req.param('userId')
      return context.json({ contractVersion: 1, sessions: await authentication.listUserSessions(userId) })
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/management/v1/access/users/:userId/sessions/:sessionId', async context => {
    try {
      const userId = context.req.param('userId')
      const sessionId = context.req.param('sessionId')
      const revoked = await authentication.revokeUserSession(userId, sessionId)
      return context.json({ contractVersion: 1, revoked, sessionId, userId })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/users/:userId/status', async context => {
    try {
      const input = await managementBody(context.req.raw, 'userStatus')
      if (input.status === 'active') await authentication.revokeUserSessions(context.req.param('userId'))
      const user = await runtime.accessManagement.setUserStatus({ ...input, userId: context.req.param('userId'), actorId: humanIssuer() })
      if (user.status === 'inactive') await authentication.revokeUserSessions(user.userId)
      return context.json({ contractVersion: 1, user: { ...user, permissions: (await runtime.accessManagement.resolveUser(user.userId))?.permissions ?? [] } })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/users/:userId/roles', async context => {
    try {
      const userId = context.req.param('userId')
      const { roleIds } = await managementBody(context.req.raw, 'roleAssignments')
      await runtime.accessManagement.assignRoles({ userId, roleIds, actorId: humanIssuer() })
      const access = await runtime.accessManagement.resolveUser(userId)
      if (!access) throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      return context.json({ contractVersion: 1, userId, roles: access.directRoles, effectiveRoleAssignments: access.effectiveRoleAssignments, permissions: access.permissions })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/users/roles/bulk', async context => {
    try {
      const input = await managementBody(context.req.raw, 'bulkUserRoleChange')
      await runtime.accessManagement.changeUserRoleAssignments({ ...input, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, updated: true } satisfies ManagementAccessBulkChangeResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/access/memberships/bulk', async context => {
    try {
      const input = await managementBody(context.req.raw, 'bulkUserMembershipChange')
      await runtime.accessManagement.changeUserMemberships({ ...input, actorId: humanIssuer() })
      return context.json({ contractVersion: 1, updated: true } satisfies ManagementAccessBulkChangeResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/project', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const project = await runtime.project.get()
      return context.json(managementProjectResponse(project))
    } catch (error) { return handleError(context, error) }
  })

  // Credential management is for signed-in administrators only (the operation table marks it human, and machines are
  // refused above). A credential acts as itself; the issuer is recorded as owner but is never its actor.
  const humanIssuer = (): string => {
    const principal = principals.getStore()
    if (principal?.type !== 'user') throw new OperationError('INVALID_OPERATION', 'Credentials are managed by signed-in administrators.')
    return principal.id.replace(/^user:/, '')
  }
  app.get('/api/admin/management/v1/credentials', async context => {
    try { return context.json({ contractVersion: 1, credentials: await authentication.listCredentials() } satisfies ManagementCredentialListResponse) }
    catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/credentials', async context => {
    try {
      const issuer = humanIssuer()
      const input = await managementBody(context.req.raw, 'credentialCreate')
      if (input.models !== '*') for (const model of input.models) if (!models.has(model)) throw new OperationError('INVALID_OPERATION', `Model "${model}" does not exist.`)
      if (input.permissions.some(permission => !runtime.permissions.has(permission))) throw new OperationError('INVALID_OPERATION', 'permissions contains a capability that is not registered by this project.')
      await validateContentKeyGrants(input.kind ?? 'secret', input, true)
      const locales = input.locales === '*' ? '*' as const : input.locales.map(code => canonicalLocaleCode(code))
      let created: { id: string; secret: string }
      try { created = await authentication.createCredential(issuer, { ...input, kind: input.kind ?? 'secret', locales }) }
      catch (error) { if (error instanceof RangeError) throw new OperationError('INVALID_OPERATION', error.message); throw error }
      const credential = (await authentication.listCredentials()).find(item => item.id === created.id)
      if (!credential) throw new OperationError('DATABASE_OPERATION_ERROR', 'The credential was created but could not be read back.')
      return context.json({ contractVersion: 1, credential, secret: created.secret } satisfies ManagementCredentialCreateResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.patch('/api/admin/management/v1/credentials/:id', async context => {
    try {
      humanIssuer()
      const body = await managementBody(context.req.raw, 'credentialUpdate')
      if (body.models !== '*') for (const model of body.models) if (!models.has(model)) throw new OperationError('INVALID_OPERATION', `Model "${model}" does not exist.`)
      const current = (await authentication.listCredentials()).find(item => item.id === context.req.param('id'))
      if (!current) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such key.')
      await validateContentKeyGrants(current.kind, body)
      const locales = body.locales === '*' ? '*' as const : body.locales.map(code => canonicalLocaleCode(code))
      let updated: boolean | 'busy'
      try { updated = await authentication.updateCredential(context.req.param('id'), { ...body, locales }) }
      catch (error) { if (error instanceof RangeError) throw new OperationError('INVALID_OPERATION', error.message); throw error }
      if (updated === 'busy') throw new OperationError('CONCURRENCY_CONFLICT', 'This key is being changed by another request. Retry shortly.')
      if (!updated) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such key.')
      const credential = (await authentication.listCredentials()).find(item => item.id === context.req.param('id'))
      if (!credential) throw new OperationError('DATABASE_OPERATION_ERROR', 'The key was updated but could not be read back.')
      return context.json({ contractVersion: 1, credential } satisfies ManagementCredentialUpdateResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/credentials/:id/rotate', async context => {
    try {
      humanIssuer()
      const created = await authentication.rotateCredential(context.req.param('id'))
      if (created === 'busy') throw new OperationError('CONCURRENCY_CONFLICT', 'This key is being changed by another request. Retry shortly.')
      if (!created) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No active key to rotate.')
      const credential = (await authentication.listCredentials()).find(item => item.id === created.id)
      if (!credential) throw new OperationError('DATABASE_OPERATION_ERROR', 'The replacement key was created but could not be read back.')
      return context.json({ contractVersion: 1, credential, secret: created.secret } satisfies ManagementCredentialRotateResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/credentials/:id/revoke', async context => {
    try {
      humanIssuer()
      const id = context.req.param('id')
      const revoked = await authentication.revokeCredential(id)
      if (revoked === 'busy') throw new OperationError('CONCURRENCY_CONFLICT', 'This key is being changed by another request. Retry shortly.')
      if (!revoked) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such credential.')
      return context.json({ contractVersion: 1, revoked: true, id } satisfies ManagementCredentialRevokeResponse)
    } catch (error) { return handleError(context, error) }
  })

  // OAuth applications for Remote MCP. Human administrators only (the operation table marks these human, and restricted
  // principals are refused by the gate). Without Remote MCP configured the list reports it disabled and the rest answer 404.
  const remoteOf = () => {
    if (!authentication.remote) throw new OperationError('OPERATION_NOT_FOUND', 'Remote MCP is not enabled for this installation.')
    return authentication.remote
  }
  app.get('/api/admin/management/v1/applications', async context => {
    try {
      const remote = authentication.remote
      return context.json({ contractVersion: 1, remote: { enabled: Boolean(remote), resource: remote?.resource ?? null, permissions: remote?.permissions ?? [] }, applications: remote ? await remote.listApplications() : [] } satisfies ManagementApplicationListResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/applications', async context => {
    try {
      const remote = remoteOf()
      humanIssuer()
      const input = await managementBody(context.req.raw, 'applicationRegister')
      try { return context.json({ contractVersion: 1, application: await remote.registerApplication(context.req.raw.headers, input) } satisfies ManagementApplicationRegisterResponse, 201) }
      catch (error) { if (error instanceof RangeError) throw new OperationError('INVALID_OPERATION', error.message); throw error }
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/management/v1/applications/:id', async context => {
    try {
      const remote = remoteOf()
      humanIssuer()
      const id = context.req.param('id')
      if (!await remote.removeApplication(id)) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such application.')
      return context.json({ contractVersion: 1, removed: true, id } satisfies ManagementApplicationRemoveResponse)
    } catch (error) { return handleError(context, error) }
  })

  // Consent for a Remote MCP connection request. Dashboard-only (not a Management operation, so restricted principals are
  // refused by the gate). The signed query is the only source of truth about the request; the browser's own parameters are
  // never trusted. CSRF protection is the same-origin, JSON-only, Origin-checked mutation gate above.
  app.get('/api/admin/oauth/authorization', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const remote = remoteOf()
      humanIssuer()
      const query = context.req.query('oauth_query') ?? ''
      const request = await remote.describeAuthorization(query)
      if (!request) return errorResponse(context, 400, 'INVALID_AUTHORIZATION_REQUEST', 'This authorization request is no longer valid. Start again from the application.')
      const project = await runtime.project.get()
      return context.json({ contractVersion: 1, request, models: runtime.schema.models.map(model => ({ id: model.id })), locales: managementLocalesResponse(project).locales.map(locale => ({ code: locale.code })) })
    } catch (error) { return handleError(context, error) }
  })
  // Dashboard layout customization. Humans only: the gate refuses restricted principals on every non-Management route.
  // A personal layout belongs to the signed-in administrator; the project default is shared and uses a revision check.
  const layoutScope = (context: { req: { param(name: string): string } }): string => {
    const scope = context.req.param('scope')
    if (!layoutScopePattern.test(scope) || scope.length > 120 || scope.startsWith('grid.')) throw new OperationError('INVALID_OPERATION', 'Invalid layout scope.')
    return scope
  }
  const layoutBody = async (request: Request): Promise<{ preference: LayoutPreference; expectedRevision: number | null }> => {
    let raw: unknown
    try { raw = await request.json() } catch { throw new OperationError('INVALID_OPERATION', 'The request body must be valid JSON.') }
    const input = isRecord(raw) ? raw : {}
    const preference = parseLayoutPreference(input.preference)
    const expected = input.expectedRevision
    if (!preference || expected !== null && expected !== undefined && !(Number.isSafeInteger(expected) && (expected as number) > 0)) throw new OperationError('INVALID_OPERATION', 'Invalid layout preference.')
    return { preference, expectedRevision: (expected as number | null | undefined) ?? null }
  }
  const layoutConflict = (context: Parameters<typeof errorResponse>[0]) => errorResponse(context, 409, 'CONCURRENCY_CONFLICT', 'The project default layout changed. Reload it and apply your change again.')
  app.use('/api/admin/layouts/*', async (context, next) => {
    context.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.get('/api/admin/layouts/:scope', async context => {
    try { return context.json({ contractVersion: 1, layouts: await authentication.layouts.get(layoutScope(context), humanIssuer()) }) }
    catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/layouts/:scope/personal', async context => {
    try {
      const scope = layoutScope(context), user = humanIssuer()
      const { preference } = await layoutBody(context.req.raw)
      return context.json({ contractVersion: 1, saved: await authentication.layouts.savePersonal(scope, user, preference) })
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/layouts/:scope/personal', async context => {
    try { await authentication.layouts.deletePersonal(layoutScope(context), humanIssuer()); return context.json({ contractVersion: 1, removed: true }) }
    catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/layouts/:scope/project', async context => {
    try {
      const scope = layoutScope(context), user = humanIssuer()
      const { preference, expectedRevision } = await layoutBody(context.req.raw)
      const saved = await authentication.layouts.saveProject(scope, user, preference, expectedRevision)
      return saved === 'conflict' ? layoutConflict(context) : context.json({ contractVersion: 1, saved })
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/layouts/:scope/project', async context => {
    try {
      const scope = layoutScope(context)
      humanIssuer()
      const expected = Number(context.req.query('expectedRevision'))
      if (!Number.isSafeInteger(expected) || expected < 1) throw new OperationError('INVALID_OPERATION', 'expectedRevision is required.')
      return await authentication.layouts.deleteProject(scope, expected) === 'conflict' ? layoutConflict(context) : context.json({ contractVersion: 1, removed: true })
    } catch (error) { return handleError(context, error) }
  })

  // Personal DataGrid preferences are isolated by the authenticated human principal and stable table identity.
  app.use('/api/admin/perspectives/*', async (context, next) => { context.header('Cache-Control', 'private, no-store'); await next() })
  app.get('/api/admin/perspectives/:scope', async context => {
    try {
      const user = humanIssuer()
      const scope = context.req.param('scope')
      if (!isTableIdentity(scope)) throw new OperationError('INVALID_OPERATION', 'Invalid table identity.')
      return context.json({ contractVersion: 1, perspectives: await authentication.layouts.getTable(scope, user) })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/perspectives/:scope', async context => {
    try {
      const user = humanIssuer(), scope = context.req.param('scope')
      if (!isTableIdentity(scope)) throw new OperationError('INVALID_OPERATION', 'Invalid table identity.')
      const input = await readObjectBody(context.req.raw)
      const perspectives = parseTablePerspectives(input.perspectives)
      const expectedRevision = input.expectedRevision
      if (!perspectives || Buffer.byteLength(JSON.stringify(perspectives)) > 15000 || expectedRevision !== null && !(Number.isSafeInteger(expectedRevision) && (expectedRevision as number) > 0)) throw new OperationError('INVALID_OPERATION', 'Invalid or oversized table perspectives.')
      const saved = await authentication.layouts.saveTable(scope, user, perspectives, expectedRevision as number | null)
      return saved === 'conflict' ? errorResponse(context, 409, 'CONCURRENCY_CONFLICT', 'Personal perspectives changed in another session. Reload them before saving.')
        : context.json({ contractVersion: 1, saved })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/oauth/consent', async context => {
    try {
      const remote = remoteOf()
      const human = principals.getStore()
      if (human?.type !== 'user') throw new OperationError('INVALID_OPERATION', 'Connections are approved by signed-in administrators.')
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['oauthQuery', 'accept', 'permissions', 'models', 'locales', 'offlineAccess'])
      if (typeof body.oauthQuery !== 'string' || typeof body.accept !== 'boolean') throw new OperationError('INVALID_OPERATION', 'oauthQuery and accept are required.')
      const strings = (value: unknown, name: string): string[] => {
        if (!Array.isArray(value) || value.length > 100 || value.some(item => typeof item !== 'string' || item.length > 128)) throw new OperationError('INVALID_OPERATION', `${name} must be a list of strings.`)
        return value as string[]
      }
      const scope = (value: unknown, name: string, known: (item: string) => boolean): '*' | string[] => {
        if (value === '*') return '*'
        const list = strings(value, name)
        if (!list.length || new Set(list).size !== list.length || !list.every(known)) throw new OperationError('INVALID_OPERATION', `Choose existing ${name}, or all.`)
        return list
      }
      const project = await runtime.project.get()
      const registered = new Set(managementLocalesResponse(project).locales.map(locale => locale.code))
      const input = body.accept ? {
        oauthQuery: body.oauthQuery, accept: true,
        permissions: strings(body.permissions, 'permissions').filter(isPermission),
        models: scope(body.models, 'models', item => models.has(item)),
        locales: (() => { const value = scope(body.locales, 'locales', item => registered.has(canonicalLocaleCode(item))); return value === '*' ? value : value.map(item => canonicalLocaleCode(item)) })(),
        offlineAccess: body.offlineAccess === true,
      } : { oauthQuery: body.oauthQuery, accept: false, permissions: [], models: '*' as const, locales: '*' as const, offlineAccess: false }
      if (input.accept && input.permissions.length !== strings(body.permissions, 'permissions').length) throw new OperationError('INVALID_OPERATION', 'permissions contains an unknown permission.')
      try { return context.json({ contractVersion: 1, redirectUrl: (await remote.decideAuthorization(context.req.raw.headers, human, input)).url }) }
      catch (error) { if (error instanceof ConsentError) throw new OperationError('INVALID_OPERATION', error.message); throw error }
    } catch (error) { return handleError(context, error) }
  })

  // Protected, bounded and read-only. Public probes are /health/live and /health/ready.
  app.get('/api/admin/management/v1/diagnostics', async context => {
    try {
      const [components, status] = await Promise.all([runtime.diagnostics(), authentication.status()])
      return context.json({ contractVersion: 1, components: { ...components, authentication: { schema: status.schema, administrator: status.superAdmin, recovery: authentication.recoveryEnabled } } } satisfies ManagementDiagnosticsResponse)
    }
    catch (error) { return handleError(context, error) }
  })

  const outboxOf = () => {
    const outbox = runtime.database?.outbox
    if (!outbox) throw new OperationError('OPERATION_NOT_FOUND', 'The Transactional Outbox is not configured for this runtime.')
    return outbox
  }
  app.get('/api/admin/management/v1/outbox', async context => {
    try { return context.json({ contractVersion: 1, outbox: await outboxOf().status() } satisfies ManagementOutboxStatusResponse) }
    catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/outbox/failures', async context => {
    try {
      const params = requireSearch(context.req.url, ['page', 'limit'])
      const page = parseInteger(params.get('page'), 1, 'page')
      const limit = parseInteger(params.get('limit'), 20, 'limit')
      if (page > 1000 || limit > 50) throw new OperationError('QUERY_VALIDATION_ERROR', 'page must be at most 1000 and limit at most 50.')
      return context.json({ contractVersion: 1, ...await outboxOf().failures({ page, limit }) } satisfies ManagementOutboxFailuresResponse)
    } catch (error) { return handleError(context, error) }
  })
  // Explicit operator action on one terminal delivery. Active and successful deliveries are refused.
  app.post('/api/admin/management/v1/outbox/retry', async context => {
    try {
      const { eventId, target } = await managementBody(context.req.raw, 'outboxRetry')
      const result = await outboxOf().retry({ eventId, target })
      if (!result.retried) {
        return result.reason === 'not-found' ? errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such delivery.')
          : errorResponse(context, 409, 'CONCURRENCY_CONFLICT', result.reason === 'active' ? 'The delivery is being processed. Check its state again later.' : 'Only a permanently rejected or exhausted delivery can be retried.')
      }
      return context.json({ contractVersion: 1, retried: true, eventId, target } satisfies ManagementOutboxRetryResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/jobs', async context => {
    try {
      const params = requireSearch(context.req.url, ['limit', 'before', 'status'])
      const limit = parseInteger(params.get('limit'), 50, 'limit')
      if (limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'limit must be at most 100.')
      const before = params.get('before') ?? undefined
      if (before && !Number.isFinite(Date.parse(before))) throw new OperationError('QUERY_VALIDATION_ERROR', 'before must be a valid timestamp.')
      const status = params.get('status') ?? undefined
      if (status && !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(status)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown job status.')
      return context.json({ contractVersion: 1, jobs: await runtime.jobs.list({ limit, ...(before ? { before } : {}), ...(status ? { status: status as import('@aonida/runtime').JobStatus } : {}) }) })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/jobs/:id', async context => {
    try {
      const job = await runtime.jobs.get(requireJobId(context.req.param('id')))
      if (!job) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such job execution.')
      return context.json({ contractVersion: 1, job } satisfies ManagementJobResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/jobs/:id/cancel', async context => {
    try {
      await managementBody(context.req.raw, 'jobAction')
      const id = requireJobId(context.req.param('id'))
      const changed = await runtime.jobs.cancel(id)
      const job = await runtime.jobs.get(id)
      if (!job) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such job execution.')
      return context.json({ contractVersion: 1, changed, job })
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/jobs/:id/retry', async context => {
    try {
      await managementBody(context.req.raw, 'jobAction')
      const job = await runtime.jobs.retry(requireJobId(context.req.param('id')))
      return context.json({ contractVersion: 1, changed: true, job })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/schedules', async context => {
    try { return context.json({ contractVersion: 1, schedules: await runtime.jobs.listSchedules() }) }
    catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/scheduling-settings', async context => {
    try { return context.json({ contractVersion: 1, defaultTimeZone: (await runtime.project.get()).defaultSchedulingTimeZone ?? null }) }
    catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/scheduling-settings', async context => {
    try {
      const input = await managementBody(context.req.raw, 'schedulingSettingsUpdate')
      const project = await runtime.project.setDefaultSchedulingTimeZone(input.defaultTimeZone)
      return context.json({ contractVersion: 1, defaultTimeZone: project.defaultSchedulingTimeZone ?? null })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/editorial-calendar', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actorId = humanIssuer()
      const params = requireSearch(context.req.url, ['from', 'to', 'model', 'locale', 'type', 'status'])
      const from = params.get('from'), to = params.get('to')
      const start = from ? Date.parse(from) : NaN, end = to ? Date.parse(to) : NaN
      if (!from || !to || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 62 * 86400000 || new Date(start).toISOString() !== from || new Date(end).toISOString() !== to) {
        throw new OperationError('QUERY_VALIDATION_ERROR', 'Calendar range must be a canonical UTC interval of at most 62 days.')
      }
      const type = params.get('type') ?? undefined
      if (type && !['publish', 'unpublish', 'release'].includes(type)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown calendar event type.')
      const requestedStatus = params.get('status') ?? undefined
      if (requestedStatus && !['scheduled', 'publishing', 'active', 'unpublishing', 'completed', 'failed', 'conflict', 'expired', 'cancelled', 'modifying', 'draft', 'executing', 'archived'].includes(requestedStatus)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown calendar status.')
      if ((params.get('model')?.length ?? 0) > 128 || (params.get('locale') && !/^[A-Za-z0-9-]{2,35}$/.test(params.get('locale')!))) throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid calendar model or locale filter.')
      const [schedules, releases] = await Promise.all([
        runtime.database?.publicationSchedules?.listRange({ from, to, limit: 1000 }) ?? [],
        runtime.database?.contentReleases?.listScheduledRange({ from, to, limit: 1000 }) ?? [],
      ])
      const readableModels = new Map<string, Promise<boolean>>()
      const readableFields = new Map<string, Promise<boolean>>()
      const canReadDocument = async (modelId: string, locales: readonly string[]) => {
        if (locales.some(locale => !/^[A-Za-z0-9-]{2,35}$/.test(locale))) return false
        let readable = readableModels.get(modelId)
        if (!readable) {
          const resource = modelId.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
          readable = Promise.all([runtime.accessManagement.canUser(actorId, 'documents:read'), runtime.accessManagement.canUser(actorId, `model.${resource}:read`)]).then(([documents, model]) => documents && model)
          readableModels.set(modelId, readable)
        }
        return readable
      }
      type ProjectionRequest = { readonly model: string; readonly id: string; readonly locale?: string }
      type Projection = { readonly exists: boolean; readonly title?: string }
      const projectionKey = (request: ProjectionRequest) => `${request.model}\0${request.id}\0${request.locale ?? ''}`
      const projectionRequests = new Map<string, ProjectionRequest>()
      const documentProjections = new Map<string, Projection>()
      const requestProjection = (model: string, id: string, locale?: string) => {
        const request = { model, id, ...(locale ? { locale } : {}) }
        projectionRequests.set(projectionKey(request), request)
      }
      const [canManageAny, canManageReleases] = await Promise.all([
        runtime.accessManagement.canUser(actorId, 'publication:schedule-manage-any'),
        runtime.accessManagement.canUser(actorId, 'documents:write'),
      ])
      const scheduleCandidatesPromise = mapLimit(schedules, 24, async schedule => {
        if (schedule.createdBy !== actorId && !canManageAny) return undefined
        if (params.get('model') && schedule.model !== params.get('model')) return undefined
        if (requestedStatus && requestedStatus !== schedule.status) return undefined
        const hasMatchingBoundary = (schedule.startsAt >= from && schedule.startsAt < to && (!type || type === schedule.action)) ||
          (schedule.action === 'publish' && Boolean(schedule.endsAt && schedule.endsAt >= from && schedule.endsAt < to && (!type || type === 'unpublish')))
        if (!hasMatchingBoundary) return undefined
        const locales = params.get('locale') ? schedule.locales.filter(locale => locale === params.get('locale')) : schedule.locales
        if (params.get('locale') && !locales.length) return undefined
        if (!await canReadDocument(schedule.model, schedule.locales)) return undefined
        const scopes = schedule.locales.length ? schedule.locales : [undefined]
        for (const locale of scopes) requestProjection(schedule.model, schedule.documentId, locale)
        return { schedule, locales, scopes }
      })
      const releaseCandidatesPromise = mapLimit(releases, 24, async release => {
        if (release.createdBy !== actorId && !canManageReleases) return undefined
        if (!release.scheduledAt || !release.timeZone || release.status === 'draft' || !release.entries.length) return undefined
        if (requestedStatus && requestedStatus !== release.status || type && type !== 'release') return undefined
        if (params.get('model') && !release.entries.some(entry => entry.model === params.get('model'))) return undefined
        if (params.get('locale') && !release.entries.some(entry => entry.locales.includes(params.get('locale')!))) return undefined
        for (const entry of release.entries) {
          if (!await canReadDocument(entry.model, entry.locales)) return undefined
          const scopes = entry.locales.length ? entry.locales : [undefined]
          for (const locale of scopes) requestProjection(entry.model, entry.documentId, locale)
        }
        return release
      })
      const [scheduleCandidates, releaseCandidates] = await Promise.all([scheduleCandidatesPromise, releaseCandidatesPromise])

      const projectionGroups = groupCalendarProjectionRequests(projectionRequests.values())
      await mapLimit(projectionGroups, 12, async group => {
        const model = runtime.schema.models.find(candidate => candidate.id === group.model)
        for (const chunk of group.batches) {
          const result = model ? await runtime.api.find({ model: group.model, ...(group.locale ? { locale: group.locale } : {}), stage: 'draft', where: { id: { in: chunk } }, page: 1, limit: chunk.length, context: dashboardContext }) : undefined
          const documents = new Map((result?.docs ?? []).map(document => [document.id, document]))
          await mapLimit(chunk, 24, async id => {
            const request = projectionRequests.get(projectionKey({ model: group.model, id, ...(group.locale ? { locale: group.locale } : {}) }))!
            const document = documents.get(id)
            if (!model || !document) { documentProjections.set(projectionKey(request), { exists: false }); return }
            const titleField = model.fields.find(field => field.name === model.search?.titleField) ?? model.fields.find(field => ['title', 'name', 'label'].includes(field.name) && field.dataType === 'string')
            const permission = titleField && `field.${resourceField(group.model)}.${resourceField(titleField.name)}:read`
            if (permission && !readableFields.has(permission)) readableFields.set(permission, runtime.accessManagement.canUser(actorId, permission))
            const title = titleField && permission && await readableFields.get(permission) && typeof document[titleField.name] === 'string'
              ? String(document[titleField.name]) : undefined
            documentProjections.set(projectionKey(request), { exists: true, ...(title ? { title } : {}) })
          })
        }
      })

      const events: import('@aonida/runtime/dashboard-contract').DashboardCalendarEvent[] = []
      const scheduleEvents = scheduleCandidates.flatMap(candidate => {
        if (!candidate) return []
        const { schedule, locales, scopes } = candidate
        const projections = scopes.map(locale => documentProjections.get(projectionKey({ model: schedule.model, id: schedule.documentId, ...(locale ? { locale } : {}) })))
        if (projections.some(projection => !projection?.exists)) return []
        const titleIndex = schedule.locales.length ? scopes.findIndex(locale => locale === (locales[0] ?? schedule.locales[0])) : 0
        const documentTitle = projections[titleIndex]?.title
        const title = documentTitle || `${schedule.model} · ${schedule.documentId}`
        const phases = [{ at: schedule.startsAt, type: schedule.action, boundary: 'start' as const }, ...(schedule.action === 'publish' && schedule.endsAt ? [{ at: schedule.endsAt, type: 'unpublish' as const, boundary: 'end' as const }] : [])]
        return phases.filter(phase => phase.at >= from && phase.at < to && (!type || type === phase.type) && (!requestedStatus || requestedStatus === schedule.status))
          .map(phase => ({ id: `schedule:${schedule.id}:${phase.boundary}`, type: phase.type, title, at: phase.at, timeZone: schedule.timeZone, status: schedule.status,
            models: [schedule.model], locales, scheduleId: schedule.id, version: schedule.version, model: schedule.model, documentId: schedule.documentId, ...(documentTitle ? { documentTitle } : {}), boundary: phase.boundary }))
      })
      events.push(...scheduleEvents)
      const releaseEvents = releaseCandidates.flatMap(release => {
        if (!release) return []
        const visibleEntries = release.entries.filter(entry => {
          const scopes = entry.locales.length ? entry.locales : [undefined]
          return scopes.every(locale => documentProjections.get(projectionKey({ model: entry.model, id: entry.documentId, ...(locale ? { locale } : {}) }))?.exists)
        })
        // Release metadata is visible only when every underlying operation is readable.
        if (visibleEntries.length !== release.entries.length) return []
        return [{ id: `release:${release.id}`, type: 'release' as const, title: release.name, at: release.scheduledAt!, timeZone: release.timeZone!,
          status: release.status, version: release.version, models: [...new Set(visibleEntries.map(entry => entry.model))], locales: [...new Set(visibleEntries.flatMap(entry => entry.locales))], releaseId: release.id }
        ]
      })
      events.push(...releaseEvents)
      events.sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id))
      return context.json({ contractVersion: 1, events })
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/schedules', async context => {
    try {
      const input = await managementBody(context.req.raw, 'jobScheduleCreate')
      const definition = runtime.modules.ordered.flatMap(module => module.jobs ?? []).find(job => job.name === input.name)
      if (!definition) throw new OperationError('OPERATION_NOT_FOUND', `Job "${input.name}" is not registered.`)
      if (!definition.admin?.input) return errorResponse(context, 403, 'INVALID_OPERATION', 'This registered job does not allow administrator supplied inputs.')
      const schedule = await runtime.jobs.createSchedule(input)
      return context.json({ contractVersion: 1, schedule }, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/schedules/:id', async context => {
    try {
      const id = requireJobId(context.req.param('id'))
      const input = await managementBody(context.req.raw, 'jobScheduleUpdate')
      if (input.input !== undefined) {
        const current = (await runtime.jobs.listSchedules()).find(item => item.id === id)
        const definition = current && runtime.modules.ordered.flatMap(module => module.jobs ?? []).find(job => job.name === current.name)
        if (!definition?.admin?.input) return errorResponse(context, 403, 'INVALID_OPERATION', 'This registered job does not allow administrator supplied inputs.')
      }
      const changed = await runtime.jobs.updateSchedule(id, input)
      return context.json({ contractVersion: 1, changed })
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/schedules/:id/active', async context => {
    try {
      const { active } = await managementBody(context.req.raw, 'jobScheduleActive')
      const changed = await runtime.jobs.setScheduleActive(requireJobId(context.req.param('id')), active)
      return context.json({ contractVersion: 1, changed })
    } catch (error) { return handleError(context, error) }
  })
  app.delete('/api/admin/management/v1/schedules/:id', async context => {
    try { return context.json({ contractVersion: 1, changed: await runtime.jobs.cancelSchedule(requireJobId(context.req.param('id'))) }) }
    catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/publication-schedules', async context => {
    try {
      const actorId = humanIssuer()
      const params = requireSearch(context.req.url, ['limit', 'before', 'status', 'model', 'documentId', 'locale'])
      const limit = parseInteger(params.get('limit'), 50, 'limit')
      if (limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'limit must be at most 100.')
      const status = params.get('status') ?? undefined
      if (status && !['modifying', 'scheduled', 'publishing', 'active', 'unpublishing', 'completed', 'failed', 'conflict', 'expired', 'cancelled'].includes(status)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown publication schedule status.')
      const all = await runtime.accessManagement.canUser(actorId, 'publication:schedule-manage-any')
      const schedules = await runtime.publicationSchedules.list({ limit, ...(params.get('before') ? { before: params.get('before')! } : {}), ...(status ? { status: status as import('@aonida/runtime').PublicationScheduleStatus } : {}), ...(params.get('model') ? { model: params.get('model')! } : {}), ...(params.get('documentId') ? { documentId: params.get('documentId')! } : {}), ...(params.get('locale') ? { locale: params.get('locale')! } : {}), ...(!all ? { createdBy: actorId } : {}) })
      return context.json({ contractVersion: 1, schedules } satisfies ManagementPublicationSchedulesResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/publication-schedules/:id', async context => {
    try {
      const actorId = humanIssuer(), schedule = await runtime.publicationSchedules.get(requireJobId(context.req.param('id')))
      if (!schedule) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such publication schedule.')
      if (schedule.createdBy !== actorId && !await runtime.accessManagement.canUser(actorId, 'publication:schedule-manage-any')) return errorResponse(context, 403, 'INVALID_OPERATION', 'This schedule is not available to the current editor.')
      return context.json({ contractVersion: 1, schedule } satisfies ManagementPublicationScheduleResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/models/:model/documents/:id/publication-schedules', async context => {
    try {
      const input = await managementBody(context.req.raw, 'publicationScheduleCreate')
      const schedule = await runtime.publicationSchedules.create({ ...input, model: context.req.param('model'), documentId: context.req.param('id') }, humanIssuer())
      return context.json({ contractVersion: 1, schedule } satisfies ManagementPublicationScheduleResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/publication-schedules/:id', async context => {
    try {
      const input = await managementBody(context.req.raw, 'publicationScheduleUpdate')
      const schedule = await runtime.publicationSchedules.update(requireJobId(context.req.param('id')), input, humanIssuer())
      return context.json({ contractVersion: 1, schedule } satisfies ManagementPublicationScheduleResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/publication-schedules/:id/cancel', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'publicationScheduleAction')
      const schedule = await runtime.publicationSchedules.cancel(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, schedule } satisfies ManagementPublicationScheduleResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/publication-schedules/:id/retry', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'publicationScheduleAction')
      const schedule = await runtime.publicationSchedules.retry(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, schedule } satisfies ManagementPublicationScheduleResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/content-releases', async context => {
    try {
      const actorId = humanIssuer()
      const params = requireSearch(context.req.url, ['limit', 'before', 'status'])
      const limit = parseInteger(params.get('limit'), 50, 'limit')
      if (limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'limit must be at most 100.')
      const status = params.get('status') as import('@aonida/runtime').ContentReleaseStatus | null
      if (status && !['draft','scheduled','executing','completed','failed','conflict','cancelled','archived'].includes(status)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown content release status.')
      const releases = await runtime.contentReleases.list({ limit, ...(params.get('before') ? { before: params.get('before')! } : {}), ...(status ? { status } : {}), createdBy: actorId })
      return context.json({ contractVersion: 1, releases } satisfies ManagementContentReleasesResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/content-releases/:id', async context => {
    try {
      const actorId = humanIssuer(), release = await runtime.contentReleases.get(requireJobId(context.req.param('id')))
      if (!release) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such content release.')
      if (release.createdBy !== actorId && !await runtime.accessManagement.canUser(actorId, 'documents:write')) return errorResponse(context, 403, 'INVALID_OPERATION', 'This release is not available to the current editor.')
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseCreate')
      const release = await runtime.contentReleases.create(input, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/content-releases/:id', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseUpdate')
      const release = await runtime.contentReleases.update(requireJobId(context.req.param('id')), input, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/review', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const result = await runtime.contentReleases.review(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release: result.release, review: { ready: result.ready, issues: result.issues } } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/publish', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.publish(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/retry', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.retry(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/schedule', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseSchedule')
      const release = await runtime.contentReleases.schedule(requireJobId(context.req.param('id')), input.expectedVersion, new Date(input.at), input.timeZone, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/content-releases/:id/schedule', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseSchedule')
      const release = await runtime.contentReleases.reschedule(requireJobId(context.req.param('id')), input.expectedVersion, new Date(input.at), input.timeZone, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/cancel', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.cancel(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/archive', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.archive(requireJobId(context.req.param('id')), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const project = await runtime.project.get()
      const principal = principals.getStore()
      const visible = principal && principal.type !== 'user' && principal.access.models !== '*' ? new Set(principal.access.models) : undefined
      const models = managementModelSummaries(runtime.schema, project).filter(model => !visible || visible.has(model.id))
      const response: ManagementModelListResponse = { contractVersion: 1, models, total: models.length }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const project = await runtime.project.get()
      const model = managementModelSchema(runtime.schema, project, context.req.param('model'))
      if (!model) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', `Model "${context.req.param('model')}" does not exist.`)
      const response: ManagementModelResponse = { contractVersion: 1, model }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/configuration', async context => {
    try {
      return context.json({ contractVersion: 1, configuration: await runtime.project.exportConfiguration() } satisfies ManagementConfigurationResponse)
    } catch (error) { return handleError(context, error) }
  })

  // Read-only: compares and describes, persists nothing.
  app.post('/api/admin/management/v1/configuration/plan', async context => {
    try {
      const { configuration } = await managementBody(context.req.raw, 'configurationPlan')
      return context.json({ contractVersion: 1, plan: await runtime.project.planConfiguration(configuration) } satisfies ManagementConfigurationPlanResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/configuration/apply', async context => {
    try {
      const { plan } = await managementBody(context.req.raw, 'configurationApply')
      return context.json({ contractVersion: 1, result: await runtime.project.applyConfiguration(plan) } satisfies ManagementConfigurationApplyResponse)
    } catch (error) { return handleError(context, error) }
  })

  // Availability only: no provider call, no adapter details.
  app.get('/api/admin/management/v1/translation', context => context.json({ contractVersion: 1, ...runtime.translation.status() } satisfies ManagementTranslationStatusResponse))

  app.get('/api/admin/management/v1/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const response: ManagementLocalesResponse = managementLocalesResponse(await runtime.project.get())
      return context.json(response)
    }
    catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/locales/:code', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const project = await runtime.project.get()
      const code = canonicalLocaleCode(context.req.param('code'))
      const locale = project.locales.find(item => item.code === code)
      if (!locale) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', `Locale "${code}" is not registered.`)
      const response: ManagementLocaleResponse = { contractVersion: 1, locale }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/locales', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const locale = await runtime.project.registerLocale(await managementBody(context.req.raw, 'localeCreate'))
      const response: ManagementLocaleResponse = { contractVersion: 1, locale }
      return context.json(response, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/locales/:code', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const metadata = await managementBody(context.req.raw, 'localeUpdate')
      const response: ManagementLocaleResponse = { contractVersion: 1, locale: await runtime.project.updateLocale({ code: context.req.param('code'), ...metadata }) }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/default-locale', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const body = await managementBody(context.req.raw, 'defaultLocale')
      return context.json(managementProjectResponse(await runtime.project.setDefaultLocale(requiredString(body.code, 'code'))))
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/management/v1/locales/:code', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      await runtime.project.deleteLocale(context.req.param('code'))
      const response: ManagementLocaleDeleteResponse = { contractVersion: 1, deleted: canonicalLocaleCode(context.req.param('code')) }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const result = await runtime.project.getModelLocalePolicy(context.req.param('model'))
      const response: ManagementModelLocalePolicyResponse = { contractVersion: 1, ...result }
      return context.json(response)
    }
    catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/models/:model/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const input = await managementBody(context.req.raw, 'modelLocalePolicyUpdate')
      const result = await runtime.project.setModelLocalePolicy(context.req.param('model'), input.policy, input.expectedPolicy)
      const response: ManagementModelLocalePolicyResponse = { contractVersion: 1, ...result }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/management/v1/models/:model/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const body = await managementBody(context.req.raw, 'modelLocalePolicyReset')
      const result = await runtime.project.resetModelLocalePolicy(context.req.param('model'), body.expectedPolicy)
      const response: ManagementModelLocalePolicyResponse = { contractVersion: 1, ...result }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/media', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const result = await runtime.media.list({ ...mediaCatalogQuery(context.req.url), context: dashboardContext })
      const response: ManagementMediaListResponse = { contractVersion: 1, result }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/redirects', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const params = requireSearch(context.req.url, ['scopeKey', 'query', 'statusCode', 'origin', 'enabled', 'sort', 'page', 'limit'])
      const scopeKey = params.get('scopeKey')
      if (scopeKey !== null && !/^[a-z][a-z0-9-]{0,62}$/.test(scopeKey)) throw new OperationError('INVALID_OPERATION', 'scopeKey must be a stable redirect scope key.')
      const scopes = scopeKey ? await runtime.redirects.scopes.list() : undefined
      const selectedScope = scopeKey ? scopes?.find(scope => scope.key === scopeKey) : undefined
      if (scopeKey && !selectedScope) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', `Redirect scope "${scopeKey}" was not found.`)
      const status = params.get('statusCode')
      const origin = params.get('origin')
      const enabled = params.get('enabled')
      const sort = params.get('sort')
      if (status !== null && status !== '301' && status !== '302' || origin !== null && origin !== 'manual' && origin !== 'automatic' ||
          enabled !== null && enabled !== 'true' && enabled !== 'false' || sort !== null && !['source-asc', 'source-desc', 'updated-asc', 'updated-desc'].includes(sort)) {
        throw new OperationError('INVALID_OPERATION', 'Invalid redirect filter.')
      }
      const page = optionalQueryInt(params, 'page') ?? 1
      const limit = optionalQueryInt(params, 'limit') ?? 20
      const result = await runtime.redirects.list({ page, limit,
        ...(selectedScope ? { scopeId: selectedScope.id } : {}),
        ...(params.get('query') ? { query: params.get('query')! } : {}),
        ...(status ? { statusCode: Number(status) as 301 | 302 } : {}),
        ...(origin ? { origin: origin as 'manual' | 'automatic' } : {}),
        ...(enabled ? { enabled: enabled === 'true' } : {}), ...(sort ? { sort: sort as 'source-asc' | 'source-desc' | 'updated-asc' | 'updated-desc' } : {}),
      })
      return context.json({ contractVersion: 1, ...result, page, limit })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/redirects', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const input = await managementBody(context.req.raw, 'redirectCreate')
      const redirect = await runtime.redirects.create(input)
      return context.json({ contractVersion: 1, redirect }, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/redirects/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const input = await managementBody(context.req.raw, 'redirectUpdate')
      const redirect = await runtime.redirects.update(context.req.param('id'), input)
      return context.json({ contractVersion: 1, redirect })
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/management/v1/redirects/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const id = context.req.param('id')
      const deleted = await runtime.redirects.delete(id)
      if (!deleted) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The redirect rule was not found.')
      return context.json({ contractVersion: 1, deleted: true, id })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/redirects/scopes', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const scopes = await runtime.redirects.scopes.list()
      return context.json({ contractVersion: 1, scopes })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/redirects/scopes', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const input = await managementBody(context.req.raw, 'redirectScopeCreate')
      const scope = await runtime.redirects.scopes.create(input)
      return context.json({ contractVersion: 1, scope }, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/redirects/scopes/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const input = await managementBody(context.req.raw, 'redirectScopeUpdate')
      const scope = await runtime.redirects.scopes.update(context.req.param('id'), input)
      return context.json({ contractVersion: 1, scope })
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/management/v1/redirects/scopes/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!runtime.redirects) return errorResponse(context, 404, 'NOT_FOUND', 'The Redirects module is not enabled.')
      const id = context.req.param('id')
      const deleted = await runtime.redirects.scopes.delete(id)
      if (!deleted) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The redirect scope was not found.')
      return context.json({ contractVersion: 1, deleted: true, id })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/media/:model/:id/metadata', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const metadata = await runtime.media.stat({ model: context.req.param('model'), id: context.req.param('id'), context: dashboardContext })
      if (!metadata) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The asset or its file is unavailable.')
      const response: ManagementMediaMetadataResponse = { contractVersion: 1, metadata }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/media/:model/:id/usage', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const query = requireSearch(context.req.url, ['page', 'limit'])
      const page = optionalQueryInt(query, 'page')
      const limit = optionalQueryInt(query, 'limit')
      const usage = await runtime.media.usage({ model: context.req.param('model'), id: context.req.param('id'),
        ...(page === undefined ? {} : { page }), ...(limit === undefined ? {} : { limit }), context: dashboardContext })
      const response: ManagementMediaUsageResponse = { contractVersion: 1, usage }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/media/:model/:id/renditions', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const renditions = await runtime.media.renditions({ model: context.req.param('model'), id: context.req.param('id'), context: dashboardContext })
      const response: ManagementMediaRenditionsResponse = { contractVersion: 1, renditions }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/media/:model/:id/renditions', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const params = requireSearch(context.req.url, ['recipe', 'filename', 'processing'])
      const recipeText = params.get('recipe')
      if (!recipeText || recipeText.length > 16_384) throw new OperationError('INVALID_OPERATION', 'A valid recipe query parameter is required.')
      let recipe: unknown
      try { recipe = JSON.parse(recipeText) } catch { throw new OperationError('INVALID_OPERATION', 'The recipe query parameter must be valid JSON.') }
      const processing = params.get('processing') ?? 'browser'
      if (processing === 'server') {
        const rendition = await runtime.media.createServerRendition({ model: context.req.param('model'), id: context.req.param('id'), recipe: recipe as import('@aonida/runtime/media').MediaRecipe,
          ...(params.get('filename') ? { filename: params.get('filename')! } : {}), signal: context.req.raw.signal })
        const response: ManagementMediaRenditionResponse = { contractVersion: 1, rendition }
        return context.json(response, 201)
      }
      if (processing !== 'browser') throw new OperationError('INVALID_OPERATION', 'Rendition processing must be browser or server.')
      const body = context.req.raw.body
      if (!body) throw new OperationError('INVALID_OPERATION', 'Rendition body is required.')
      const rendition = await runtime.media.createRendition({ model: context.req.param('model'), id: context.req.param('id'), recipe: recipe as import('@aonida/runtime/media').MediaRecipe,
        ...(params.get('filename') ? { filename: params.get('filename')! } : {}), body, context: dashboardContext })
      const response: ManagementMediaRenditionResponse = { contractVersion: 1, rendition }
      return context.json(response, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.on(['GET', 'HEAD'], '/api/admin/management/v1/media/:model/:id/file', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const query = requireSearch(context.req.url, ['download', 'rendition'])
      const download = query.get('download')
      if (download !== null && download !== '1' && download !== '0') throw new OperationError('QUERY_VALIDATION_ERROR', 'download must be 1 or 0.')
      const identity = { model: context.req.param('model'), id: context.req.param('id') }
      const renditionId = query.get('rendition') ?? undefined
      const metadata = await runtime.media.stat({ ...identity, ...(renditionId ? { renditionId } : {}), context: dashboardContext })
      if (!metadata) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The asset or its file is unavailable.')
      const range = parseByteRange(context.req.header('range'), metadata.size)
      if (range === false) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${metadata.size}`, 'accept-ranges': 'bytes' } })
      if (context.req.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers: mediaHeaders(metadata, range, download === '1') })
      const file = await runtime.media.get({ ...identity, ...(renditionId ? { renditionId } : {}), ...(range ? { start: range.start, end: range.end } : {}), context: dashboardContext })
      if (!file) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The asset file is unavailable.')
      return new Response(file.body, { status: range ? 206 : 200, headers: mediaHeaders(file, range, download === '1') })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/media/:model/upload', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) throw new OperationError('INVALID_OPERATION', `Model "${model.id}" is not an upload collection.`)
      const params = requireSearch(context.req.url, ['filename', 'kind', 'kinds'])
      const filename = params.get('filename')
      if (!filename) throw new OperationError('INVALID_OPERATION', 'filename is required.')
      const kind = params.get('kind') as MediaKind | null
      if (kind !== null && !mediaKinds.includes(kind)) throw new OperationError('INVALID_OPERATION', 'Invalid media kind.', { errorReason: 'mediaTypeUnsupported' })
      const kinds = mediaKindList(params.get('kinds'))
      const body = context.req.raw.body
      if (!body) throw new OperationError('INVALID_OPERATION', 'Upload body is required.')
      const uploaded = await runtime.media.upload({ model: model.id, filename, contentType: context.req.header('content-type') ?? 'application/octet-stream',
        body, data: {}, ...(kind ? { kind } : {}), ...(kinds ? { kinds } : {}), context: dashboardContext })
      const response: ManagementMediaUploadResponse = { contractVersion: 1, model: model.id, id: uploaded.document.id, file: uploaded.file }
      return context.json(response, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.patch('/api/admin/management/v1/media/:model/:id/metadata', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) throw new OperationError('INVALID_OPERATION', `Model "${model.id}" is not an upload collection.`)
      const body = await managementBody(context.req.raw, 'mediaUpdate')
      const data = requireData(body.data)
      const expectedUpdatedAt = requiredString(body.expectedUpdatedAt, 'expectedUpdatedAt')
      if (!Number.isFinite(Date.parse(expectedUpdatedAt))) throw new OperationError('INVALID_OPERATION', 'expectedUpdatedAt must be a valid timestamp.')
      const document = await runtime.api.update({ model: model.id, id: context.req.param('id'), data: data as Record<string, JsonValue>,
        expectedUpdatedAt, context: dashboardContext })
      return context.json({ contractVersion: 1, model: model.id, id: document.id, updatedAt: document.updatedAt } satisfies ManagementMediaUpdateResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/management/v1/media/:model/:id', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      await managementBody(context.req.raw, 'mediaDelete')
      const deleted = await runtime.media.delete({ model: context.req.param('model'), id: context.req.param('id'), context: dashboardContext })
      return context.json({ contractVersion: 1, model: context.req.param('model'), id: context.req.param('id'), deleted } satisfies ManagementMediaDeleteResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.singleton) return errorResponse(context, 400, 'COLLECTION_REQUIRED', `Model "${model.id}" is a singleton.`)
      const params = requireSearch(context.req.url, ['page', 'limit', 'locale', 'stage', 'fields', 'where', 'sort'])
      const page = parseInteger(params.get('page'), 1, 'page')
      const limit = parseInteger(params.get('limit'), 20, 'limit')
      if (page > 1_000_000 || limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'page must be at most 1000000 and limit must be at most 100.')
      const selectedFields = params.has('fields') ? params.get('fields')!.split(',') : undefined
      if (selectedFields && (selectedFields.length === 0 || selectedFields.length > 50 || selectedFields.some(field => !field) || new Set(selectedFields).size !== selectedFields.length)) {
        throw new OperationError('QUERY_VALIDATION_ERROR', 'fields must contain at most 50 unique top-level field names.')
      }
      if (selectedFields?.some(name => !model.fields.some(field => field.name === name))) {
        throw new OperationError('QUERY_VALIDATION_ERROR', 'fields may select only known top-level schema fields.')
      }
      const where = params.has('where') ? parseWhereParameter(params.get('where')!) : undefined
      const sort = params.get('sort')?.split(',')
      if (sort && (sort.length > 8 || sort.some(field => !field || field.length > 128))) throw new OperationError('QUERY_VALIDATION_ERROR', 'sort must contain at most eight schema field names.')
      const readPrincipal = principals.getStore()
      const rolePrincipal = readPrincipal?.type === 'user' && !readPrincipal.superAdmin ? readPrincipal : undefined
      const compiledModel = runtime.schema.models.find(candidate => candidate.id === model.id)!
      const fieldPermissions = principalFieldPermissions(readPrincipal, model.id, compiledModel, runtime.schema.models)
      const roleReadFields = fieldPermissions
        ? roleReadableFields(model.id, compiledModel.fields, fieldPermissions)
        : undefined
      if (roleReadFields) {
        const readable = new Set(roleReadFields)
        const requested = selectedFields ?? roleReadFields
        if (requested.some(field => !readable.has(field))) return errorResponse(context, 403, 'FORBIDDEN', 'The user cannot read one or more requested fields.')
        if (where && [...whereFieldNames(where)].some(path => !isRoleQueryablePath(model.id, compiledModel.fields, path, fieldPermissions!))) {
          return errorResponse(context, 403, 'FORBIDDEN', 'The query filters on a field the user cannot read.')
        }
        if (sort?.some(value => {
          const path = value.startsWith('-') ? value.slice(1) : value
          return path !== 'id' && path !== 'createdAt' && path !== 'updatedAt' && !isRoleQueryablePath(model.id, compiledModel.fields, path, fieldPermissions!)
        })) return errorResponse(context, 403, 'FORBIDDEN', 'The query sorts on a field the user cannot read.')
      }
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const result = await runtime.api.find({ model: model.id, ...(locale ? { locale } : {}), ...(where ? { where } : {}),
        stage, sort: sort ?? ['-updatedAt'], page, limit, context: dashboardContext })
      const projectionFields = selectedFields ?? roleReadFields
      const items: readonly ManagementDocumentListItem[] = roleReadFields ? result.docs.map(document =>
        projectRoleDocument(model.id, document, compiledModel.fields.filter(field => projectionFields!.includes(field.name)), fieldPermissions!) as ManagementDocumentListItem
      ) : selectedFields ? result.docs.map(document => {
        const projection = Object.create(null) as Record<string, JsonValue>
        projection.id = document.id
        projection.createdAt = document.createdAt
        projection.updatedAt = document.updatedAt
        if (document.locale !== undefined) projection.locale = document.locale
        if (document.localeId !== undefined) projection.localeId = document.localeId
        if (document.version !== undefined) projection.version = document.version
        if (document.status !== undefined) projection.status = document.status
        for (const field of selectedFields!) {
          const value = document[field]
          if (value !== undefined) projection[field] = value
        }
        return projection as ManagementDocumentListItem
      }) : result.docs
      const withCapabilities = await Promise.all(items.map(async item => ({ ...item,
        recordCapabilities: await recordCapabilities(model.id, item.id, locale, stage),
      })))
      const response: ManagementDocumentListResponse = { contractVersion: 1, items: withCapabilities, total: result.totalDocs, page, limit }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const params = requireSearch(context.req.url, ['locale', 'stage'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const document = await runtime.api.findById({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), stage, context: dashboardContext })
      if (!document) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested document does not exist.')
      const readPrincipal = principals.getStore()
      const rolePrincipal = readPrincipal?.type === 'user' && !readPrincipal.superAdmin ? readPrincipal : undefined
      const compiledModel = runtime.schema.models.find(candidate => candidate.id === model.id)!
      const fieldPermissions = principalFieldPermissions(readPrincipal, model.id, compiledModel, runtime.schema.models)
      const roleReadFields = fieldPermissions
        ? roleReadableFields(model.id, compiledModel.fields, fieldPermissions)
        : undefined
      const capabilities = await recordCapabilities(model.id, document.id, locale, stage)
      const projected = roleReadFields
        ? projectRoleDocument(model.id, document, compiledModel.fields.filter(field => roleReadFields.includes(field.name)), fieldPermissions!) as typeof document
        : document
      const response: ManagementDocumentResponse = { contractVersion: 1, document: { ...projected, recordCapabilities: capabilities } as typeof document }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/singleton', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.singleton) throw new OperationError('INVALID_OPERATION', 'This model is a collection.')
      const params = requireSearch(context.req.url, ['locale', 'stage'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const document = await runtime.api.get({ model: model.id, stage, ...(locale ? { locale } : {}), context: dashboardContext })
      if (!document) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested singleton is unavailable.')
      const principal = principals.getStore()
      const compiledModel = runtime.schema.models.find(candidate => candidate.id === model.id)!
      const fieldPermissions = principalFieldPermissions(principal, model.id, compiledModel, runtime.schema.models)
      const projected = fieldPermissions
        ? projectRoleDocument(model.id, document, compiledModel.fields.filter(field => roleReadableFields(model.id, [field], fieldPermissions).includes(field.name)), fieldPermissions) as typeof document
        : document
      return context.json({ contractVersion: 1, document: projected } satisfies ManagementDocumentResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/models/:model/singleton', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.singleton) throw new OperationError('INVALID_OPERATION', 'This model is a collection.')
      const body = await managementBody(context.req.raw, 'documentUpdate')
      const scope = body.scope
      if (scope === 'shared' && body.locale !== undefined) throw new OperationError('INVALID_OPERATION', 'Shared edits must omit locale.')
      const locale = scope === 'shared' ? undefined : await requestedLocale(model, scope === 'localized' ? requiredString(body.locale, 'locale') : optionalString(body.locale, 'locale'), runtime)
      // The first write needs no version. Core rejects an unversioned update once a versioned singleton exists.
      const expectedVersion = body.expectedVersion
      const document = await runtime.api.update({ model: model.id, ...(locale ? { locale } : {}), ...(scope ? { scope } : {}),
        data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion === undefined ? {} : { expectedVersion }), context: dashboardContext })
      return context.json({ contractVersion: 1, result: managementMutationResult(model.id, document) } satisfies ManagementDocumentMutationResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/localization', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', 'This model does not have localized content.')
      const params = requireSearch(context.req.url, ['stage'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const workspace = await runtime.api.getLocalization({ model: model.id, id: context.req.param('id'), stage, context: dashboardContext })
      if (!workspace) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested document is unavailable.')
      return context.json({ contractVersion: 1, workspace } satisfies ManagementDocumentLocalizationResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/quality', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const params = requireSearch(context.req.url, ['stage', 'locale'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const issues = await runtime.api.inspectQuality({ model: model.id, id: context.req.param('id'), stage, ...(locale ? { locale } : {}), context: dashboardContext })
      return context.json({ contractVersion: 1, issues } satisfies ManagementDocumentQualityResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/lifecycle', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have publication state.`)
      const params = requireSearch(context.req.url, ['locale'])
      const locale = params.has('locale') ? await resolveLocale(model, params.get('locale')!, runtime) : undefined
      const [lifecycle] = await runtime.api.getLifecycleMetadata({ model: model.id, ids: [context.req.param('id')], ...(locale ? { locale } : {}), context: dashboardContext })
      if (!lifecycle) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested document does not exist.')
      const response: ManagementDocumentLifecycleResponse = { contractVersion: 1, lifecycle }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/dependencies', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const params = requireSearch(context.req.url, ['direction', 'stage', 'locale', 'page'])
      const direction = params.get('direction')
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      if (direction !== 'incoming' && direction !== 'outgoing') throw new OperationError('QUERY_VALIDATION_ERROR', 'direction must be incoming or outgoing.')
      const locale = params.has('locale') ? await resolveLocale(model, params.get('locale')!, runtime) : undefined
      const result = await runtime.api.inspectDependencies({ model: model.id, id: context.req.param('id'), direction, stage,
        ...(locale ? { locale } : {}), page: parseInteger(params.get('page'), 1, 'page'), context: dashboardContext })
      const response: ManagementDocumentDependenciesResponse = { contractVersion: 1, direction, stage, ...result }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/impact', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const params = requireSearch(context.req.url, ['operation', 'locale', 'includeShared'])
      const operation = params.get('operation')
      if (operation !== 'publish' && operation !== 'publish-all' && operation !== 'unpublish' && operation !== 'trash' && operation !== 'restore') {
        throw new OperationError('QUERY_VALIDATION_ERROR', 'operation must be publish, publish-all, unpublish, trash or restore.')
      }
      const locale = params.has('locale') ? await resolveLocale(model, params.get('locale')!, runtime) : undefined
      const includeShared = params.get('includeShared')
      if (includeShared !== null && includeShared !== 'true' && includeShared !== 'false') throw new OperationError('QUERY_VALIDATION_ERROR', 'includeShared must be true or false.')
      const impact = await runtime.api.previewImpact({ model: model.id, id: context.req.param('id'), operation,
        ...(locale ? { locale } : {}), ...(includeShared === null ? {} : { includeShared: includeShared === 'true' }), context: dashboardContext })
      const response: ManagementDocumentImpactResponse = { contractVersion: 1, impact }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/revisions', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have revision history.`)
      const params = requireSearch(context.req.url, ['locale', 'page', 'limit'])
      const locale = params.has('locale') ? await resolveLocale(model, params.get('locale')!, runtime) : undefined
      const page = parseInteger(params.get('page'), 1, 'page')
      const limit = parseInteger(params.get('limit'), 20, 'limit')
      if (page > 1_000_000 || limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'page must be at most 1000000 and limit must be at most 100.')
      const result = await runtime.api.findRevisions({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), page, limit, includeSummaries: true, context: dashboardContext })
      return context.json({ contractVersion: 1, result })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/revisions/:revisionId', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have revision history.`)
      const revision = await runtime.api.findRevision({ model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId'), context: dashboardContext })
      if (!revision) return errorResponse(context, 404, 'REVISION_NOT_FOUND', 'Revision does not exist for this document.')
      return context.json({ contractVersion: 1, revision })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/revisions/:revisionId/restore', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not support revision restoration.`)
      const body = await managementBody(context.req.raw, 'revisionRestore')
      if (body.includeShared !== undefined && typeof body.includeShared !== 'boolean') throw new OperationError('INVALID_OPERATION', 'includeShared must be a boolean.')
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const document = await runtime.api.restoreRevision({ model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId'),
        ...(locale ? { locale } : {}), expectedVersion: requiredVersion(body.expectedVersion, true)!,
        ...(body.includeShared === true ? { includeShared: true } : {}), context: dashboardContext })
      const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: managementMutationResult(model.id, document) }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/trash', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const params = requireSearch(context.req.url, ['model', 'q', 'page'])
      const model = params.get('model')
      if (model) requireModel(models, model)
      const query = params.get('q')
      if (query && query.length > 120) throw new OperationError('QUERY_VALIDATION_ERROR', 'q must be at most 120 characters.')
      const page = parseInteger(params.get('page'), 1, 'page')
      if (page > 1_000_000) throw new OperationError('QUERY_VALIDATION_ERROR', 'page must be at most 1000000.')
      const result = await runtime.api.listTrash({ ...(model ? { model } : {}), ...(query ? { query } : {}), page, context: dashboardContext })
      const entries = await Promise.all(result.entries.map(async entry => ({ ...entry,
        recordCapabilities: await recordCapabilities(entry.model, entry.id, undefined, 'draft', true),
      })))
      const response: ManagementTrashResponse = { contractVersion: 1, ...result, entries, page }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/trash', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.upload || model.singleton) throw new OperationError('INVALID_OPERATION', 'This model does not support Trash.')
      const body = await managementBody(context.req.raw, 'documentTrash')
      const impactToken = readImpactToken(body.impactToken)
      if (!impactToken) throw new OperationError('INVALID_OPERATION', 'Acquire and review the Trash impact before confirming.')
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const deleted = await runtime.api.delete({ model: model.id, id: context.req.param('id'), context: dashboardContext,
        impactToken, ...(expectedVersion === undefined ? {} : { expectedVersion }) })
      return context.json({ contractVersion: 1, model: model.id, id: context.req.param('id'), trashed: deleted } satisfies ManagementDocumentTrashResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/trash/restore', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await managementBody(context.req.raw, 'trashRestore')
      const trashedAt = requiredString(body.trashedAt, 'trashedAt')
      if (!Number.isFinite(Date.parse(trashedAt))) throw new OperationError('INVALID_OPERATION', 'trashedAt must be a valid timestamp.')
      const impactToken = readImpactToken(body.impactToken)
      if (!impactToken) throw new OperationError('INVALID_OPERATION', 'Acquire and review the restoration impact before confirming.')
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const restored = await runtime.api.restoreTrash({ model: model.id, id: context.req.param('id'), trashedAt, impactToken,
        context: dashboardContext, ...(expectedVersion === undefined ? {} : { expectedVersion }) })
      const response: ManagementTrashRestoreResponse = { contractVersion: 1, restored, model: model.id, id: context.req.param('id') }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.singleton) return errorResponse(context, 400, 'COLLECTION_REQUIRED', `Model "${model.id}" is a singleton.`)
      const body = await managementBody(context.req.raw, 'documentCreate')
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const input: ManagementDocumentCreateInput = { ...(locale ? { locale } : {}), data: requireData(body.data) as Record<string, JsonValue> }
      const document = await runtime.api.create({ model: model.id, ...input, context: dashboardContext })
      const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: managementMutationResult(model.id, document) }
      return context.json(response, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/locales', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" does not support localized variants.`)
      const body = await managementBody(context.req.raw, 'documentCreateLocale')
      const locale = await resolveLocale(model, requiredString(body.locale, 'locale'), runtime)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const document = await runtime.api.createLocale({ model: model.id, id: context.req.param('id'), locale: locale!,
        data: requireData(body.data) as Record<string, JsonValue>, context: dashboardContext,
        ...(expectedVersion === undefined ? {} : { expectedVersion }) })
      const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: managementMutationResult(model.id, document) }
      return context.json(response, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/management/v1/models/:model/documents/:id/locales/:locale', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await managementBody(context.req.raw, 'documentDeleteLocale')
      const locale = await resolveLocale(model, context.req.param('locale'), runtime)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const deleted = await runtime.api.deleteLocale({ model: model.id, id: context.req.param('id'), locale: locale!, context: dashboardContext,
        ...(expectedVersion === undefined ? {} : { expectedVersion }) })
      return context.json({ contractVersion: 1, model: model.id, id: context.req.param('id'), locale, deleted } satisfies ManagementLocaleVariantDeleteResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.patch('/api/admin/management/v1/models/:model/documents/:id', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.upload) throw new OperationError('INVALID_OPERATION', 'Use the media metadata operation with an expected timestamp.')
      const body = await managementBody(context.req.raw, 'documentUpdate')
      const scope = body.scope
      if (scope !== undefined && scope !== 'shared' && scope !== 'localized') throw new OperationError('INVALID_OPERATION', 'scope must be "shared" or "localized".')
      if (scope === 'shared' && body.locale !== undefined) throw new OperationError('INVALID_OPERATION', 'Shared edits must omit locale.')
      const locale = scope === 'shared' ? undefined : await requestedLocale(model, scope === 'localized' ? requiredString(body.locale, 'locale') : optionalString(body.locale, 'locale'), runtime)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const input: ManagementDocumentUpdateInput = { ...(locale ? { locale } : {}), ...(scope ? { scope } : {}),
        data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion === undefined ? {} : { expectedVersion }) }
      const document = await runtime.api.update({ model: model.id, id: context.req.param('id'), ...input, context: dashboardContext })
      const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: managementMutationResult(model.id, document) }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/publish-all', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const input = await managementBody(context.req.raw, 'documentPublishAll')
      const result = await runtime.api.publishAll({ model: model.id, id: context.req.param('id'), ...input, context: dashboardContext })
      return context.json({ contractVersion: 1, result } satisfies ManagementPublishAllResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/discard-draft', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const { locale, expectedVersion, includeShared } = await managementBody(context.req.raw, 'revisionRestore')
      const target = await requestedLocale(model, locale, runtime)
      const document = await runtime.api.discardDraft({ model: model.id, id: context.req.param('id'), expectedVersion,
        ...(target ? { locale: target } : {}), ...(includeShared === undefined ? {} : { includeShared }), context: dashboardContext })
      return context.json({ contractVersion: 1, result: managementMutationResult(model.id, document) } satisfies ManagementDocumentMutationResponse)
    } catch (error) { return handleError(context, error) }
  })

  for (const action of ['publish', 'unpublish'] as const) {
    app.post(`/api/admin/management/v1/models/:model/documents/:id/${action}`, async context => {
      context.header('Cache-Control', 'no-store')
      try {
        const model = requireModel(models, context.req.param('model'))
        const body = await managementBody(context.req.raw, action === 'publish' ? 'documentPublish' : 'documentUnpublish')
        const locale = await requestedLocale(model, body.locale, runtime)
        const { expectedVersion, impactToken } = body
        if (action === 'publish') {
          const input: ManagementDocumentLifecycleInput = { ...(locale ? { locale } : {}), expectedVersion,
            ...('includeShared' in body && body.includeShared === true ? { includeShared: true } : {}), ...(impactToken ? { impactToken } : {}) }
          const document = await runtime.api.publish({ model: model.id, id: context.req.param('id'), ...input, context: dashboardContext })
          const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: managementMutationResult(model.id, document) }
          return context.json(response)
        }
        const changed = await runtime.api.unpublish({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), context: dashboardContext, expectedVersion, ...(impactToken ? { impactToken } : {}) })
        const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: { model: model.id, id: context.req.param('id'), changed, version: changed ? expectedVersion + 1 : expectedVersion } }
        return context.json(response)
      } catch (error) { return handleError(context, error) }
    })
  }

  app.post('/api/admin/management/v1/models/:model/collection-changes/:step', async context => {
    try {
      const step = context.req.param('step')
      if (step !== 'preview' && step !== 'execute') return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Unknown collection operation.')
      const model = requireModel(models, context.req.param('model'))
      const body = await managementBody(context.req.raw, 'collectionChange')
      // Same reviewed-token flow as the Dashboard: execute only accepts the token issued by its own preview.
      const result = await changeCollection(model, body as unknown as Record<string, unknown>, step === 'execute')
      return context.json({ contractVersion: 1, ...result } satisfies ManagementCollectionChangeResponse)
    } catch (error) { return handleError(context, error) }
  })

  const transferOwner = () => {
    const principal = principals.getStore()
    if (principal?.type !== 'user') throw new OperationError('TRANSFER_ACCESS_DENIED', 'Background transfers require a signed-in editor.')
    return principal.id.replace(/^user:/, '')
  }
  const transferJobIdentity = (id: string) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw new OperationError('OPERATION_NOT_FOUND', 'Transfer unavailable.')
    }
    return { jobId: id, ownerId: transferOwner() }
  }
  for (const action of ['inspect', 'validate', 'import', 'import-job'] as const) {
    app.post(`/api/admin/management/v1/models/:model/content-transfer/${action}`, async context => {
      try {
        if (!runtime.transfer) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Content Transfer is not enabled.')
        const background = action === 'import-job' ? runtime.transferBackground : undefined
        if (action === 'import-job' && !background) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Background Content Transfer is not enabled.')
        const model = requireModel(models, context.req.param('model'))
        const form = await boundedTransferForm(context.req.raw, 17 * 1024 * 1024)
        const file = form.get('file')
        if (!(file instanceof File)) throw new OperationError('INVALID_OPERATION', 'Choose one transfer file.')
        const locale = context.req.query('locale') === undefined ? undefined : canonicalLocaleCode(context.req.query('locale'))
        const config = action === 'inspect' ? undefined : parseTransferConfig(form.get('config'))
        const bytes = new Uint8Array(await file.arrayBuffer())
        const authorization = transferAuthorization(runtime, dashboardContext, principals.getStore(), model.id, locale, 'draft', 'import')
        if (action === 'inspect') {
          await authorization.assertModel({ model: model.id, ...(locale ? { locale } : {}), operation: 'write' })
          return context.json({ contractVersion: 1, ...await runtime.transfer.inspect({ bytes, filename: file.name }) })
        }
        const selectedLocale = config?.locale ?? locale
        const request = { bytes, filename: file.name, model: model.id, ...(config?.worksheet ? { worksheet: config.worksheet } : {}), ...(config?.mapping ? { mapping: config.mapping } : {}), ...(config?.idColumn ? { idColumn: config.idColumn } : {}), ...(config?.localeColumn ? { localeColumn: config.localeColumn } : {}), ...(selectedLocale ? { locale: selectedLocale } : {}), mode: config!.mode, ...(config?.matchField ? { matchField: config.matchField } : {}), ...(config?.emptyCell ? { emptyCell: config.emptyCell } : {}), authorization }
        if (action === 'validate') return context.json({ contractVersion: 1, ...await runtime.transfer.validate(request) })
        if (background) {
          const job = await background.enqueueImport({ ...request, ownerId: transferOwner() })
          return context.json({ contractVersion: 1, job }, 202)
        }
        const result = await runtime.transfer.importFile({ ...request, context: dashboardContext, signal: context.req.raw.signal })
        return context.json({ contractVersion: 1, ...result })
      } catch (error) { return handleError(context, error) }
    })
  }
  for (const action of ['export', 'export-job'] as const) app.post(`/api/admin/management/v1/models/:model/content-transfer/${action}`, async context => {
    try {
      if (!runtime.transfer) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Content Transfer is not enabled.')
      const background = action === 'export-job' ? runtime.transferBackground : undefined
      if (action === 'export-job' && !background) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Background Content Transfer is not enabled.')
      const model = requireModel(models, context.req.param('model'))
      const input = await managementBody(context.req.raw, 'transferExport')
      if (input.scope === 'selected' && !input.ids?.length) throw new OperationError('INVALID_OPERATION', 'Select one or more documents for selected export.')
      if (input.scope !== 'selected' && input.ids) throw new OperationError('INVALID_OPERATION', 'Document IDs are only valid for selected export.')
      const locale = input.locale ?? (context.req.query('locale') === undefined ? undefined : canonicalLocaleCode(context.req.query('locale')))
      const authorization = transferAuthorization(runtime, dashboardContext, principals.getStore(), model.id, locale, input.stage ?? 'draft', 'export')
      const compiled = runtime.schema.models.find(candidate => candidate.id === model.id)!
      const grants = principalFieldPermissions(principals.getStore(), model.id, compiled, runtime.schema.models)
      if (grants) {
        const queryPaths = [...(input.scope === 'filtered' && input.where ? whereFieldNames(input.where) : []),
          ...(input.sort ?? []).map(path => path.replace(/^-/, ''))]
        if (queryPaths.some(path => !['id', 'createdAt', 'updatedAt'].includes(path) && !isRoleQueryablePath(model.id, compiled.fields, path, grants))) {
          throw new OperationError('TRANSFER_ACCESS_DENIED', 'The export filters or sorts by an unavailable field.')
        }
      }
      const request = { model: model.id, format: input.format, ...(locale ? { locale } : {}), ...(input.locales ? { locales: input.locales } : {}),
        stage: input.stage ?? 'draft', ...(input.scope === 'selected' && input.ids ? { ids: input.ids } : {}),
        ...(input.scope === 'filtered' && input.where ? { where: input.where } : {}),
        ...(input.publication ? { publication: input.publication } : {}),
        ...(input.translation ? { translation: input.translation } : {}),
        ...(input.sort ? { sort: input.sort } : {}), ...(input.fields ? { fields: input.fields } : {}) }
      if (background) {
        const job = await background.enqueueExport({ ownerId: transferOwner(), request, authorization })
        return context.json({ contractVersion: 1, job }, 202)
      }
      const exported = await runtime.transfer.exportFile({ ...request, authorization })
      context.header('Content-Type', exported.contentType)
      context.header('Content-Disposition', `attachment; filename="${exported.filename}"`)
      context.header('Cache-Control', 'private, no-store')
      context.header('X-Aonida-Exported-Count', String(exported.count))
      return context.body(exported.bytes.slice().buffer as ArrayBuffer)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/content-transfer/jobs/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const job = await runtime.transferBackground?.get(transferJobIdentity(context.req.param('id')))
      return job ? context.json({ contractVersion: 1, job }) : errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Transfer unavailable.')
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-transfer/jobs/:id/cancel', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      await managementBody(context.req.raw, 'jobAction')
      const transfer = runtime.transferBackground
      const request = transferJobIdentity(context.req.param('id'))
      if (!transfer || !await transfer.get(request)) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Transfer unavailable.')
      const changed = await transfer.cancel(request)
      const job = await transfer.get(request)
      return job ? context.json({ contractVersion: 1, changed, job }) : errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Transfer unavailable.')
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/content-transfer/jobs/:id/artifact', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const file = await runtime.transferBackground?.download(transferJobIdentity(context.req.param('id')))
      if (!file) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Transfer artifact unavailable.')
      return new Response(file.body, { headers: { 'cache-control': 'private, no-store', 'content-type': file.contentType,
        'content-length': String(file.size), 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      } })
    } catch (error) { return handleError(context, error) }
  })

  // Provider-backed generation sends editorial content to the configured provider and may incur cost.
  // It is a POST under the ordinary mutation switch and origin checks, and it persists nothing.
  for (const mode of ['field', 'document', 'missing'] as const) {
    app.post(`/api/admin/management/v1/models/:model/documents/:id/translation/${mode}`, async context => {
      try {
        const model = requireModel(models, context.req.param('model'))
        const body = await managementBody(context.req.raw, 'translation')
        if (mode === 'field' ? body.field === undefined || body.fields !== undefined : body.field !== undefined) throw new OperationError('INVALID_OPERATION', mode === 'field' ? 'field is required and fields is not accepted.' : 'field is only accepted by the field operation.')
        if (mode === 'missing' && body.overwrite !== undefined) throw new OperationError('INVALID_OPERATION', 'overwrite is not accepted when translating missing content.')
        const target = { model: model.id, id: context.req.param('id'), sourceLocale: body.sourceLocale, targetLocale: body.targetLocale, signal: context.req.raw.signal, context: dashboardContext }
        const suggestion = mode === 'field' ? await runtime.translation.translateField({ ...target, field: body.field!, ...(body.overwrite === undefined ? {} : { overwrite: body.overwrite }) })
          : mode === 'document' ? await runtime.translation.translateDocument({ ...target, ...(body.overwrite === undefined ? {} : { overwrite: body.overwrite }), ...(body.fields === undefined ? {} : { fields: body.fields }) })
          : await runtime.translation.translateMissing({ ...target, ...(body.fields === undefined ? {} : { fields: body.fields }) })
        return context.json({ contractVersion: 1, suggestion } satisfies ManagementTranslationResponse)
      } catch (error) { return handleError(context, error) }
    })
  }

  // First-run provisioning. Authority is the operator-provisioned setup credential, and only until the first
  // administrator exists: from then on both routes answer 409, so an old token is never ongoing access.
  const allowSetupAttempt = attemptLimiter(10, 60_000)
  const setupAdministrator = (value: unknown) => {
    if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', 'Provide the Super Admin name, email and password.')
    assertKeys(value, ['name', 'email', 'password'])
    return { name: requiredString(value.name, 'name'), email: requiredString(value.email, 'email'), password: requiredString(value.password, 'password') }
  }
  const setupFailure = (context: Parameters<typeof errorResponse>[0], error: unknown) => {
    if (!(error instanceof ProvisioningError)) return handleError(context, error)
    return error.code === 'INVALID' ? errorResponse(context, 400, 'INVALID_OPERATION', error.message)
      : error.code === 'UNAVAILABLE' ? errorResponse(context, 503, 'AUTHENTICATION_UNAVAILABLE', error.message)
      : errorResponse(context, 409, error.code === 'ALREADY_PROVISIONED' ? 'ADMINISTRATOR_EXISTS' : 'SETUP_BUSY', error.message)
  }
  const setupAttemptKey = (context: { env: unknown; req: { raw: Request } }) => (context.env as { requestIP?: (request: Request) => { address: string } | null } | undefined)?.requestIP?.(context.req.raw)?.address ?? 'local'

  // Fresh installation: project, first locale and first administrator.
  app.post('/api/admin/setup', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      if (!allowSetupAttempt(setupAttemptKey(context))) return errorResponse(context, 429, 'RATE_LIMITED', 'Too many setup attempts. Wait a minute.')
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['projectName', 'locale', 'administrator'])
      if (!isRecord(body.locale)) throw new OperationError('INVALID_LOCALIZATION', 'Choose the initial content locale.')
      assertKeys(body.locale, ['code', 'label', 'direction', 'flag'])
      const locale = {
        code: requiredString(body.locale.code, 'locale.code'),
        ...(body.locale.label === undefined ? {} : { label: requiredString(body.locale.label, 'locale.label') }),
        ...(body.locale.direction === undefined ? {} : { direction: body.locale.direction as 'ltr' | 'rtl' }),
        ...(body.locale.flag === undefined ? {} : { flag: requiredString(body.locale.flag, 'locale.flag') }),
      }
      const administrator = setupAdministrator(body.administrator)
      const projectName = requiredString(body.projectName, 'projectName')
      // The administrator is validated and locked first; the project is initialized inside that lock. If the account
      // step then fails, the project stays initialized and the administrator-only route finishes the setup.
      await authentication.provisionSuperAdmin(administrator, async () => { await runtime.project.initialize({ projectName, locale }) })
      return context.json({ provisioned: true })
    } catch (error) { return setupFailure(context, error) }
  })

  // Existing initialized project that has no administrator yet: provisions the account without touching project, locales or content.
  app.post('/api/admin/setup/administrator', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      if (!allowSetupAttempt(setupAttemptKey(context))) return errorResponse(context, 429, 'RATE_LIMITED', 'Too many setup attempts. Wait a minute.')
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['administrator'])
      const administrator = setupAdministrator(body.administrator)
      if (!(await runtime.project.get()).initialized) return errorResponse(context, 409, 'PROJECT_NOT_INITIALIZED', 'Initialize the project first.')
      await authentication.provisionSuperAdmin(administrator)
      return context.json({ provisioned: true })
    } catch (error) { return setupFailure(context, error) }
  })

  app.get('/api/admin/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try { return context.json(await runtime.project.get()) }
    catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/locales', async context => {
    context.header('Cache-Control', 'no-store')
    try { return context.json({ locale: await runtime.project.registerLocale(parseLocaleMetadata(await readObjectBody(context.req.raw))) }) }
    catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/locales/:code', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['label', 'direction', 'flag'])
      return context.json({ locale: await runtime.project.updateLocale({ code: context.req.param('code'), ...parseLocaleMetadata(body, false) }) })
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/default-locale', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['code'])
      return context.json(await runtime.project.setDefaultLocale(requiredString(body.code, 'code')))
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/locales/:code', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      await runtime.project.deleteLocale(context.req.param('code'))
      return context.json({ deleted: true })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/model-locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try { return context.json({ policies: await runtime.project.listModelLocalePolicies() }) }
    catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try { return context.json(await runtime.project.getModelLocalePolicy(context.req.param('model'))) }
    catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/models/:model/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['mode', 'locales', 'expectedPolicy'])
      const requested = { mode: body.mode, ...(body.locales !== undefined ? { locales: body.locales } : {}) }
      return context.json(await runtime.project.setModelLocalePolicy(context.req.param('model'), parseModelLocalePolicy(requested),
        parseModelLocalePolicy(body.expectedPolicy)))
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/models/:model/locales', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['expectedPolicy'])
      return context.json(await runtime.project.resetModelLocalePolicy(context.req.param('model'), parseModelLocalePolicy(body.expectedPolicy)))
    }
    catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/editorial-feed', async context => {
    context.header('Cache-Control', 'private, no-store')
    if (!editorialFeed) return errorResponse(context, 404, 'METHOD_UNAVAILABLE', 'The editorial feed is unavailable.')
    try {
      const params = requireSearch(context.req.url, ['mode', 'locale', 'workspace', 'limit'])
      const mode = editorialFeedModes.find(candidate => candidate === params.get('mode'))
      const allLocales = workspaceRequested(params.get('workspace') ?? undefined)
      const requestedLocale = params.get('locale')
      const limit = parseInteger(params.get('limit'), editorialFeedDefaultLimit, 'limit')
      const project = await runtime.project.get()
      if (!mode || limit > editorialFeedMaxLimit || (requestedLocale !== null && (allLocales || !project.locales.some(locale => locale.code === requestedLocale)))) {
        throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid editorial feed mode, locale or limit.')
      }
      const locale = allLocales ? undefined : requestedLocale ?? project.defaultLocale
      const perspective = mode === 'published' ? 'published' : 'draft'
      // The loopback Playground actor has the same editorial model and field access as the document routes.
      // A host with restricted access must issue an equivalent SQL-representable grant or omit the scope.
      const grants = [...models.values()].filter(model => !model.upload && (mode === 'edited' || model.publishing))
        .map((model): EditorialFeedGrant => ({ model: model.id, ids: 'all', locales: model.localization === 'none' ? 'unlocalized'
          : modelLocalePolicy(model.id, project).mode === 'selected' ? effectiveModelLocales(model, project) : 'all', perspective,
          ...(perspective === 'draft' ? { comparePublication: true } : {}),
          ...(model.titleField && !model.singleton ? { titleField: model.titleField } : {}) }))
      const entries = await editorialFeed({ mode, limit, grants, ...(locale !== undefined ? { locale } : {}), signal: context.req.raw.signal })
      return context.json({ entries })
    } catch (error) {
      if (context.req.raw.signal.aborted) return new Response(null, { status: 499 })
      return handleError(context, error)
    }
  })

  app.on(['GET', 'POST'], '/api/admin/query-playground', async context => {
    context.header('Cache-Control', 'private, no-store')
    const actorId = principals.getStore()?.id
    if (!presetStore || !actorId || !await installation) {
      return errorResponse(context, 404, 'QUERY_PLAYGROUND_UNAVAILABLE', 'Query Playground is unavailable.')
    }
    try {
      if (context.req.method === 'GET') {
        const project = await runtime.project.get()
        return context.json({
          ...await presetStore.read(actorId),
          schema: publicQuerySchema(runtime.schema, runtime.content.cursorAvailable === true, {
            locales: project.locales.map(locale => locale.code),
            ...(project.defaultLocale === undefined ? {} : { defaultLocale: project.defaultLocale }),
          }),
        })
      }
      const input = await readObjectBody(context.req.raw)
      let createdPresetId: string | undefined
      const library = await presetStore.update(actorId, current => {
        const next = changePresetLibrary(current, input)
        if (input.action === 'createPreset') createdPresetId = next.presets.at(-1)?.id
        return next
      })
      return context.json(createdPresetId ? { ...library, createdPresetId } : library)
    } catch (error) {
      if (error instanceof PresetError) return errorResponse(context, error.status, error.code, error.message)
      if (error instanceof PayloadTooLargeError) return errorResponse(context, 413, 'REQUEST_TOO_LARGE', 'The request exceeds its size limit.')
      if (error instanceof OperationError) return errorResponse(context, 400, 'INVALID_PRESET', 'Preset input is invalid.')
      return errorResponse(context, 503, 'QUERY_PLAYGROUND_UNAVAILABLE', 'Query Playground is unavailable.')
    }
  })

  app.get('/api/admin/search', async context => {
    context.header('Cache-Control', 'private, no-store')
    if (!canSearchDashboard()) return errorResponse(context, 403, 'SEARCH_DISABLED', 'Dashboard search is unavailable for this server.')
    try {
      const params = requireSearch(context.req.url, ['q', 'locale', 'stage', 'workspace', 'scope'])
      const stage = params.get('stage')
      if (stage !== 'draft' && stage !== 'published') throw new OperationError('QUERY_VALIDATION_ERROR', 'stage must be draft or published.')
      const locale = params.get('locale') ?? undefined
      const area = params.get('scope') ?? 'all'
      const scope = area === 'all' || area === 'media' ? area : area.startsWith('model:') ? { model: area.slice(6) } : undefined
      if (!scope) throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid search scope.')
      const result = await runtime.search({
        query: params.get('q') ?? '', stage, scope, allLocales: workspaceRequested(params.get('workspace') ?? undefined),
        ...(locale !== undefined ? { locale } : {}),
        visibility: { grants: searchGrants }, signal: context.req.raw.signal,
      })
      return context.json({ ...result, results: result.results.map(hit => ({
        kind: hit.kind, model: hit.model, id: hit.id, title: hit.title, collection: models.get(hit.model)!.label,
        singleton: hit.kind === 'singleton', stage, ...(hit.locale ? { locale: hit.locale } : {}),
      })) })
    } catch (error) {
      if (context.req.raw.signal.aborted) return new Response(null, { status: 499 })
      if (error instanceof OperationError && (error.code === 'SEARCH_TIMEOUT' || error.code === 'SEARCH_INCOMPLETE' || error.code === 'SEARCH_INDEX_INCOMPLETE' || error.code === 'SEARCH_UNAVAILABLE')) {
        const feedback = {
          SEARCH_TIMEOUT: [504, 'Search timed out. Narrow your search and try again.'],
          SEARCH_INCOMPLETE: [422, 'The search scope is too large. Select fewer areas or one locale.'],
          SEARCH_INDEX_INCOMPLETE: [503, 'Content search is being prepared. Try again after indexing is complete.'],
          SEARCH_UNAVAILABLE: [503, 'Content search is unavailable. Check search setup with your administrator.'],
        } as const
        const [status, message] = feedback[error.code]
        return errorResponse(context, status, error.code, message)
      }
      return handleError(context, error)
    }
  })

  app.get('/api/admin/search/references', async context => {
    context.header('Cache-Control', 'private, no-store')
    if (!canSearchDashboard()) return errorResponse(context, 403, 'SEARCH_DISABLED', 'Dashboard search is unavailable for this server.')
    try {
      const params = requireSearch(context.req.url, ['refs', 'locale', 'stage', 'workspace'])
      const requestedStage = params.get('stage')
      if (requestedStage !== 'draft' && requestedStage !== 'published') throw new OperationError('QUERY_VALIDATION_ERROR', 'stage must be draft or published.')
      const rawRefs = params.get('refs') ?? '[]'
      if (rawRefs.length > 8192) throw new OperationError('QUERY_VALIDATION_ERROR', 'Search references exceed the supported request size.')
      let decoded: unknown
      try { decoded = JSON.parse(rawRefs) } catch { throw new OperationError('QUERY_VALIDATION_ERROR', 'refs must be a JSON array.') }
      if (!Array.isArray(decoded) || decoded.length > SEARCH_REFERENCE_LIMIT || !decoded.every(item => isRecord(item) && typeof item.model === 'string' && item.model.length <= 160 && typeof item.id === 'string' && item.id.length <= 240 &&
        (item.locale === undefined || typeof item.locale === 'string' && item.locale.length <= 128))) {
        throw new OperationError('QUERY_VALIDATION_ERROR', `Resolve no more than ${SEARCH_REFERENCE_LIMIT} valid document references at a time.`)
      }
      const localeParam = params.get('locale') ?? undefined
      const allLocales = workspaceRequested(params.get('workspace') ?? undefined)
      const project = await runtime.project.get()
      if (localeParam && !project.locales.some(locale => locale.code === localeParam)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${localeParam}" is not registered.`)
      const refs = await Promise.all(decoded.map(async item => {
        const ref = item as { model: string; id: string; locale?: string }
        const model = models.get(ref.model)
        if (!model || model.upload || requestedStage === 'published' && !model.publishing) return unavailableSearchReference(ref.model, ref.id, requestedStage)
        try {
          const stage = requestedStage
          const effectiveLocales = model.localization === 'none' ? [] : effectiveModelLocales(model, project)
          const requestedForReference = allLocales
            ? ref.locale ?? (localeParam && effectiveLocales.includes(localeParam) ? localeParam :
              project.defaultLocale && effectiveLocales.includes(project.defaultLocale) ? project.defaultLocale : undefined)
            : localeParam
          if (allLocales && model.localization !== 'none' && requestedForReference === undefined) {
            return unavailableSearchReference(ref.model, ref.id, stage)
          }
          const locale = model.localization === 'none' ? undefined : await resolveLocale(model, requestedForReference, runtime)
          const document = allLocales && model.localization !== 'none'
            ? (await runtime.api.find({ model: model.id, ...(locale ? { locale } : {}), allLocales: true, stage, where: { id: { eq: ref.id } }, page: 1, limit: 1, context: dashboardContext })).docs[0] ?? null
            : model.singleton
              ? await runtime.api.get({ model: model.id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
              : await runtime.api.findById({ model: model.id, id: ref.id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
          if (!document || document.id !== ref.id) return unavailableSearchReference(ref.model, ref.id, stage, locale)
          const titleValue = model.titleField ? document[model.titleField] : undefined
          const reference: DashboardSearchReference = { model: model.id, id: document.id,
            title: typeof titleValue === 'string' && titleValue.trim() ? titleValue : document.id,
            collection: model.label, singleton: model.singleton, available: true, stage,
            ...(document.locale ? { locale: document.locale } : {}) }
          return reference
        } catch { return unavailableSearchReference(ref.model, ref.id, requestedStage) }
      }))
      return context.json({ references: refs })
    } catch (error) { return handleError(context, error) }
  })

  app.on(['GET', 'POST'], '/api/admin/models/:model/documents/:id/comments', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const stage = resolveStage(model, context.req.query('stage'))
      const principal = principals.getStore()
      const compiled = runtime.schema.models.find(candidate => candidate.id === model.id)
      const access = principal?.type === 'user' && compiled && canReadNotificationModel(principal, compiled, stage)
        ? await options.comments?.(context.req.raw, principal) : undefined
      if (!access || principal?.type !== 'user' || access.actor.id !== principal.id || !compiled) {
        return errorResponse(context, 403, 'FORBIDDEN', 'You do not have access to these comments.')
      }
      const body = context.req.method === 'POST' ? await readObjectBody(context.req.raw) : undefined
      const scoped: CommentAccess = { ...access, allows(subject, action, anchor) {
        if (!canReadCommentAnchor(principal, compiled, anchor)) return false
        if (action === 'write' && !authorizeHumanPermissions(principal, ['documents:write', `model.${permissionSegment(model.id)}:update`]).allowed) return false
        return access.allows(subject, action, anchor)
      } }
      return context.json(await discussion(runtime, scoped, { model: model.id, id: context.req.param('id'), stage },
        new URL(context.req.url).searchParams, dashboardContext, body))
    } catch (error) { return handleError(context, error) }
  })

  const notificationRecipient = () => {
    const principal = principals.getStore()
    return principal?.type === 'user' && /^user:[A-Za-z0-9_-]{1,128}$/.test(principal.id)
      ? principal.id.slice('user:'.length) : undefined
  }
  const withNotificationAccess = async <T>(request: Request, recipientId: string,
    selection: { ids?: readonly string[]; unread?: boolean },
    run: (store: NonNullable<import('@aonida/runtime/database').DatabaseTransaction['notifications']>, resources: readonly import('@aonida/runtime').NotificationResource[]) => Promise<T>) => {
    const principal = principals.getStore()
    if (principal?.type !== 'user') throw new OperationError('INVALID_OPERATION', 'Notifications require a signed-in user.')
    const commentAccess = await options.comments?.(request, principal)
    return runtime.api.transaction(async (api, database) => {
      const store = database.notifications
      if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Notifications are not supported by this database adapter.')
      const project = await database.localization?.read()
      const visible = await visibleNotificationResources({ ...selection, database, api, principal, recipientId, context: dashboardContext,
        models: new Map(runtime.schema.models.map(model => [model.id, model])), project, comments: commentAccess })
      return run(store, visible)
    })
  }
  app.get('/api/admin/notifications/types', context => {
    context.header('Cache-Control', 'private, no-store')
    if (!notificationRecipient()) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
    return context.json({ types: runtime.notifications.types, categories: runtime.notifications.categories })
  })
  app.get('/api/admin/notifications', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const recipientId = notificationRecipient()
      if (!recipientId) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      const query = new URL(context.req.url).searchParams
      const allowed = new Set(['category', 'type', 'unread', 'cursor', 'limit'])
      if ([...query.keys()].some(key => !allowed.has(key))) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown notification query parameter.')
      const category = query.get('category') ?? undefined
      if (category && !runtime.notifications.categories.includes(category)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown notification category.')
      const type = query.get('type') ?? undefined
      if (type && !runtime.notifications.types.some(item => item.name === type)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown notification type.')
      const unreadValue = query.get('unread')
      if (unreadValue !== null && unreadValue !== 'true' && unreadValue !== 'false') throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid unread filter.')
      const rawLimit = query.get('limit')
      const limit = rawLimit === null ? 20 : parseInteger(rawLimit, 50, 'limit')
      if (limit < 1) throw new OperationError('QUERY_VALIDATION_ERROR', 'Page size must be between 1 and 50.')
      const page = await withNotificationAccess(context.req.raw, recipientId, unreadValue === 'true' ? { unread: true } : {},
        (store, visibleResources) => store.list({ recipientId, visibleResources, ...(category ? { category } : {}), ...(type ? { type } : {}), ...(unreadValue === 'true' ? { unread: true } : {}), ...(query.get('cursor') ? { cursor: query.get('cursor')! } : {}), limit }))
      return context.json(page)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/notifications/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const recipientId = notificationRecipient()
      if (!recipientId) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
      const id = context.req.param('id')
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return errorResponse(context, 404, 'NOT_FOUND', 'Notification unavailable.')
      const { items: [item] } = await withNotificationAccess(context.req.raw, recipientId, { ids: [id] },
        (store, visibleResources) => store.list({ recipientId, id, visibleResources, limit: 1 }))
      return item ? context.json({ item }) : errorResponse(context, 404, 'NOT_FOUND', 'Notification unavailable.')
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/notifications/read-state', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const recipientId = notificationRecipient()
      if (!recipientId) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      const body = await readObjectBody(context.req.raw)
      if (body.action === 'allRead' && Object.keys(body).length === 1) {
        const changed = await withNotificationAccess(context.req.raw, recipientId, { unread: true },
          (store, visibleResources) => store.markAllRead(recipientId, visibleResources))
        return context.json({ changed })
      }
      if ((body.action !== 'read' && body.action !== 'unread') || !Array.isArray(body.ids) || body.ids.length > 100 ||
          !body.ids.every(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) || Object.keys(body).some(key => !['action', 'ids'].includes(key))) {
        throw new OperationError('INVALID_OPERATION', 'Invalid notification read-state update.')
      }
      const ids = [...new Set(body.ids as string[])]
      const changed = await withNotificationAccess(context.req.raw, recipientId, { ids },
        (store, visibleResources) => store.setRead({ recipientId, visibleResources, ids, read: body.action === 'read' }))
      return context.json({ changed })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/notification-preferences', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const recipientId = notificationRecipient()
      if (!recipientId) return errorResponse(context, 403, 'FORBIDDEN', 'Notification preferences are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      const saved = new Map((await store.preferences(recipientId)).map(item => [`${item.category}:${item.channel}`, item.enabled]))
      const preferences = runtime.notifications.categories.flatMap(category => {
        const types = runtime.notifications.types.filter(item => item.category === category)
        const channels = [...new Set(types.flatMap(item => item.channels))]
        return channels.map(channel => ({ category, channel, enabled: saved.get(`${category}:${channel}`) ?? channel === 'inApp' }))
      })
      return context.json({ preferences })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/notification-preferences', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const recipientId = notificationRecipient()
      if (!recipientId) return errorResponse(context, 403, 'FORBIDDEN', 'Notification preferences are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      const body = await readObjectBody(context.req.raw)
      if (!Array.isArray(body.preferences) || body.preferences.length > 100 || Object.keys(body).some(key => key !== 'preferences')) throw new OperationError('INVALID_OPERATION', 'Invalid notification preferences.')
      const preferences = body.preferences.map(value => {
        if (!isRecord(value) || typeof value.category !== 'string' || (value.channel !== 'inApp' && value.channel !== 'email') || typeof value.enabled !== 'boolean') throw new OperationError('INVALID_OPERATION', 'Invalid notification preference.')
        const definitions = runtime.notifications.types.filter(item => item.category === value.category)
        if (!definitions.length || !definitions.some(item => item.channels.includes(value.channel as 'inApp' | 'email')) ||
            definitions.some(item => item.optional === false && item.channels.includes(value.channel as 'inApp' | 'email')) && !value.enabled) {
          throw new OperationError('INVALID_OPERATION', 'This notification preference is not available.')
        }
        return { category: value.category, channel: value.channel as 'inApp' | 'email', enabled: value.enabled }
      })
      if (new Set(preferences.map(item => `${item.category}:${item.channel}`)).size !== preferences.length) throw new OperationError('INVALID_OPERATION', 'Notification preferences contain duplicates.')
      await runtime.database!.transaction(async tx => { await tx.notifications!.savePreferences(recipientId, preferences) })
      return context.json({ ok: true })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents/:id/integrity', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const params = requireSearch(context.req.url, ['view', 'stage', 'locale', 'workspace', 'direction', 'operation', 'shared', 'page'])
      const view = params.get('view')
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = params.has('locale') ? await resolveLocale(model, params.get('locale')!, runtime) : undefined
      const target = { model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}) }
      const allLocales = workspaceRequested(params.get('workspace') ?? undefined)
      if (view === 'quality') return context.json({ issues: await runtime.api.inspectQuality({ ...target, stage, allLocales, context: dashboardContext }) })
      if (view === 'dependencies') {
        const direction = params.get('direction')
        if (direction !== 'incoming' && direction !== 'outgoing') throw new OperationError('QUERY_VALIDATION_ERROR', 'Select a dependency direction.')
        return context.json(await runtime.api.inspectDependencies({ ...target, stage, direction, page: parseInteger(params.get('page'), 1, 'page'), context: dashboardContext }))
      }
      if (view !== 'impact') throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown integrity view.')
      if (stage === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Operation impact requires the working perspective.')
      const operation = impactOperation(params.get('operation'))
      if (operation === 'purge' && !canPurgeTrash()) return errorResponse(context, 403, 'PERMANENT_DELETION_DISABLED', 'Permanent deletion is unavailable for this editor or database.')
      const shared = params.get('shared')
      if (shared !== null && shared !== 'true' && shared !== 'false') throw new OperationError('QUERY_VALIDATION_ERROR', 'shared must be true or false.')
      return context.json(await runtime.api.previewImpact({ ...target, operation, ...(shared !== null ? { includeShared: shared === 'true' } : {}), context: dashboardContext }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/content-health', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const params = requireSearch(context.req.url, ['model', 'locale', 'workspace', 'stage', 'page', 'q', 'severity'])
      const model = requireModel(models, params.get('model') ?? '')
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const allLocales = workspaceRequested(params.get('workspace') ?? undefined)
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, params.get('locale') ?? undefined, runtime)
      const page = parseInteger(params.get('page'), 1, 'page')
      if (page > 1000) throw new OperationError('QUERY_VALIDATION_ERROR', 'Health page must be at most 1000.')
      const search = params.get('q')?.trim() ?? ''
      if (search.length > 200 || search && !model.titleField) throw new OperationError('QUERY_VALIDATION_ERROR', 'Search requires a configured title field and at most 200 characters.')
      const severity = params.get('severity')
      if (severity !== null && severity !== 'blocking' && severity !== 'warning') throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown issue severity.')
      const result = await runtime.api.find({ model: model.id, stage, page, limit: 10, ...(locale ? { locale } : {}), ...(allLocales ? { allLocales } : {}),
        ...(search && model.titleField ? { where: { [model.titleField]: { contains: search } } } : {}), context: dashboardContext })
      const rows: { id: string; title: string; issues: readonly IntegrityIssue[]; unavailable?: true }[] = []
      for (const document of result.docs) {
        const title = model.titleField && typeof document[model.titleField] === 'string' ? String(document[model.titleField]) : document.id
        const base = { id: document.id, title }
        try {
          const issues = await runtime.api.inspectQuality({ model: model.id, id: document.id, stage, allLocales, ...(locale ? { locale } : {}), context: dashboardContext })
          const matching = severity ? issues.filter(issue => issue.severity === severity) : issues
          if (matching.length) rows.push({ ...base, issues: matching })
        } catch {
          rows.push({ ...base, issues: [], unavailable: true })
        }
      }
      return context.json({ rows, evaluated: result.docs.length, totalDocs: result.totalDocs, totalPages: result.totalPages })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/trash', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const params = requireSearch(context.req.url, ['model', 'page', 'q', 'stage'])
      if (params.get('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Trash requires the working perspective.')
      const model = params.get('model')
      if (model) requireModel(models, model)
      const query = params.get('q')
      if (query && query.length > 120) throw new OperationError('QUERY_VALIDATION_ERROR', 'Search must be at most 120 characters.')
      const result = await runtime.api.listTrash({ ...(model ? { model } : {}), ...(query ? { query } : {}), page: parseInteger(params.get('page'), 1, 'page'), context: dashboardContext })
      const entries = await Promise.all(result.entries.map(async entry => ({ ...entry,
        recordCapabilities: await recordCapabilities(entry.model, entry.id, undefined, 'draft', true),
      })))
      return context.json({ ...result, entries })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/documents/:id/restore-trash', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['trashedAt', 'expectedVersion', 'impactToken'])
      const trashedAt = requiredString(body.trashedAt, 'trashedAt')
      if (!Number.isFinite(Date.parse(trashedAt))) throw new OperationError('INVALID_OPERATION', 'Invalid Trash timestamp.')
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const impactToken = readImpactToken(body.impactToken)
      const restored = await runtime.api.restoreTrash({ model: model.id, id: context.req.param('id'), trashedAt, context: dashboardContext,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}), ...(impactToken ? { impactToken } : {}) })
      return context.json({ restored })
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/models/:model/documents/:id/trash', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (!canPurgeTrash() || context.req.query('stage') === 'published') {
        return errorResponse(context, 403, 'PERMANENT_DELETION_DISABLED', 'Permanent deletion requires a trusted local editor in the working perspective.')
      }
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['trashedAt', 'expectedVersion', 'impactToken'])
      const trashedAt = requiredString(body.trashedAt, 'trashedAt')
      if (!Number.isFinite(Date.parse(trashedAt))) throw new OperationError('INVALID_OPERATION', 'Invalid Trash timestamp.')
      const impactToken = readImpactToken(body.impactToken)
      if (!impactToken) throw new OperationError('INVALID_OPERATION', 'Review the permanent deletion impact before confirming.', { errorReason: 'permanentDeletionReviewRequired' })
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      return context.json(await runtime.api.purgeTrash({ model: model.id, id: context.req.param('id'), trashedAt, impactToken,
        context: dashboardContext, ...(expectedVersion !== undefined ? { expectedVersion } : {}) }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/media', async context => {
    try {
      return context.json(await runtime.media.list({ ...mediaCatalogQuery(context.req.url), context: dashboardContext }))
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/media/upload-intents', async context => {
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['model', 'filename', 'contentType', 'size'])
      if (typeof body.size !== 'number' || !Number.isSafeInteger(body.size)) throw new OperationError('INVALID_OPERATION', 'The upload size is invalid.', { errorReason: 'uploadTooLarge' })
      const principal = principals.getStore()
      if (!principal) throw new OperationError('INVALID_OPERATION', 'An authenticated principal is required.')
      context.header('Cache-Control', 'private, no-store')
      return context.json(await runtime.media.createUploadTransfer({ model: requiredString(body.model, 'model'), filename: requiredString(body.filename, 'filename'),
        contentType: requiredString(body.contentType, 'contentType'), size: body.size, subject: principal.id, origin: options.origin ?? context.req.header('origin') ?? '' }), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/media/upload-intents/:model/:id/cancel', async context => {
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['ticket'])
      const ticket = requiredString(body.ticket, 'ticket')
      const cancelled = await runtime.media.cancelUploadTransfer({ model: context.req.param('model'), id: context.req.param('id'), ticket })
      context.header('Cache-Control', 'private, no-store')
      return context.json({ ok: true, cancelled })
    } catch (error) { return handleError(context, error) }
  })

  // The Worker can claim one signed intent once; it never completes or registers assets.
  app.post('/api/media/upload-intents/:model/:id/claim', async context => {
    try {
      const ticket = uploadTicket(context.req.header('authorization'))
      context.header('Cache-Control', 'no-store')
      await runtime.media.claimUploadTransfer({ model: context.req.param('model'), id: context.req.param('id'), ticket })
      return context.json({ status: 'claimed', protocolVersion: 1 }, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/media/upload-intents/:model/:id/finalize', async context => {
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['ticket', 'receipt'])
      const ticket = requiredString(body.ticket, 'ticket')
      const receipt = requiredString(body.receipt, 'receipt')
      const modelId = context.req.param('model'), id = context.req.param('id')
      const principal = principals.getStore()
      if (!principal) throw new OperationError('INVALID_OPERATION', 'An authenticated principal is required.')
      await runtime.media.completeUploadTransfer({ model: modelId, id, ticket, receipt, subject: principal.id })
      const model = models.get(modelId)
      if (!model) return errorResponse(context, 404, 'MODEL_NOT_FOUND', 'Upload collection does not exist.')
      context.header('Cache-Control', 'no-store')
      return context.json(await readDocumentResult(runtime, model, id, undefined, 'draft'))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/media/:model/:id/usage', async context => {
    try {
      const query = requireSearch(context.req.url, ['page', 'limit'])
      const page = optionalQueryInt(query, 'page')
      const limit = optionalQueryInt(query, 'limit')
      return context.json(await runtime.media.usage({ model: context.req.param('model'), id: context.req.param('id'),
        ...(page !== undefined ? { page } : {}), ...(limit !== undefined ? { limit } : {}), context: dashboardContext }))
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/media/delete', async context => {
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['assets'])
      if (!Array.isArray(body.assets) || body.assets.length < 1 || body.assets.length > 100) {
        throw new OperationError('INVALID_OPERATION', 'Select between 1 and 100 assets.', { errorReason: 'mediaSelectionCountInvalid' })
      }
      const assets = body.assets.map(asset => {
        if (!isRecord(asset)) throw new OperationError('INVALID_OPERATION', 'Invalid asset identity.', { errorReason: 'mediaAssetUnavailable' })
        assertKeys(asset, ['model', 'id'])
        return { model: requiredString(asset.model, 'model'), id: requiredString(asset.id, 'id') }
      })
      return context.json({ results: await runtime.media.deleteMany(assets, dashboardContext) })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/assets', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) return errorResponse(context, 400, 'UPLOAD_DISABLED', 'This model does not accept uploads.')
      const query = new URL(context.req.url).searchParams
      const page = Number(query.get('page') ?? '1')
      const q = (query.get('q') ?? '').trim()
      const kind = query.get('kind')
      if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || q.length > 200 ||
        (kind !== null && kind !== 'image' && kind !== 'video')) {
        return errorResponse(context, 400, 'INVALID_QUERY', 'Invalid asset search.')
      }
      const result = await runtime.media.listVisual({ model: model.id, page, search: q, ...(kind ? { kind } : {}), context: dashboardContext })
      return context.json({ ...result, docs: result.docs.map(item => ({ ...item, metadata: dashboardMediaMetadata(item.metadata) })) })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/assets', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) return errorResponse(context, 400, 'UPLOAD_DISABLED', `Model "${model.id}" is not an upload collection.`)
      const params = requireSearch(context.req.url, ['filename', 'kind', 'kinds'])
      const filename = params.get('filename')
      const kind = params.get('kind') as MediaKind | null
      const kinds = mediaKindList(params.get('kinds'))
      if (kind !== null && !mediaKinds.includes(kind)) return errorResponse(context, 400, 'INVALID_KIND', 'Invalid upload kind.')
      if (!filename) return errorResponse(context, 400, 'INVALID_FILENAME', 'A filename query parameter is required.')
      const body = context.req.raw.body
      if (!body) return errorResponse(context, 400, 'BODY_REQUIRED', 'Upload body is required.')
      const uploaded = await runtime.media.upload({ model: model.id, filename, contentType: context.req.header('content-type') ?? 'application/octet-stream', body, data: {}, ...(kind ? { kind } : {}), ...(kinds ? { kinds } : {}), context: dashboardContext })
      return context.json(await readDocumentResult(runtime, model, uploaded.document.id, undefined, 'draft'), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/assets/:id/metadata', async context => {
    try {
      const metadata = await runtime.media.stat({ model: context.req.param('model'), id: context.req.param('id'), context: dashboardContext })
      return metadata ? context.json(dashboardMediaMetadata(metadata)) : errorResponse(context, 404, 'ASSET_NOT_FOUND', 'Asset does not exist or its file is unavailable.')
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/assets/:id/thumbnail', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) return errorResponse(context, 404, 'ASSET_NOT_FOUND', 'Asset does not exist.')
      const id = context.req.param('id')
      const metadata = await runtime.media.stat({ model: model.id, id, context: dashboardContext })
      if (!metadata || metadata.kind !== 'image' || !metadata.width || !metadata.height) {
        return errorResponse(context, 404, 'ASSET_THUMBNAIL_UNAVAILABLE', 'An image thumbnail is unavailable for this asset.')
      }
      if (metadata.size > 25 * 1024 * 1024 || metadata.width * metadata.height > 20_000_000) {
        return errorResponse(context, 413, 'ASSET_THUMBNAIL_LIMIT', 'This image exceeds the thumbnail processing limits.')
      }
      const key = JSON.stringify([model.id, id, metadata.createdAt, metadata.size, metadata.contentType, metadata.width, metadata.height])
      const thumbnail = await getCachedThumbnail(key, () => withThumbnailProcessingSlot(async () => {
        const file = await runtime.media.get({ model: model.id, id, context: dashboardContext })
        if (!file) throw new OperationError('OPERATION_NOT_FOUND', 'Asset file is unavailable.')
        const source = await readBlobWithinLimit(file.body, 25 * 1024 * 1024)
        return createImageThumbnail(source)
      }))
      return new Response(thumbnail, { headers: {
        'content-type': thumbnail.type,
        'content-length': String(thumbnail.size),
        'content-disposition': 'inline; filename="thumbnail"',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      } })
    } catch (error) {
      return handleError(context, error)
    }
  })

  app.on(['GET', 'HEAD'], '/api/admin/models/:model/assets/:id', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const id = context.req.param('id')
      const renditionId = context.req.query('rendition')
      const metadata = await runtime.media.stat({ model: model.id, id, ...(renditionId ? { renditionId } : {}), context: dashboardContext })
      if (!metadata) return errorResponse(context, 404, 'ASSET_NOT_FOUND', 'Asset does not exist or its file is unavailable.')
      const range = parseByteRange(context.req.header('range'), metadata.size)
      if (range === false) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${metadata.size}`, 'accept-ranges': 'bytes' } })
      if (context.req.method === 'HEAD') {
        return new Response(null, { status: range ? 206 : 200, headers: mediaHeaders(metadata, range, context.req.query('download') === '1') })
      }
      const file = await runtime.media.get({ model: model.id, id, ...(renditionId ? { renditionId } : {}), ...(range ? { start: range.start, end: range.end } : {}), context: dashboardContext })
      if (!file) return errorResponse(context, 404, 'ASSET_NOT_FOUND', 'Asset file is unavailable.')
      return new Response(file.body, { status: range ? 206 : 200, headers: mediaHeaders(file, range, context.req.query('download') === '1') })
    } catch (error) { return handleError(context, error) }
  })

  const changeCollection = collectionChanges(runtime, dashboardContext)
  app.post('/api/admin/models/:model/collection-changes/:step', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const step = context.req.param('step')
      if (step !== 'preview' && step !== 'execute') return errorResponse(context, 404, 'INVALID_OPERATION', 'Unknown collection operation.')
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['ids', 'change', 'token', 'confirmShared'])
      return context.json(await changeCollection(model, body, step === 'execute'))
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/order', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const field = model.manualOrderField
      if (!field || model.singleton || !model.publishing || model.orderable) throw new OperationError('INVALID_OPERATION', 'Manual ordering is disabled for this collection.', { errorReason: 'manualOrderingUnavailable' })
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['first', 'second', 'firstVersion', 'secondVersion', 'locale'])
      if (typeof body.first !== 'string' || typeof body.second !== 'string' || body.first === body.second
          || !/^doc_[0-9a-hjkmnp-tv-z]{26}$/.test(body.first) || !/^doc_[0-9a-hjkmnp-tv-z]{26}$/.test(body.second)) throw new OperationError('INVALID_OPERATION', 'Choose two different adjacent records.', { errorReason: 'manualOrderingAdjacent' })
      const first = body.first, second = body.second
      const firstVersion = requiredVersion(body.firstVersion, true)!
      const secondVersion = requiredVersion(body.secondVersion, true)!
      const requestedLocale = body.locale === undefined ? undefined : requiredString(body.locale, 'locale')
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      await runtime.api.transaction(async tx => {
        const { docs, totalDocs } = await tx.find({ model: model.id, stage: 'draft', sort: [field], limit: 20,
          ...(locale ? { locale, allLocales: true } : {}) })
        const a = docs.findIndex(doc => doc.id === first), b = docs.findIndex(doc => doc.id === second)
        if (totalDocs > docs.length || a < 0 || b < 0 || Math.abs(a - b) !== 1) throw new OperationError('CONCURRENCY_CONFLICT', 'The complete order changed or the records are no longer adjacent.')
        const ranks = docs.map(doc => doc[field])
        if (ranks.some(rank => typeof rank !== 'number' || !Number.isFinite(rank)) || new Set(ranks).size !== ranks.length) {
          throw new OperationError('INVALID_OPERATION', 'Assign distinct numeric ranks before reordering.', { errorReason: 'manualOrderingRanks' })
        }
        const changes = [{ id: first, version: firstVersion, value: ranks[b]! }, { id: second, version: secondVersion, value: ranks[a]! }]
        changes.sort((one, two) => one.id.localeCompare(two.id))
        for (const change of changes) await tx.update({
          model: model.id, id: change.id, expectedVersion: change.version, context: dashboardContext,
          ...(locale ? { scope: 'shared' as const } : {}), data: { [field]: change.value },
        })
      })
      return context.json({ ok: true })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/ordering', async context => {
    try {
      const model = requireOrderableModel(models, context.req.param('model'))
      const source = context.req.query('source') ?? 'global'
      const contextId = context.req.query('contextId') ?? ''
      const search = context.req.query('search')?.slice(0, 120)
      const requestedLocale = context.req.query('locale')
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      const offset = parseOrderingQueryInt(context.req.query('offset'), 0, Number.MAX_SAFE_INTEGER)
      const limit = parseOrderingQueryInt(context.req.query('limit'), 50, 100)
      return context.json(await runtime.ordering.snapshot({ model: model.id, source, contextId, ...(locale ? { locale } : {}), ...(search ? { search } : {}), stage: 'draft', offset, limit }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/ordering/sources', async context => {
    try {
      const model = requireOrderableModel(models, context.req.param('model'))
      return context.json(await runtime.ordering.sources({ model: model.id }))
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/models/:model/ordering/sources', async context => {
    try {
      const model = requireOrderableModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['enabled', 'globalEnabled', 'expectedVersion'])
      if (!Array.isArray(body.enabled) || body.enabled.length > 100 || !body.enabled.every(item => typeof item === 'string') || typeof body.globalEnabled !== 'boolean') {
        throw new OperationError('INVALID_OPERATION', 'Choose valid relationship ordering sources.')
      }
      return context.json(await runtime.ordering.configureSources({ model: model.id, enabled: body.enabled as string[], globalEnabled: body.globalEnabled,
        expectedVersion: requiredOrderingVersion(body.expectedVersion) }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/ordering/contexts', async context => {
    try {
      const model = requireOrderableModel(models, context.req.param('model'))
      const source = requiredString(context.req.query('source'), 'source')
      const search = context.req.query('search')
      return context.json(await runtime.ordering.contexts({ model: model.id, source, contextId: '', ...(search ? { search: search.slice(0, 120) } : {}),
        offset: parseOrderingQueryInt(context.req.query('offset'), 0, Number.MAX_SAFE_INTEGER),
        limit: parseOrderingQueryInt(context.req.query('limit'), 50, 100) }))
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/models/:model/ordering', async context => {
    try {
      const model = requireOrderableModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['expectedVersion', 'locale', 'placements', 'source', 'contextId'])
      if (!Array.isArray(body.placements) || body.placements.length > 100) throw new OperationError('INVALID_OPERATION', 'Submit at most 100 ordering moves at a time.')
      const placements = body.placements.map(value => {
        if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', 'An ordering move is invalid.')
        assertKeys(value, ['id', 'beforeId', 'afterId'])
        if (typeof value.id !== 'string' || (value.beforeId !== undefined && typeof value.beforeId !== 'string') || (value.afterId !== undefined && typeof value.afterId !== 'string')) {
          throw new OperationError('INVALID_OPERATION', 'An ordering move is invalid.')
        }
        return { id: value.id, ...(typeof value.beforeId === 'string' ? { beforeId: value.beforeId } : {}), ...(typeof value.afterId === 'string' ? { afterId: value.afterId } : {}) }
      })
      const requestedLocale = body.locale === undefined ? undefined : requiredString(body.locale, 'locale')
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      const source = body.source === undefined ? 'global' : requiredString(body.source, 'source')
      const contextId = body.contextId === undefined ? '' : typeof body.contextId === 'string' && (body.contextId.length > 0 || source === 'global') ? body.contextId : requiredString(body.contextId, 'contextId')
      const result = await runtime.ordering.save({ model: model.id, source, contextId, ...(locale ? { locale } : {}),
        expectedVersion: requiredOrderingVersion(body.expectedVersion), placements })
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/models/:model/ordering/mode', async context => {
    try {
      const model = requireOrderableModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['mode', 'expectedVersion', 'locale', 'referenceLocale', 'source', 'contextId'])
      if (body.mode !== 'global' && body.mode !== 'per-locale') throw new OperationError('INVALID_OPERATION', 'Choose shared or per-locale ordering.')
      const requestedLocale = body.locale === undefined ? undefined : requiredString(body.locale, 'locale')
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      const source = body.source === undefined ? 'global' : requiredString(body.source, 'source')
      const contextId = body.contextId === undefined ? '' : typeof body.contextId === 'string' && (body.contextId.length > 0 || source === 'global') ? body.contextId : requiredString(body.contextId, 'contextId')
      return context.json(await runtime.ordering.setMode({ model: model.id, source, contextId, ...(locale ? { locale } : {}),
        mode: body.mode, expectedVersion: requiredOrderingVersion(body.expectedVersion),
        ...(typeof body.referenceLocale === 'string' ? { referenceLocale: body.referenceLocale } : {}) }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/hierarchy', async context => {
    try {
      const model = requireHierarchyModel(models, context.req.param('model'))
      const locale = await hierarchyLocale(runtime, model, context.req.query('locale'))
      const stage = resolveStage(model, context.req.query('stage'))
      const snapshot = await runtime.hierarchy.snapshot({ model: model.id, ...(locale ? { locale } : {}), stage })
      return context.json(projectHierarchySnapshot(snapshot))
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/models/:model/hierarchy', async context => {
    try {
      const model = requireHierarchyModel(models, context.req.param('model'))
      if (resolveStage(model, context.req.query('stage')) === 'published') throw new OperationError('INVALID_OPERATION', 'The published hierarchy is read-only.')
      const body = await readObjectBody(context.req.raw)
      const requested = optionalString(body.locale, 'locale') ?? context.req.query('locale')
      const locale = await hierarchyLocale(runtime, model, requested)
      const input = readHierarchySave(body)
      if (requested === 'all' && input.placements && (await runtime.hierarchy.snapshot({ model: model.id, ...(locale ? { locale } : {}) })).mode === 'per-locale') {
        throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to organize this hierarchy.', { errorReason: 'localeRequired' })
      }
      const snapshot = await runtime.hierarchy.save({
        ...input, model: model.id, ...(locale ? { locale } : {}), context: dashboardContext,
      })
      return context.json(projectHierarchySnapshot(snapshot))
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/models/:model/hierarchy/mode', async context => {
    try {
      const model = requireHierarchyModel(models, context.req.param('model'))
      if (resolveStage(model, context.req.query('stage')) === 'published') throw new OperationError('INVALID_OPERATION', 'The published hierarchy is read-only.')
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['expectedVersion', 'mode', 'referenceLocale', 'locale'])
      if (body.mode !== 'global' && body.mode !== 'per-locale') throw new OperationError('INVALID_OPERATION', 'Choose a hierarchy mode.')
      const referenceLocale = body.referenceLocale === undefined ? undefined : canonicalLocaleCode(body.referenceLocale)
      const locale = await hierarchyLocale(runtime, model, optionalString(body.locale, 'locale') ?? context.req.query('locale'))
      const snapshot = await runtime.hierarchy.setMode({
        model: model.id, mode: body.mode, expectedVersion: hierarchyVersion(body.expectedVersion),
        ...(locale ? { locale } : {}), ...(referenceLocale ? { referenceLocale } : {}), context: dashboardContext,
      })
      return context.json(projectHierarchySnapshot(snapshot))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/hierarchy/:id/related', async context => {
    try {
      const model = requireHierarchyModel(models, context.req.param('model'))
      const id = readHierarchyId(context.req.param('id'), 'id')
      const relation = model.inverseRelations?.find(item => item.name === context.req.query('relation'))
      if (!relation) throw new OperationError('OPERATION_NOT_FOUND', 'The inverse relation does not exist.')
      const source = requireModel(models, relation.model)
      const scope = context.req.query('scope') ?? 'direct'
      if (scope !== 'direct' && scope !== 'subtree') throw new OperationError('QUERY_VALIDATION_ERROR', 'scope must be direct or subtree.')
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      if (limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'limit must be no greater than 100.')
      const requested = context.req.query('locale')
      const locale = await hierarchyLocale(runtime, model, requested)
      const sourceLocale = source.localization === 'none' ? undefined : await resolveLocale(source, requested === 'all' ? undefined : requested, runtime)
      const stage = resolveStage(model, context.req.query('stage'))
      const ids = await runtime.hierarchy.relatedIds({
        model: model.id, id, ...(locale ? { locale } : {}), stage, scope, sourceModel: source.id, field: relation.field,
        ...(sourceLocale ? { sourceLocale } : {}),
      })
      if (ids.length === 0) return context.json({ docs: [], totalDocs: 0, page, limit, totalPages: 0, translations: {} })
      const result = await runtime.api.find({
        model: source.id, ...(sourceLocale ? { locale: sourceLocale } : {}), stage: source.publishing ? stage : 'draft',
        where: { id: { in: ids } }, sort: ['-updatedAt'], page, limit, context: dashboardContext,
      })
      return context.json({ ...result, translations: {} })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.singleton) return errorResponse(context, 400, 'COLLECTION_REQUIRED', `Model "${model.id}" is a singleton.`)
      const query = getStrictQuery(context.req.url, model)
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, query.locale, runtime)
      const stage = resolveStage(model, query.stage)
      const whereParts: Where[] = []
      const searchTerm = query.q.trim()
      if (searchTerm) {
        if (!model.titleField) return errorResponse(context, 400, 'SEARCH_UNSUPPORTED', `Model "${model.id}" has no scalar text field for search.`)
        whereParts.push({ [model.titleField]: { containsInsensitive: searchTerm } })
      }
      for (const [fieldId, rawValue] of Object.entries(query.filters)) {
        const field = model.fields.find(candidate => candidate.name === fieldId)
        if (!field) return errorResponse(context, 400, 'INVALID_FILTER', `Unknown filter field "${fieldId}".`)
        if (!isFilterable(field)) return errorResponse(context, 400, 'INVALID_FILTER', `Field "${fieldId}" cannot be filtered in Dashboard.`)
        if (field.type === 'number') {
          const filter = readNumericCollectionFilter(rawValue, field)
          if (!filter) return errorResponse(context, 400, 'INVALID_FILTER', `Invalid numeric filter for "${fieldId}".`)
          whereParts.push({ [fieldId]: { [filter.operator]: filter.value } })
        } else {
          const filter = parseFilterValue(field, rawValue)
          whereParts.push({ [fieldId]: field.type === 'text' || field.type === 'textarea' || field.type === 'identifier' ? { contains: String(filter) } : { eq: filter } })
        }
      }
      if (query.filterExpression?.length) {
        const groups = filterGroups(query.filterExpression).map(group => group.map(condition => {
          const field = model.fields.find(item => item.name === condition.field)
          const where = field ? collectionFilterWhere(field, condition) : statusFilterWhere(condition)
          if (!where) throw new OperationError('QUERY_VALIDATION_ERROR', `Invalid filter condition for "${condition.field}".`)
          return where
        }))
        whereParts.push({ or: groups.map(group => ({ and: group })) })
      }
      const result = await runtime.api.find({
        model: model.id,
        ...(locale ? { locale } : {}),
        stage,
        ...(query.allLocales ? { allLocales: true } : {}),
        ...(query.translation ? { translation: query.translation } : {}),
        ...(query.publication ? { publication: query.publication } : {}),
        ...(whereParts.length === 1 ? { where: whereParts[0] } : whereParts.length > 1 ? { where: { and: whereParts } } : {}),
        sort: [query.sort ?? '-updatedAt'],
        page: query.page,
        limit: query.limit,
        context: dashboardContext,
      })
      if (query.selection) {
        const docs = result.docs.map(({ id, createdAt, updatedAt }) => ({ id, createdAt, updatedAt }))
        return context.json({ ...result, docs, translations: {} })
      }
      if (query.relationship) {
        const docs = result.docs.map(({ id, createdAt, updatedAt, title, name, label }) => ({ id, createdAt, updatedAt, title, name, label }))
        return context.json({ ...result, docs, translations: {} })
      }
      const ids = result.docs.map(document => document.id)
      const [counts, lifecycle] = await Promise.all([
        model.localization === 'none' ? [] : runtime.api.getTranslationCounts({ model: model.id, ids, stage, context: dashboardContext }),
        stage === 'draft' && model.publishing ? runtime.api.getLifecycleMetadata({ model: model.id, ids, ...(locale ? { locale } : {}), context: dashboardContext }) : [],
      ])
      return context.json({
        ...result,
        translations: Object.fromEntries(counts.map(summary => [summary.id, summary.available])),
        ...(lifecycle.length ? { lifecycle: Object.fromEntries(lifecycle.map(item => [item.id, item])) } : {}),
      })
    } catch (error) {
      return handleError(context, error)
    }
  })

  app.get('/api/admin/models/:model/documents/:id/translations', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.localization === 'none') return errorResponse(context, 400, 'LOCALIZATION_DISABLED', `Model "${model.id}" is not localized.`)
      const stage = resolveStage(model, context.req.query('stage'))
      const result = await runtime.api.getTranslations({ model: model.id, id: context.req.param('id'), stage, context: dashboardContext })
      if (!result) return errorResponse(context, 404, 'DOCUMENT_NOT_FOUND', `Document does not exist in model "${model.id}".`)
      return context.json(result)
    } catch (error) {
      return handleError(context, error)
    }
  })

  app.get('/api/admin/models/:model/documents/:id/activity', async context => {
    try {
      if (context.req.query('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Revision tools require the working perspective.')
      const model = requireModel(models, context.req.param('model'))
      const params = new URL(context.req.url).searchParams
      for (const key of params.keys()) if (!['locale', 'shared', 'action', 'field', 'fieldIdentity', 'from', 'to', 'page', 'limit'].includes(key)) return errorResponse(context, 400, 'INVALID_QUERY', `Unknown activity query parameter "${key}".`)
      const requestedLocale = optionalString(params.get('locale') ?? undefined, 'locale')
      const sharedValue = params.get('shared')
      const locale = !requestedLocale && sharedValue === 'true' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      if (sharedValue !== null && sharedValue !== 'true' && sharedValue !== 'false') return errorResponse(context, 400, 'INVALID_QUERY', 'shared must be true or false.')
      const page = parseInteger(params.get('page'), 1, 'page')
      const limit = parseInteger(params.get('limit'), 20, 'limit')
      if (limit > 100) return errorResponse(context, 400, 'INVALID_QUERY', 'limit cannot exceed 100.')
      const rawIdentity = params.get('fieldIdentity')
      let fieldIdentity: string[] | undefined
      if (rawIdentity !== null) {
        try {
          const decoded: unknown = JSON.parse(rawIdentity)
          if (!Array.isArray(decoded) || !decoded.every(segment => typeof segment === 'string')) throw new Error('Invalid field identity')
          fieldIdentity = decoded
        } catch { return errorResponse(context, 400, 'INVALID_QUERY', 'fieldIdentity must be an array of stable path segments.') }
      }
      const result = await runtime.api.findActivity({ resourceType: 'document', resourceModel: model.id, resourceId: context.req.param('id'), ...(locale ? { locale } : {}), ...(sharedValue !== null ? { shared: sharedValue === 'true' } : {}), ...(params.has('action') ? { action: params.get('action')! } : {}), ...(fieldIdentity ? { fieldIdentity } : {}), ...(params.has('field') ? { changedField: params.get('field')! } : {}), ...(params.has('from') ? { from: params.get('from')! } : {}), ...(params.has('to') ? { to: params.get('to')! } : {}), page, limit, context: dashboardContext })
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents/:id', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.singleton) return errorResponse(context, 400, 'COLLECTION_REQUIRED', `Model "${model.id}" is a singleton.`)
      const allLocalesWorkspace = workspaceRequested(context.req.query('workspace'))
      const locale = model.localization === 'none' || allLocalesWorkspace && context.req.query('locale') === undefined
        ? undefined : await resolveLocale(model, context.req.query('locale'), runtime)
      const stage = resolveStage(model, context.req.query('stage'))
      if (allLocalesWorkspace) {
        return context.json(await readLocalization(runtime, model, context.req.param('id'), stage))
      }
      const translations = model.localization === 'none'
        ? []
        : (await runtime.api.getTranslations({ model: model.id, id: context.req.param('id'), stage, context: dashboardContext }))?.translations
      if (model.localization !== 'none' && translations === undefined) return errorResponse(context, 404, 'DOCUMENT_NOT_FOUND', `Document does not exist in model "${model.id}".`)
      const document = await runtime.api.findById({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), stage, context: dashboardContext })
      const lifecycle = stage === 'draft' && model.publishing ? (await runtime.api.getLifecycleMetadata({ model: model.id, ids: [context.req.param('id')], ...(locale ? { locale } : {}), context: dashboardContext }))[0] : undefined
      const workspace = model.localization !== 'none' ? await runtime.api.getLocalization({ model: model.id, id: context.req.param('id'), stage, context: dashboardContext }) : null
      return context.json({ document, translations: translations ?? [], ...(lifecycle ? { lifecycle } : {}), ...(workspace ? { workspace } : {}) })
    } catch (error) {
      return handleError(context, error)
    }
  })

  app.get('/api/admin/models/:model/singleton', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.singleton) return errorResponse(context, 400, 'SINGLETON_REQUIRED', `Model "${model.id}" is a collection.`)
      const allLocalesWorkspace = workspaceRequested(context.req.query('workspace'))
      const locale = model.localization === 'none' || allLocalesWorkspace && context.req.query('locale') === undefined
        ? undefined : await resolveLocale(model, context.req.query('locale'), runtime)
      const stage = resolveStage(model, context.req.query('stage'))
      if (allLocalesWorkspace) {
        const identity = await runtime.api.getSingletonIdentity({ model: model.id, stage, context: dashboardContext })
        return context.json(identity ? await readLocalization(runtime, model, identity.id, stage) : { document: null, translations: [] })
      }
      if (model.localization === 'none') {
        const document = await runtime.api.get({ model: model.id, stage, context: dashboardContext })
        const lifecycle = stage === 'draft' && model.publishing && document ? (await runtime.api.getLifecycleMetadata({ model: model.id, ids: [document.id], context: dashboardContext }))[0] : undefined
        return context.json({ document, translations: [], ...(lifecycle ? { lifecycle } : {}) })
      }
      const baseLocale = (await runtime.project.get()).defaultLocale
      if (!baseLocale) return errorResponse(context, 500, 'INVALID_SCHEMA', 'The localized Singleton has no registered default locale.')
      const identity = await runtime.api.getSingletonIdentity({ model: model.id, stage, context: dashboardContext })
      if (!identity) return context.json({ document: null, translations: [] })
      const summary = await runtime.api.getTranslations({ model: model.id, id: identity.id, stage })
      // Resolve identity independently so a singleton first created in a non-default
      // locale remains addressable, and always read content from the requested stage.
      const document = await runtime.api.get({ model: model.id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
      const lifecycle = stage === 'draft' && model.publishing ? (await runtime.api.getLifecycleMetadata({ model: model.id, ids: [identity.id], ...(locale ? { locale } : {}), context: dashboardContext }))[0] : undefined
      const workspace = await runtime.api.getLocalization({ model: model.id, id: identity.id, stage })
      return context.json({ document, translations: summary?.translations ?? [], ...(lifecycle ? { lifecycle } : {}), ...(workspace ? { workspace } : {}) })
    } catch (error) {
      return handleError(context, error)
    }
  })

  // Dashboard translation: a suggestion only. It persists nothing; the editor applies it to unsaved form state.
  app.post('/api/admin/models/:model/documents/:id/translate', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['mode', 'field', 'fields', 'sourceLocale', 'targetLocale', 'overwrite'])
      if (body.overwrite !== undefined && typeof body.overwrite !== 'boolean') throw new OperationError('INVALID_OPERATION', 'overwrite must be a boolean.')
      const target = { model: model.id, id: context.req.param('id'), sourceLocale: requiredString(body.sourceLocale, 'sourceLocale'), targetLocale: requiredString(body.targetLocale, 'targetLocale'), signal: context.req.raw.signal, context: dashboardContext }
      const overwrite = body.overwrite === true ? { overwrite: true } : {}
      if (body.mode === 'field') {
        if (body.fields !== undefined) throw new OperationError('INVALID_OPERATION', 'fields is only accepted for document or missing translation.')
        return context.json(await runtime.translation.translateField({ ...target, field: requiredString(body.field, 'field'), ...overwrite }))
      }
      if (body.field !== undefined) throw new OperationError('INVALID_OPERATION', 'field is only accepted for field translation.')
      if (body.fields !== undefined && (!Array.isArray(body.fields) || !body.fields.every(item => typeof item === 'string'))) throw new OperationError('INVALID_OPERATION', 'fields must be an array of field names.')
      const fields = body.fields === undefined ? {} : { fields: body.fields as string[] }
      if (body.mode === 'document') return context.json(await runtime.translation.translateDocument({ ...target, ...overwrite, ...fields }))
      if (body.mode === 'missing' && body.overwrite === undefined) return context.json(await runtime.translation.translateMissing({ ...target, ...fields }))
      throw new OperationError('INVALID_OPERATION', 'mode must be field, document or missing; missing does not accept overwrite.')
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/documents', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.singleton) return errorResponse(context, 400, 'COLLECTION_REQUIRED', `Model "${model.id}" is a singleton.`)
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['locale', 'data', 'parentId'])
      const data = requireData(body.data)
      if (body.parentId !== undefined && !model.hierarchy) {
        throw new OperationError('INVALID_OPERATION', 'Parent selection requires a hierarchical collection.')
      }
      const requested = optionalString(body.locale, 'locale')
      const locale = model.hierarchy ? await hierarchyLocale(runtime, model, requested) : await requestedLocale(model, requested, runtime)
      if (model.hierarchy && requested === 'all' && (await runtime.hierarchy.snapshot({ model: model.id, ...(locale ? { locale } : {}) })).mode === 'per-locale') {
        throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to create a node.', { errorReason: 'localeRequired' })
      }
      const input = { model: model.id, ...(locale ? model.localization === 'none' ? { hierarchyLocale: locale } : { locale } : {}), context: dashboardContext, data: data as Record<string, JsonValue> }
      const document = model.hierarchy
        ? await runtime.hierarchy.createChild({ ...input, parentId: body.parentId == null ? null : readHierarchyId(body.parentId, 'parentId') })
        : await runtime.api.create(input)
      return context.json(await readDocumentResult(runtime, model, document.id, document.locale ?? locale, 'draft'), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/singleton', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.singleton) return errorResponse(context, 400, 'SINGLETON_REQUIRED', `Model "${model.id}" is a collection.`)
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['locale', 'data'])
      const data = requireData(body.data)
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const document = await runtime.api.update({ model: model.id, ...(locale ? { locale } : {}), context: dashboardContext, data: data as Record<string, JsonValue> })
      return context.json(await readDocumentResult(runtime, model, document.id, document.locale ?? locale, 'draft'), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.patch('/api/admin/models/:model/documents/:id', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['locale', 'data', 'expectedVersion', 'expectedUpdatedAt', 'mode', 'scope'])
      const scope = body.scope
      if (scope !== undefined && scope !== 'shared' && scope !== 'localized') throw new OperationError('INVALID_OPERATION', 'Unknown edit scope.')
      if (scope === 'shared' && body.locale !== undefined) throw new OperationError('INVALID_OPERATION', 'Shared edits must omit locale.')
      const locale = scope === 'shared' ? undefined : await requestedLocale(model, scope === 'localized' ? requiredString(body.locale, 'locale') : optionalString(body.locale, 'locale'), runtime)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const expectedUpdatedAt = optionalString(body.expectedUpdatedAt, 'expectedUpdatedAt')
      const document = await runtime.api.update({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), ...(scope ? { scope } : {}), context: dashboardContext, data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion !== undefined ? { expectedVersion } : {}), ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}), ...(body.mode === 'autosave' ? { mode: 'autosave' as const } : {}) })
      return context.json(scope ? { document, translations: [] } : await readDocumentResult(runtime, model, document.id, document.locale ?? locale, 'draft'))
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/documents/:id/locales', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['locale', 'data', 'expectedVersion', 'explicitOnly'])
      if (body.explicitOnly !== undefined && typeof body.explicitOnly !== 'boolean') throw new OperationError('INVALID_OPERATION', 'explicitOnly must be a boolean.')
      const locale = await resolveLocale(model, requiredString(body.locale, 'locale'), runtime)
      if (!locale) throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" does not support locales.`)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const document = await runtime.api.createLocale({ model: model.id, id: context.req.param('id'), locale, ...(body.explicitOnly === true ? { explicitOnly: true } : {}), context: dashboardContext, data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion !== undefined ? { expectedVersion } : {}) })
      return context.json(body.explicitOnly === true ? { document, translations: [] } : await readDocumentResult(runtime, model, document.id, locale, 'draft'), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/documents/:id/translation-review', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['locale', 'field', 'baseline', 'expectedVersion'])
      await runtime.api.reviewTranslation({
        model: model.id, id: context.req.param('id'), locale: requiredString(body.locale, 'locale'),
        field: requiredString(body.field, 'field'), baseline: requiredString(body.baseline, 'baseline'),
        expectedVersion: requiredVersion(body.expectedVersion, true)!, context: dashboardContext,
      })
      return context.json({ reviewed: true })
    } catch (error) { return handleError(context, error) }
  })

  for (const action of ['publish', 'unpublish', 'discard'] as const) {
    app.post(`/api/admin/models/:model/documents/:id/${action}`, async context => {
      try {
        const model = requireModel(models, context.req.param('model'))
        const body = await readObjectBody(context.req.raw)
        assertKeys(body, action === 'publish' ? ['locale', 'expectedVersion', 'includeShared', 'scope', 'confirmShared', 'impactToken'] : ['locale', 'expectedVersion', 'includeShared', 'impactToken'])
        const impactToken = readImpactToken(body.impactToken)
        if (action === 'publish' && body.scope === 'all') {
          if (body.locale !== undefined || body.includeShared !== undefined || (body.confirmShared !== undefined && typeof body.confirmShared !== 'boolean')) {
            throw new OperationError('INVALID_OPERATION', 'Publish all accepts an expected version and optional shared field confirmation.')
          }
          return context.json(await runtime.api.publishAll({ model: model.id, id: context.req.param('id'),
            expectedVersion: requiredVersion(body.expectedVersion, true)!, confirmShared: body.confirmShared === true, ...(impactToken ? { impactToken } : {}), context: dashboardContext }))
        }
        if (body.scope !== undefined || body.confirmShared !== undefined) throw new OperationError('INVALID_OPERATION', 'Unknown publication scope.')
        const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
        const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
        if (action === 'publish') {
          if (body.includeShared !== undefined && typeof body.includeShared !== 'boolean') throw new OperationError('INVALID_OPERATION', 'includeShared must be a boolean.')
          const document = await runtime.api.publish({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), context: dashboardContext, expectedVersion: expectedVersion!, ...(body.includeShared === true ? { includeShared: true } : {}), ...(impactToken ? { impactToken } : {}) })
          return context.json({ ...(await readDocumentResult(runtime, model, document.id, document.locale ?? locale, 'draft')), mutationVersion: document.version })
        }
        if (action === 'unpublish') {
          const changed = await runtime.api.unpublish({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), context: dashboardContext, expectedVersion: expectedVersion!, ...(impactToken ? { impactToken } : {}) })
          return context.json({ changed, mutationVersion: changed ? expectedVersion! + 1 : expectedVersion, ...(await readDocumentResult(runtime, model, context.req.param('id'), locale, 'draft')) })
        }
        const document = await runtime.api.discardDraft({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), context: dashboardContext, expectedVersion: expectedVersion!, ...(body.includeShared === true ? { includeShared: true } : {}) })
        return context.json(await readDocumentResult(runtime, model, document.id, document.locale ?? locale, 'draft'))
      } catch (error) { return handleError(context, error) }
    })
  }

  app.get('/api/admin/models/:model/documents/:id/revisions', async context => {
    try {
      if (context.req.query('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Revision tools require the working perspective.')
      const model = requireModel(models, context.req.param('model'))
      const page = parseInteger(context.req.query('page') ?? null, 1, 'page')
      const limit = parseInteger(context.req.query('limit') ?? null, 20, 'limit')
      if (limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'limit must be no greater than 100.')
      const locale = await resolveLocale(model, context.req.query('locale'), runtime)
      return context.json(await runtime.api.findRevisions({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), page, limit, includeSummaries: true, context: dashboardContext }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents/:id/revisions/:revisionId', async context => {
    try {
      if (context.req.query('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Revision tools require the working perspective.')
      const model = requireModel(models, context.req.param('model'))
      const revision = await runtime.api.findRevision({ model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId'), context: dashboardContext })
      return revision ? context.json(revision) : errorResponse(context, 404, 'REVISION_NOT_FOUND', 'Revision does not exist for this document.')
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents/:id/comparison', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.publishing) return errorResponse(context, 400, 'PUBLISHING_DISABLED', `Model "${model.id}" does not have revision history.`)
      const compiled = runtime.schema.models.find(candidate => candidate.id === model.id)
      if (!compiled) throw new OperationError('INVALID_MODEL', `Model "${model.id}" is not compiled.`)
      if (context.req.query('perspective') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Revision comparisons require the working perspective.')
      const params = new URL(context.req.url).searchParams
      for (const key of params.keys()) if (!['left', 'right', 'locale', 'perspective'].includes(key) && !['revisionId', 'stage'].includes(key)) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown comparison query parameter "${key}".`)
      const locale = await resolveLocale(model, context.req.query('locale'), runtime)
      const id = context.req.param('id')
      const legacyRevision = context.req.query('revisionId')
      const left = context.req.query('left') ?? (legacyRevision ? `revision:${legacyRevision}` : 'draft')
      const right = context.req.query('right') ?? (legacyRevision ? resolveStage(model, context.req.query('stage')) : 'published')
      const pointPattern = /^(draft|published|revision:rev_[0-9a-hjkmnp-tv-z]{26})$/
      if (!pointPattern.test(left) || !pointPattern.test(right) || left === right) throw new OperationError('QUERY_VALIDATION_ERROR', 'Comparison sides must be distinct current perspectives or revision IDs.')
      const resolvePoint = async (point: string) => {
        if (point.startsWith('revision:')) {
          const revision = await runtime.api.findRevision({ model: model.id, id, revisionId: point.slice('revision:'.length), context: dashboardContext })
          if (!revision) throw new OperationError('INVALID_REVISION', 'A selected revision does not belong to this document.', { errorReason: 'revisionUnavailable' })
          if (revision.scope === 'locale' && revision.locale !== locale) throw new OperationError('INVALID_REVISION', 'A selected revision belongs to a different locale.', { errorReason: 'revisionLocaleMismatch' })
          return { label: `${humanize(revision.operation.replace(/^content\./, ''))} · v${revision.version} · ${revision.createdAt}${revision.scope === 'shared' ? ' · Shared' : revision.locale ? ` · ${revision.locale.toUpperCase()}` : ''}`, snapshot: revision.operation === 'unpublish' ? null : safeHistorySnapshot(compiled.fields, revision.snapshot ?? {}), revision, stage: undefined as 'draft' | 'published' | undefined }
        }
        const stage = point as 'draft' | 'published'
        const document = await runtime.api.findById({ model: model.id, id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
        return { label: stage === 'draft' ? 'Current draft' : 'Current published', snapshot: document ? safeHistorySnapshot(compiled.fields, document as Readonly<Record<string, JsonValue>>) : null, revision: undefined, stage }
      }
      const [leftSide, rightSide] = await Promise.all([resolvePoint(left), resolvePoint(right)])
      const revisions = [leftSide.revision, rightSide.revision].filter((revision): revision is NonNullable<typeof revision> => Boolean(revision))
      if (revisions.length === 2 && (revisions[0]!.scope !== revisions[1]!.scope || revisions[0]!.locale !== revisions[1]!.locale)) throw new OperationError('INVALID_REVISION', 'Revisions from different content scopes cannot be compared.', { errorReason: 'revisionScopeMismatch' })
      const scopeRevision = revisions[0]
      const comparisonScope = scopeRevision?.scope === 'shared' ? 'shared' : scopeRevision?.scope === 'locale' ? 'localized' : 'all'
      const stage = rightSide.stage ?? leftSide.stage ?? 'draft'
      const before = leftSide.snapshot ?? {}
      const after = rightSide.snapshot ?? {}
      const compare = (shared?: boolean) => diffContent(compiled, before as Readonly<Record<string, JsonValue>>, after as Readonly<Record<string, JsonValue>>, { stage, ...(locale ? { locale } : {}), ...(shared !== undefined ? { shared } : {}) })
      const diffs = scopeRevision?.scope === 'shared' ? [compare(true)] : scopeRevision?.scope === 'locale' ? [compare(false)] : model.localization === 'none' ? [compare()] : [compare(false), compare(true)]
      const diff = { changes: diffs.flatMap(item => item.changes), changedFields: [...new Set(diffs.flatMap(item => item.changedFields))].sort(), comparable: diffs.every(item => item.comparable) }
      return context.json({ left: { label: leftSide.label, snapshot: leftSide.snapshot, ...(leftSide.revision?.unavailablePaths?.length ? { unavailablePaths: leftSide.revision.unavailablePaths } : {}), ...(leftSide.stage ? { stage: leftSide.stage } : {}) }, right: { label: rightSide.label, snapshot: rightSide.snapshot, ...(rightSide.revision?.unavailablePaths?.length ? { unavailablePaths: rightSide.revision.unavailablePaths } : {}), ...(rightSide.stage ? { stage: rightSide.stage } : {}) }, scope: comparisonScope, diff })
    } catch (error) { return handleError(context, error) }
  })

  app.on(['GET', 'PUT'], '/api/admin/models/:model/documents/:id/revisions/:revisionId/checkpoint', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      if (context.req.query('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Revision tools require the working perspective.')
      const model = requireModel(models, context.req.param('model'))
      const revision = { model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId') }
      if (context.req.method === 'GET') return context.json({ checkpoint: await runtime.api.getRevisionCheckpoint({ ...revision, context: dashboardContext }) })
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['name'])
      if (body.name !== null && typeof body.name !== 'string') throw new OperationError('INVALID_OPERATION', 'Checkpoint name must be text or null.', { errorReason: 'checkpointNameInvalid' })
      return context.json({ checkpoint: await runtime.api.setRevisionCheckpoint({ ...revision, name: body.name, context: dashboardContext }) })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/documents/:id/revisions/:revisionId/restore', async context => {
    try {
      if (context.req.query('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Revision tools require the working perspective.')
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['locale', 'expectedVersion', 'includeShared'])
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const document = await runtime.api.restoreRevision({ model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId'), ...(locale ? { locale } : {}), context: dashboardContext, expectedVersion: requiredVersion(body.expectedVersion, model.publishing)!, ...(body.includeShared === true ? { includeShared: true } : {}) })
      return context.json(await readDocumentResult(runtime, model, document.id, document.locale ?? locale, 'draft'))
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/models/:model/documents/:id/locales/:locale', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['expectedVersion'])
      const locale = await resolveLocale(model, context.req.param('locale'), runtime)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const deleted = await runtime.api.deleteLocale({ model: model.id, id: context.req.param('id'), locale: locale!, context: dashboardContext, ...(expectedVersion !== undefined ? { expectedVersion } : {}) })
      return context.json({ deleted })
    } catch (error) { return handleError(context, error) }
  })

  app.delete('/api/admin/models/:model/documents/:id', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['expectedVersion', 'impactToken', 'includeTrashReceipt'])
      if (body.includeTrashReceipt !== undefined && typeof body.includeTrashReceipt !== 'boolean') {
        throw new OperationError('INVALID_OPERATION', 'includeTrashReceipt must be a boolean.')
      }
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const impactToken = readImpactToken(body.impactToken)
      const input = { model: model.id, id: context.req.param('id'), context: dashboardContext, ...(impactToken ? { impactToken } : {}), ...(expectedVersion !== undefined ? { expectedVersion } : {}) }
      if (body.includeTrashReceipt === true && !model.upload && !model.singleton) {
        return context.json(await runtime.api.transaction(async tx => {
          const deleted = await tx.delete(input)
          if (!deleted) return { deleted }
          const { entries } = await tx.listTrash({ model: input.model, query: input.id, page: 1 })
          const entry = entries.find(candidate => candidate.id === input.id)
          return entry
            ? { deleted, trashReceipt: { model: entry.model, id: entry.id, trashedAt: entry.trashedAt, ...(entry.version === undefined ? {} : { version: entry.version }) } }
            : { deleted }
        }))
      }
      const deleted = await runtime.api.delete(input)
      return context.json({ deleted })
    } catch (error) { return handleError(context, error) }
  })

  app.all('/api/admin/*', context => {
    context.header('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE')
    return errorResponse(context, 405, 'METHOD_NOT_ALLOWED', 'This Dashboard API operation is not available.')
  })

  return app
}

const SEARCH_REFERENCE_LIMIT = 20

function unavailableSearchReference(model: string, id: string, stage: 'draft' | 'published', locale?: string): DashboardSearchReference {
  return { model, id, available: false, stage, ...(locale ? { locale } : {}) }
}

function managementMutationResult(model: string, document: LocalDocument): ManagementDocumentMutationResult {
  return {
    model,
    id: document.id,
    ...(document.locale === undefined ? {} : { locale: document.locale }),
    ...(document.version === undefined ? {} : { version: document.version }),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    ...(document.status === undefined ? {} : { status: document.status }),
  }
}

function ownProfile(user: NonNullable<Awaited<ReturnType<Runtime['accessManagement']['getOwnProfile']>>>) {
  return {
    userId: user.userId, email: user.email, name: user.name, firstName: user.firstName,
    lastName: user.lastName, profile: user.profile, version: user.version,
  }
}

function projectSchema(schema: CompiledSchema, project: Awaited<ReturnType<Runtime['project']['get']>>): DashboardBootstrap {
  return {
    locales: project.locales.map(locale => locale.code),
    localeMetadata: Object.fromEntries(project.locales.map(locale => {
      const flagUrl = locale.flag ? localeFlagUrl(locale.flag) : undefined
      return [locale.code, { label: locale.label, direction: locale.direction, ...(locale.flag ? { flag: locale.flag } : {}), ...(flagUrl ? { flagUrl } : {}) }]
    })),
    ...(project.defaultLocale ? { defaultLocale: project.defaultLocale } : {}),
    project,
    projectInitialized: project.initialized,
    setupAvailable: false,
    models: schema.models.map(model => projectModel(model, schema.models, project)),
  }
}

function projectModel(model: CompiledModel, models: readonly CompiledModel[], project?: Awaited<ReturnType<Runtime['project']['get']>>): DashboardModel {
  const titleField = model.fields.find(field => field.name === model.search?.titleField) ?? model.fields.find(field => ['title', 'name', 'label'].includes(field.name) && field.type !== 'group' && field.type !== 'array' && field.type !== 'blocks' && field.dataType === 'string')
    ?? model.fields.find(field => field.type !== 'group' && field.type !== 'array' && field.type !== 'blocks' && field.dataType === 'string')
  const inverseRelations = models.flatMap(source => source.fields.flatMap(field =>
    field.relationTo === model.id && field.inverse ? [{ name: field.inverse, model: source.id, field: field.name }] : []))
  return {
    id: model.id,
    label: resolveDashboardText(model.label, 'en') ?? humanize(model.id),
    ...(model.labels ? { labels: { singular: resolveDashboardText(model.labels.singular, 'en') ?? humanize(model.id),
      plural: resolveDashboardText(model.labels.plural, 'en') ?? humanize(model.id) } } : {}),
    ...projectDisplayText({ label: model.label, description: model.description, singular: model.labels?.singular, plural: model.labels?.plural }),
    singleton: model.singleton,
    localization: model.localization,
    ...(model.localization !== 'none' && project ? {
      localePolicy: modelLocalePolicy(model.id, project),
      effectiveLocales: [...effectiveModelLocales(model, project)],
    } : {}),
    publishing: Boolean(model.publishing),
    contentPublic: model.contentPublic,
    searchable: Boolean(model.search),
    ...(model.hierarchy ? { hierarchy: true } : {}),
    ...(model.orderable ? { orderable: true } : {}),
    ...(model.path ? { path: model.path } : {}),
    ...(inverseRelations.length ? { inverseRelations } : {}),
    ...(model.upload ? { upload: { mimeTypes: model.upload.mimeTypes, maxSizeBytes: model.upload.maxSizeBytes } } : {}),
    fields: model.fields.map(projectField),
    ...(model.admin ? { admin: {
      ...(model.admin.tabs ? { tabs: model.admin.tabs.map(tab => ({
        id: tab.id,
        label: resolveDashboardText(tab.label, 'en') ?? tab.id,
        ...projectDisplayText({ label: tab.label, description: tab.description }),
        fields: [...tab.fields],
      })) } : {}),
      ...(model.admin.columns ? { columns: model.admin.columns.map(column => ({
        field: column.field,
        ...(column.label === undefined ? {} : { label: resolveDashboardText(column.label, 'en') ?? column.field, ...projectDisplayText({ label: column.label }) }),
        ...(column.visible === undefined ? {} : { visible: column.visible }),
        ...(column.width === undefined ? {} : { width: column.width }),
        ...(column.thumbnail === undefined ? {} : { thumbnail: column.thumbnail }),
      })) } : {}),
      ...(model.admin.layout ? { layout: model.admin.layout.map(element => {
        if (element.type === 'heading') {
          const description = element.description === undefined ? undefined : resolveDashboardText(element.description, 'en')
          return { type: element.type, id: element.id, label: resolveDashboardText(element.label, 'en') ?? element.id,
            ...(description === undefined ? {} : { description }),
            ...projectDisplayText({ label: element.label, ...(element.description === undefined ? {} : { description: element.description }) }) }
        }
        if (element.type === 'notice') return { type: element.type, id: element.id, title: resolveDashboardText(element.title, 'en') ?? element.id, body: resolveDashboardText(element.body, 'en') ?? '', ...(element.tone ? { tone: element.tone } : {}), dashboardText: { title: element.title, body: element.body } }
        return element
      }) } : {}),
    } } : {}),
    ...(model.manualOrderField ? { manualOrderField: model.manualOrderField } : {}),
    ...(titleField ? { titleField: titleField.name } : {}),
  }
}

function roleDashboardModels(bootstrap: DashboardBootstrap, schema: CompiledSchema, grants: readonly string[]): readonly DashboardModel[] {
  const summaries = new Map(bootstrap.models.map(model => [model.id, model]))
  return schema.models.flatMap(model => {
    if (model.hierarchy ||
      model.fields.some(field => !isRoleSupportedField(field)) || !roleCanReadRelationshipTargets(model.fields, schema.models, grants)) return []
    const modelSegment = permissionSegment(model.id)
    const canRead = (model.upload
      ? grants.includes('media:read') && grants.includes(`model.${modelSegment}:read`)
      : grants.includes('documents:read') || grants.includes(`model.${modelSegment}:read`)) &&
      roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')
    const canUpdate = (grants.includes('documents:write') || grants.includes(`model.${modelSegment}:update`)) &&
      roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
    const canMediaWrite = Boolean(model.upload && grants.includes('media:write'))
    const canPublish = Boolean(model.publishing && grants.includes('publication:publish') && grants.includes(`model.${modelSegment}:publish`))
    if (!canRead) return []
    const current = summaries.get(model.id)
    if (!current) return []
    return [{ ...current, access: {
      read: true,
      create: model.upload
        ? canMediaWrite && grants.includes(`model.${modelSegment}:create`)
        : (grants.includes('documents:write') || grants.includes(`model.${modelSegment}:create`)) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write'),
      update: model.upload
        ? canMediaWrite && grants.includes(`model.${modelSegment}:update`) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
        : canUpdate,
      // The current Trash screen uses cross-model admin endpoints without a model-scoped result envelope.
      // The Dashboard scopes ordinary-user Trash to one authorized model at a time.
      trash: grants.includes('trash:read') && grants.includes('trash:write') &&
        grants.includes('references:read') &&
        grants.includes(`model.${modelSegment}:delete`) && grants.includes(`model.${modelSegment}:update`) &&
        roleHasEveryFieldGrant(model.id, model.fields, grants, 'read') && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write'),
      publication: canPublish,
      unpublish: Boolean(model.publishing && grants.includes('publication:unpublish') && grants.includes(`model.${modelSegment}:unpublish`)),
      discard: (grants.includes('documents:delete') || grants.includes(`model.${modelSegment}:delete`)) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write'),
      published: canPublish,
      revisions: Boolean(model.publishing && grants.includes('revisions:read')),
      revisionRestore: Boolean(model.publishing && grants.includes('revisions:restore') && grants.includes(`model.${modelSegment}:update`) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')),
      ...(model.upload ? {
        mediaUpload: canMediaWrite && grants.includes(`model.${modelSegment}:create`),
        mediaDelete: grants.includes('media:delete') && grants.includes(`model.${modelSegment}:delete`),
        mediaUsage: grants.includes('references:read') && schema.models.every(candidate =>
          (!candidate.upload || grants.includes('media:read')) &&
          grants.includes(`model.${permissionSegment(candidate.id)}:read`) && roleHasEveryFieldGrant(candidate.id, candidate.fields, grants, 'read')),
      } : {}),
    } }]
  })
}

function projectDisplayText(text: { [K in keyof import('@aonida/runtime/dashboard-contract').DashboardDisplayText]?: import('@aonida/runtime').LocalizedDashboardText | undefined }) {
  const { description } = text
  const fallback = resolveDashboardText(description, 'en')
  const localized = Object.fromEntries(Object.entries(text).filter(([, value]) => typeof value === 'object'))
  return { ...(fallback === undefined ? {} : { description: fallback }), ...(Object.keys(localized).length ? { dashboardText: localized } : {}) }
}

function projectField(field: CompiledField): DashboardField {
  const label = resolveDashboardText(field.label, 'en')
  const { conditionDescription, section, ...admin } = field.admin ?? {}
  const conditionLabel = resolveDashboardText(conditionDescription, 'en')
  const sectionDescription = section ? resolveDashboardText(section.description, 'en') : undefined
  return {
    name: field.name,
    path: field.path,
    type: field.type,
    ...(field.previousName ? { previousName: field.previousName } : {}),
    dataType: field.dataType,
    ...(field.resultType ? { resultType: field.resultType } : {}),
    ...(field.expression ? { expression: field.expression } : {}),
    ...(field.rendererModule ? { rendererModule: field.rendererModule } : {}),
    localized: field.localized,
    required: field.required,
    trackChanges: field.trackChanges,
    ...(field.content ? { publicContent: { public: field.content.public, filter: Boolean(field.content.filter?.length), sort: field.content.sort === true, search: field.content.search === true } } : {}),
    unique: field.unique,
    ...(field.readOnly ? { readOnly: true } : {}),
    ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
    ...(field.defaultFrom ? { defaultFrom: field.defaultFrom } : {}),
    ...(label === undefined ? {} : { label }),
    ...projectDisplayText({ label: field.label, description: field.description, conditionDescription }),
    ...(field.placeholder === undefined ? {} : { placeholder: field.placeholder }),
    ...(field.prefix === undefined ? {} : { prefix: field.prefix }),
    ...(field.suffix === undefined ? {} : { suffix: field.suffix }),
    ...(field.pattern === undefined ? {} : { pattern: field.pattern }),
    ...(field.admin ? { admin: {
      ...admin,
      ...(conditionLabel === undefined ? {} : { conditionDescription: conditionLabel }),
      ...(section ? { section: {
        id: section.id,
        label: resolveDashboardText(section.label, 'en') ?? section.id,
        ...(sectionDescription === undefined ? {} : { description: sectionDescription }),
        dashboardText: {
          label: section.label,
          ...(section.description === undefined ? {} : { description: section.description }),
        },
      } } : {}),
    } } : {}),
    ...(field.options ? { options: field.options.map(option => ({ value: option.value,
      label: resolveDashboardText(option.label, 'en') ?? option.value, ...projectDisplayText({ label: option.label }) })) } : {}),
    ...(field.optionsFrom ? { optionsFrom: field.optionsFrom } : {}),
    ...(field.relationTo ? { relationTo: field.relationTo } : {}),
    ...(field.nativeUserDirectory ? { nativeUserDirectory: true as const } : {}),
    ...(field.targets ? { targets: [...field.targets] } : {}),
    ...(field.variants ? { variants: field.variants.map(variant => ({ ...variant })) } : {}),
    ...(field.allowedHosts ? { allowedHosts: [...field.allowedHosts] } : {}),
    ...(field.hasMany ? { hasMany: field.hasMany } : {}),
    ...(field.assignment ? { assignment: field.assignment } : {}),
    ...(field.filter ? { filter: { ...field.filter } } : {}),
    ...(field.min !== undefined ? { min: field.min } : {}),
    ...(field.max !== undefined ? { max: field.max } : {}),
    ...(field.step !== undefined ? { step: field.step } : {}),
    ...(field.precision !== undefined ? { precision: field.precision } : {}),
    ...(field.scale !== undefined ? { scale: field.scale } : {}),
    ...(field.roundingMode !== undefined ? { roundingMode: field.roundingMode } : {}),
    ...(field.minValue !== undefined ? { minValue: field.minValue } : {}),
    ...(field.maxValue !== undefined ? { maxValue: field.maxValue } : {}),
    ...(field.currencies ? { currencies: [...field.currencies] } : {}),
    ...(field.minLength !== undefined ? { minLength: field.minLength } : {}),
    ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
    ...(field.minRows !== undefined ? { minRows: field.minRows } : {}),
    ...(field.maxRows !== undefined ? { maxRows: field.maxRows } : {}),
    ...(field.richTextFeatures ? { richTextFeatures: field.richTextFeatures } : {}),
    ...(field.excludedRichTextFeatures ? { excludedRichTextFeatures: field.excludedRichTextFeatures } : {}),
    ...(field.fields ? { fields: field.fields.map(projectField) } : {}),
    ...(field.blocks ? { blocks: field.blocks.map(block => ({ id: block.id, ...projectDisplayText({ label: block.label, description: block.description }), ...(resolveDashboardText(block.label, 'en') ? { label: resolveDashboardText(block.label, 'en')! } : {}), ...(block.icon ? { icon: block.icon } : {}), ...(block.summary ? { summary: [...block.summary] } : {}), fields: block.fields.map(projectField) })) } : {}),
    ...(field.columns ? { columns: field.columns.map(column => ({ ...projectField(column), localized: field.localized })) } : {}),
    ...(field.allowedColumnTypes ? { allowedColumnTypes: [...field.allowedColumnTypes] } : {}),
    ...(field.type === 'table' ? { maxColumns: field.maxColumns ?? 100, maxRows: field.maxRows ?? 1000 } : {}),
  }
}

function getStrictQuery(url: string, model: DashboardModel): { page: number; limit: number; locale?: string; stage?: 'draft' | 'published'; allLocales?: boolean; relationship: boolean; selection: boolean; translation?: TranslationFilter; publication?: 'draft' | 'published' | 'modified'; q: string; sort?: string; filters: Record<string, string>; filterExpression?: FilterExpression } {
  const params = new URL(url).searchParams
  for (const key of params.keys()) if (params.getAll(key).length > 1) throw new OperationError('QUERY_VALIDATION_ERROR', `Query parameter "${key}" must not be repeated.`)
  const filters: Record<string, string> = {}
  const allowed = new Set(['page', 'limit', 'locale', 'stage', 'q', 'sort', 'workspace', 'translation', 'publication', 'view', 'filterExpression'])
  for (const [key, value] of params) {
    if (key.startsWith('filter.')) {
      const name = key.slice('filter.'.length)
      if (!name || !model.fields.some(field => field.name === name)) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown filter field "${name}".`)
      filters[name] = value
      continue
    }
    if (!allowed.has(key)) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown query parameter "${key}".`)
  }
  const page = parseInteger(params.get('page'), 1, 'page')
  const limit = parseInteger(params.get('limit'), 20, 'limit')
  if (page > 1_000_000) throw new OperationError('QUERY_VALIDATION_ERROR', 'page must be no greater than 1000000.')
  if (limit > 100) throw new OperationError('QUERY_VALIDATION_ERROR', 'limit must be no greater than 100.')
  const search = params.get('q') ?? ''
  if (search.length > 200) throw new OperationError('QUERY_VALIDATION_ERROR', 'q must be no longer than 200 characters.')
  const stage = params.get('stage')
  if (stage !== null && stage !== 'draft' && stage !== 'published') throw new OperationError('QUERY_VALIDATION_ERROR', 'stage must be draft or published.')
  if (stage === 'published' && !model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have publishing enabled.`)
  const allLocales = workspaceRequested(params.get('workspace') ?? undefined)
  const translation = params.get('translation')
  if (translation !== null && translation !== 'missing' && translation !== 'exists' && translation !== 'published' && translation !== 'unpublished') {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown translation filter.')
  }
  const publication = params.get('publication')
  if (publication !== null && (publication !== 'draft' && publication !== 'published' && publication !== 'modified' || stage === 'published' || !model.publishing)) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid working publication filter.')
  }
  const filterExpression = readFilterExpression(params.get('filterExpression'), parseFilterExpression)
  const view = params.get('view')
  if (view !== null && view !== 'relationship' && view !== 'selection') throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown document list view.')
  return { page, limit, ...(filterExpression ? { filterExpression } : {}), ...(publication ? { publication } : {}), relationship: view === 'relationship', selection: view === 'selection', ...(allLocales ? { allLocales } : {}), ...(translation ? { translation } : {}), ...(params.get('locale') ? { locale: params.get('locale')! } : {}), ...(stage ? { stage } : {}), q: search, ...(params.get('sort') ? { sort: params.get('sort')! } : {}), filters }
}

function workspaceRequested(value: string | undefined): boolean {
  if (value !== undefined && value !== 'all') throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown localization workspace.')
  return value === 'all'
}

async function readLocalization(runtime: Runtime, model: DashboardModel, id: string, stage: 'draft' | 'published') {
  const workspace = await runtime.api.getLocalization({ model: model.id, id, stage, context: activeDashboardContext() })
  if (!workspace) throw new OperationError('OPERATION_NOT_FOUND', 'Document does not exist.')
  return { document: null, translations: [], workspace }
}

function safeHistorySnapshot(fields: readonly CompiledField[], input: Readonly<Record<string, JsonValue>>): Record<string, JsonValue> {
  const output: Record<string, JsonValue> = {}
  for (const field of fields) {
    if (!field.trackChanges || !Object.hasOwn(input, field.name)) continue
    const value = input[field.name]!
    if (field.type === 'group' && isJsonRecord(value)) output[field.name] = safeHistorySnapshot(field.fields ?? [], value)
    else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
      output[field.name] = value.map(item => {
        if (!isJsonRecord(item)) return item
        const nestedFields = field.type === 'blocks' ? field.blocks?.find(block => block.id === item.type)?.fields : field.fields
        const nested = safeHistorySnapshot(nestedFields ?? [], item)
        if (typeof item.id === 'string') nested.id = item.id
        if (field.type === 'blocks' && typeof item.type === 'string') nested.type = item.type
        return nested
      })
    } else output[field.name] = value
  }
  return output
}

function isJsonRecord(value: JsonValue): value is Readonly<Record<string, JsonValue>> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

function resolveStage(model: DashboardModel, requested: string | undefined): 'draft' | 'published' {
  if (requested !== undefined && requested !== 'draft' && requested !== 'published') throw new OperationError('QUERY_VALIDATION_ERROR', 'stage must be draft or published.')
  if (requested === 'published' && !model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have publishing enabled.`)
  return requested ?? 'draft'
}

async function readDocumentResult(runtime: Runtime, model: DashboardModel, id: string, locale: string | undefined, stage: 'draft' | 'published') {
  const context = activeDashboardContext()
  const document = model.singleton
    ? await runtime.api.get({ model: model.id, ...(locale ? { locale } : {}), stage, context })
    : await runtime.api.findById({ model: model.id, id, ...(locale ? { locale } : {}), stage, context })
  const translations = model.localization === 'none' ? [] : (await runtime.api.getTranslations({ model: model.id, id, stage, context }))?.translations ?? []
  const lifecycle = stage === 'draft' && model.publishing ? (await runtime.api.getLifecycleMetadata({ model: model.id, ids: [id], ...(locale ? { locale } : {}), context }))[0] : undefined
  const workspace = model.localization === 'none' ? null : await runtime.api.getLocalization({ model: model.id, id, stage, includeReviews: false, context })
  return { document, translations, ...(lifecycle ? { lifecycle } : {}), ...(workspace ? { workspace } : {}) }
}

function activeDashboardContext() {
  const principal = principals.getStore()
  if (!principal) throw new OperationError('INVALID_OPERATION', 'An authenticated principal is required for Dashboard operations.')
  return {
    source: 'studio' as const,
    actor: principalActor(principal),
    authorization: principal.type === 'user'
      ? { roles: principal.roles ?? [], permissions: principal.permissions, superAdmin: principal.superAdmin }
      : { roles: [], permissions: [], superAdmin: false },
  }
}

async function managementBody<K extends ManagementInputName>(request: Request, name: K) {
  return validateManagementInput(name, await readObjectBody(request))
}

function parseWhereParameter(value: string): Where {
  if (new TextEncoder().encode(value).length > 8192) throw new OperationError('QUERY_VALIDATION_ERROR', 'where must fit in 8 KiB.')
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw new OperationError('QUERY_VALIDATION_ERROR', 'where must be valid JSON.') }
  if (!isRecord(parsed)) throw new OperationError('QUERY_VALIDATION_ERROR', 'where must be a JSON object.')
  let nodes = 0
  function visit(value: unknown, depth: number) {
    if (++nodes > 2048 || depth > 16) throw new OperationError('QUERY_VALIDATION_ERROR', 'where exceeds its complexity limit.')
    if (Array.isArray(value)) for (const child of value) visit(child, depth + 1)
    else if (isRecord(value)) for (const [key, child] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new OperationError('QUERY_VALIDATION_ERROR', 'where contains a reserved key.')
      visit(child, depth + 1)
    }
  }
  visit(parsed, 0)
  return parsed as Where
}

async function readObjectBody(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader()
  if (!reader) throw new OperationError('INVALID_OPERATION', 'Request body is required.')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > 1_048_576) {
        await reader.cancel().catch(() => undefined)
        throw new PayloadTooLargeError('Mutation payloads are limited to 1 MiB.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new OperationError('INVALID_OPERATION', 'Request body must be valid UTF-8 JSON.') }
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new OperationError('INVALID_OPERATION', 'Request body must contain valid JSON.') }
  if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', 'Request body must be a JSON object.')
  return value
}

function assertKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const valid = new Set(allowed)
  const unknown = Object.keys(value).find(key => !valid.has(key))
  if (unknown) throw new OperationError('INVALID_OPERATION', `Unknown request property "${unknown}".`)
}

function parseLocaleMetadata(value: Record<string, unknown>): ContentLocaleInput
function parseLocaleMetadata(value: Record<string, unknown>, includeCode: false): Omit<ContentLocaleInput, 'code'>
function parseLocaleMetadata(value: Record<string, unknown>, includeCode?: true): ContentLocaleInput
function parseLocaleMetadata(value: Record<string, unknown>, includeCode = true): ContentLocaleInput | Omit<ContentLocaleInput, 'code'> {
  assertKeys(value, includeCode ? ['code', 'label', 'direction', 'flag'] : ['label', 'direction', 'flag'])
  return {
    ...(includeCode ? { code: requiredString(value.code, 'code') } : {}),
    ...(value.label === undefined ? {} : { label: requiredString(value.label, 'label') }),
    ...(value.direction === undefined ? {} : { direction: value.direction as 'ltr' | 'rtl' }),
    ...(value.flag === undefined ? {} : { flag: value.flag === null ? null : requiredString(value.flag, 'flag') }),
  } as ContentLocaleInput | Omit<ContentLocaleInput, 'code'>
}

function hasSetupCredential(request: Request, expected: string): boolean {
  const authorization = request.headers.get('authorization')
  if (!authorization || authorization.length > 1024) return false
  const match = /^Bearer ([A-Za-z0-9_-]{43,})$/.exec(authorization)
  if (!match) return false
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  const suppliedDigest = createHash('sha256').update(match[1]!, 'utf8').digest()
  return timingSafeEqual(expectedDigest, suppliedDigest)
}

function uploadTicket(authorization: string | undefined): string {
  const match = authorization && /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(authorization)
  if (!match) throw new OperationError('INVALID_OPERATION', 'A valid upload ticket is required.', { errorReason: 'mediaUploadIntentUnavailable' })
  return match[1]!
}

function requireData(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', 'data must be an object.')
  validateJsonValue(value, 0)
  return value
}

function validateJsonValue(value: unknown, depth: number): void {
  if (depth > 32) throw new OperationError('INVALID_OPERATION', 'Request data exceeds the maximum nesting depth.')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) { for (const item of value) validateJsonValue(item, depth + 1); return }
  if (isRecord(value)) { for (const item of Object.values(value)) validateJsonValue(item, depth + 1); return }
  throw new OperationError('INVALID_OPERATION', 'Request data must contain only JSON values.')
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new OperationError('INVALID_OPERATION', `${name} must be a non-empty string.`)
  return value
}

function requireJobId(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new OperationError('INVALID_OPERATION', 'The job identity is invalid.')
  return value
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  return requiredString(value, name)
}

function requiredVersion(value: unknown, publishing: boolean): number | undefined {
  if (value === undefined && !publishing) return undefined
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new OperationError('CONCURRENCY_CONFLICT', 'A valid expectedVersion is required for this operation.')
  return Number(value)
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

function parseModelLocalePolicy(value: unknown): ModelLocalePolicy {
  if (!isRecord(value)) throw new OperationError('INVALID_LOCALIZATION', 'Choose All locales or provide at least one registered locale for Selected locales.')
  const keys = Object.keys(value)
  if (value.mode === 'all' && keys.length === 1 && keys[0] === 'mode') return { mode: 'all' }
  if (value.mode === 'selected' && keys.length === 2 && keys.includes('mode') && keys.includes('locales') &&
      Array.isArray(value.locales) && value.locales.every(locale => typeof locale === 'string')) {
    return { mode: 'selected', locales: value.locales as string[] }
  }
  throw new OperationError('INVALID_LOCALIZATION', 'Choose All locales or provide at least one registered locale for Selected locales.')
}

function parseInteger(value: string | null, fallback: number, name: string): number {
  if (value === null) return fallback
  if (!/^\d+$/.test(value)) throw new OperationError('QUERY_VALIDATION_ERROR', `${name} must be a positive integer.`)
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1) throw new OperationError('QUERY_VALIDATION_ERROR', `${name} must be a positive integer.`)
  return number
}

function parseFilterValue(field: DashboardField, value: string): JsonValue {
  if (field.type === 'checkbox') {
    if (value !== 'true' && value !== 'false') throw new OperationError('QUERY_VALIDATION_ERROR', `Filter "${field.name}" must be true or false.`)
    return value === 'true'
  }
  return value
}

function isFilterable(field: DashboardField): boolean {
  return !['group', 'array', 'blocks', 'json'].includes(field.type) && !field.hasMany
}

async function resolveLocale(model: Pick<DashboardModel, 'id' | 'localization'>, requested: string | undefined, runtime: Runtime): Promise<string | undefined> {
  if (model.localization === 'none') {
    if (requested !== undefined) throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" is not localized.`)
    return undefined
  }
  const project = await runtime.project.get()
  if (!project.initialized || !project.defaultLocale) throw new OperationError('PROJECT_NOT_INITIALIZED', 'The project must be initialized before localized content is available.')
  const locale = requested === undefined ? project.defaultLocale : canonicalLocaleCode(requested)
  if (!project.locales.some(item => item.code === locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not registered for model "${model.id}".`)
  if (!effectiveModelLocales(model, project).includes(locale)) throw new OperationError('INVALID_LOCALIZATION', requested === undefined
    ? `The global default locale "${locale}" is not available for model "${model.id}". Choose an explicit applicable locale.`
    : `Locale "${locale}" is registered but is not available for model "${model.id}".`,
  { errorReason: requested === undefined ? 'localeRequired' : 'localeNotSupported' })
  return locale
}

/** Validate an explicit locale but preserve omission so Core resolves the default inside its mutation transaction. */
async function requestedLocale(model: Pick<DashboardModel, 'id' | 'localization'>, requested: string | undefined, runtime: Runtime): Promise<string | undefined> {
  if (requested === undefined) return undefined
  return resolveLocale(model, requested, runtime)
}

function requireModel(models: ReadonlyMap<string, DashboardModel>, id: string): DashboardModel {
  const model = models.get(id)
  if (!model) throw new OperationError('OPERATION_NOT_FOUND', `Model "${id}" does not exist.`)
  return model
}

function requireHierarchyModel(models: ReadonlyMap<string, DashboardModel>, id: string): DashboardModel {
  const model = requireModel(models, id)
  if (!model.hierarchy) throw new OperationError('OPERATION_NOT_FOUND', 'This collection has no hierarchy.')
  return model
}

function requireOrderableModel(models: ReadonlyMap<string, DashboardModel>, id: string): DashboardModel {
  const model = requireModel(models, id)
  if (!model.orderable) throw new OperationError('OPERATION_NOT_FOUND', 'This collection has no ordering.')
  return model
}

function requiredOrderingVersion(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new OperationError('CONCURRENCY_CONFLICT', 'A non-negative ordering version is required for this operation.')
  }
  return Number(value)
}

function parseOrderingQueryInt(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Ordering pagination is invalid.')
  }
  return Number(value)
}

function projectHierarchySnapshot(snapshot: Awaited<ReturnType<Runtime['hierarchy']['snapshot']>>): HierarchySnapshot {
  return {
    mode: snapshot.mode,
    version: snapshot.version,
    nodes: snapshot.nodes.map(({ id, parentId, rank, title, icon, path }) => ({
      id, parentId, rank, title: title ?? id, icon: icon ?? null, path: path ?? null,
    })),
  }
}

async function hierarchyLocale(runtime: Runtime, model: DashboardModel, requested?: string): Promise<string | undefined> {
  let locale = requested
  if (requested === 'all') {
    const project = await runtime.project.get()
    const applicable = model.localization === 'none' ? project.locales.map(item => item.code) : effectiveModelLocales(model, project)
    locale = applicable.find(code => code === project.defaultLocale) ?? applicable[0]
  }
  if (model.localization !== 'none') return resolveLocale(model, locale, runtime)
  if (locale === undefined) return undefined
  const canonical = canonicalLocaleCode(locale)
  if (!(await runtime.project.get()).locales.some(item => item.code === canonical)) {
    throw new OperationError('INVALID_LOCALIZATION', 'Choose a registered locale.')
  }
  return canonical
}

function readHierarchyId(value: unknown, name: string): string {
  if (!isDocumentId(value)) throw new OperationError('INVALID_OPERATION', `${name} must be a document ID.`)
  return value
}

function hierarchyVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new OperationError('CONCURRENCY_CONFLICT', 'A valid hierarchy version is required.')
  }
  return value
}

function readHierarchySave(body: Record<string, unknown>) {
  assertKeys(body, ['expectedVersion', 'placements', 'icon', 'locale'])
  const expectedVersion = hierarchyVersion(body.expectedVersion)
  let placements: HierarchyPlacement[] | undefined
  if (body.placements !== undefined) {
    if (!Array.isArray(body.placements) || body.placements.length > 10_000) {
      throw new OperationError('INVALID_OPERATION', 'placements must contain up to 10,000 rows.')
    }
    placements = body.placements.map(value => {
      if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', 'A placement must be an object.')
      assertKeys(value, ['id', 'parentId', 'rank'])
      const { rank } = value
      if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 0 || rank > 2_147_483_647) {
        throw new OperationError('INVALID_OPERATION', 'rank must be a non-negative integer.')
      }
      return { id: readHierarchyId(value.id, 'id'), parentId: value.parentId === null ? null : readHierarchyId(value.parentId, 'parentId'), rank }
    })
  }
  let icon: { id: string; value: string | null } | undefined
  if (body.icon !== undefined) {
    if (!isRecord(body.icon)) throw new OperationError('INVALID_OPERATION', 'icon must be an object.')
    assertKeys(body.icon, ['id', 'value'])
    const { value } = body.icon
    if (value !== null && (typeof value !== 'string' || !/^Icon[A-Z][A-Za-z0-9]{0,80}$/.test(value))) {
      throw new OperationError('INVALID_OPERATION', 'Use a Tabler icon identifier or clear the icon.')
    }
    icon = { id: readHierarchyId(body.icon.id, 'icon.id'), value }
  }
  if (!placements && !icon) throw new OperationError('INVALID_OPERATION', 'Provide placements or an icon change.')
  return { expectedVersion, ...(placements ? { placements } : {}), ...(icon ? { icon } : {}) }
}

function humanize(value: string): string {
  return value.replace(/[-_]+/g, ' ').replace(/\b\w/g, character => character.toUpperCase())
}

function transferAuthorization(runtime: Runtime, context: import('@aonida/runtime').OperationContext, principal: TrustedPrincipal | undefined,
  modelId: string, defaultLocale: string | undefined, stage: 'draft' | 'published', mode: 'import' | 'export'): TransferAuthorization {
  const model = runtime.schema.models.find(candidate => candidate.id === modelId)
  if (!principal || !model || runtime.permissions.ownerOf(`transfer:${mode}`) !== 'content-transfer') {
    throw new OperationError('TRANSFER_ACCESS_DENIED', 'Content Transfer is unavailable to this principal.')
  }
  const transferPermission = `transfer:${mode}` as const
  const deny = () => { throw new OperationError('TRANSFER_ACCESS_DENIED', 'This operation would access content outside the current transfer grant.') }
  const fields = principalFieldPermissions(principal, modelId, model)
  const check = (operation: 'read' | 'create' | 'update' | 'write', locale?: string) => {
    const permission = operation === 'read' ? 'documents:read' : 'documents:write'
    const selectedLocale = locale ?? defaultLocale
    if (!authorizeAccess(principal, { permission: transferPermission, model: true, locale: 'query' }, { model: modelId, ...(selectedLocale ? { locale: selectedLocale } : {}) }).allowed ||
        !authorizeAccess(principal, { permission, model: true, locale: 'query', ...(operation === 'read' ? { draft: true } : {}) }, { model: modelId, stage, ...(selectedLocale ? { locale: selectedLocale } : {}) }).allowed ||
        principal.type === 'user' && operation !== 'write' && !authorizeHumanPermissions(principal, [`model.${permissionSegment(modelId)}:${operation}`]).allowed) deny()
  }
  return {
    context,
    assertModel: input => check(input.operation, input.locale),
    async assertDocument(input) {
      check(input.operation, input.locale)
      await runtime.api.assertRecordAccess({ ...input, stage: input.stage ?? stage, context })
    },
    assertFields(input) {
      check(input.operation, input.locale)
      if (!fields) return
      for (const path of input.fields) {
        const segments = path.split('.')
        let candidates = model.fields
        let field: CompiledField | undefined
        for (const [index, segment] of segments.entries()) {
          field = candidates.find(candidate => candidate.name === segment)
          if (!field || input.operation === 'read' && !roleReadPermission(modelId, segments.slice(0, index + 1).join('.'), fields)) {
            deny()
            break
          }
          candidates = field.type === 'group' ? field.fields ?? [] : []
        }
        if (!field) continue
        if (input.operation === 'write') {
          if (principal.type !== 'user' && principal.access.locales !== '*' && model.localization === 'field' &&
            (!field.localized || field.type === 'group')) deny()
          if (!input.values || !authorizeRoleFieldWrite(modelId, field, input.values[path], fields)) deny()
        } else if (!roleHasEveryFieldGrant(modelId, [field], fields, 'read', segments.slice(0, -1).join('.'))) deny()
        if (containsReadableRelationship(modelId, [field], fields) &&
          (principal.type !== 'user' && principal.access.locales !== '*' ||
            !roleCanReadRelationshipTargets([field], runtime.schema.models, principal.type === 'machine' ? allSecretFieldPermissions(runtime.schema.models, principal) : fields))) deny()
      }
    },
  }
}

async function boundedTransferForm(request: Request, maxBytes: number): Promise<FormData> {
  const reader = request.body?.getReader()
  if (!reader) throw new OperationError('INVALID_OPERATION', 'Transfer request body is required.')
  const chunks: Uint8Array[] = []; let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) { await reader.cancel(); throw new PayloadTooLargeError('Transfer upload exceeds the 16 MiB limit.') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size); let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return new Request(request.url, { method: 'POST', headers: request.headers, body: bytes }).formData()
}

function parseTransferConfig(value: FormDataEntryValue | null): ReturnType<typeof validateManagementInput<'transferImport'>> {
  if (typeof value !== 'string') throw new OperationError('INVALID_OPERATION', 'Transfer configuration is required.')
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw new OperationError('INVALID_OPERATION', 'Transfer configuration must be valid JSON.') }
  return validateManagementInput('transferImport', parsed)
}

function handleError(context: { json: (body: unknown, status?: number) => Response }, error: unknown): Response {
  if (error instanceof PayloadTooLargeError) return context.json({ error: { code: 'REQUEST_TOO_LARGE', message: error.message } }, 413)
  if (error instanceof OperationError && error.code === 'UPLOAD_TOO_LARGE') return context.json({ error: operationErrorBody(error) }, 413)
  if (!(error instanceof OperationError)) {
    logDashboardFailure('INTERNAL_ERROR', error)
    return context.json({ error: { code: 'INTERNAL_ERROR', message: 'The Dashboard request failed.', requestId: requests.getStore()?.id } }, 500)
  }
  const conflict = ['UNIQUE_CONFLICT', 'RELATIONSHIP_CONFLICT', 'DUPLICATE_DOCUMENT_LOCALE', 'DUPLICATE_LOCALE', 'LOCALE_IN_USE', 'DEFAULT_LOCALE_REQUIRED', 'PROJECT_NOT_INITIALIZED', 'PROJECT_ALREADY_INITIALIZED', 'SINGLETON_CONFLICT', 'CONCURRENCY_CONFLICT', 'IMPACT_CHANGED', 'REFERENCE_BUSY'].includes(error.code)
  const notFound = error.code === 'OPERATION_NOT_FOUND'
  const unavailable = error.code === 'DATABASE_CONNECTION_ERROR' || error.code === 'DATABASE_ADAPTER_ERROR' || error.code === 'TRANSLATION_UNAVAILABLE'
  const status = error.code === 'TRANSLATION_FAILED' ? 502 : error.code === 'COMMENT_ACCESS_DENIED' || error.code === 'RECORD_ACCESS_DENIED' || error.code === 'TRANSFER_ACCESS_DENIED' ? 403 : conflict ? 409 : notFound ? 404 : unavailable ? 503 : error.code.startsWith('DATABASE_') ? 500 : 400
  const database = error.code.startsWith('DATABASE_')
  if (status >= 500) logDashboardFailure(error.code, error)
  return context.json({ error: operationErrorBody(error, database) }, status)
}

function logDashboardFailure(code: string, error: unknown): void {
  // Exception messages can carry storage credentials, document values or SQL parameters, so only the code and stack frames are logged.
  const frames = error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 12).join(' | ') : undefined
  const requestId = requests.getStore()?.id
  requests.getStore()?.logger({ level: 'error', component: 'management-api', event: 'request.failed', code, ...(requestId ? { requestId } : {}), ...(frames ? { frames } : {}) })
}

function operationErrorBody(error: OperationError, database = false) {
  return {
    code: error.code,
    message: database ? 'The database operation failed.' : error.message.replace(/^\[[A-Z_]+\] /, ''),
    ...(!database && error.params ? { params: error.params } : {}),
    ...(!database && error.presentation ? { presentation: error.presentation } : {}),
    ...(!database && error.errorReason ? { errorReason: error.errorReason } : {}),
    ...(!database && error.issues?.length ? { issues: error.issues } : {}),
    ...(!database && error.validation ? { validation: error.validation } : {}),
  }
}

function errorResponse(context: { json: (body: unknown, status?: number) => Response }, status: number, code: string, message: string,
  details?: { readonly params?: import('@aonida/runtime').OperationParameters; readonly presentation?: import('@aonida/runtime').OperationMessage; readonly errorReason?: import('@aonida/runtime').OperationErrorReason }): Response {
  return context.json({ error: { code, message, ...details } }, status)
}

function mediaHeaders(file: { contentType: string; size: number; filename: string; width?: number; height?: number }, range?: { start: number; end: number }, download = false): Headers {
  const inline = (file.contentType.startsWith('image/') && Boolean(file.width && file.height)) ||
    file.contentType.startsWith('video/') || file.contentType.startsWith('audio/')
  return new Headers({
    'content-type': file.contentType,
    'content-length': String(range ? range.end - range.start + 1 : file.size),
    'accept-ranges': 'bytes',
    'content-disposition': `${inline && !download ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    'x-content-type-options': 'nosniff',
    ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${file.size}` } : {}),
  })
}

async function readBlobWithinLimit(stream: ReadableStream<Uint8Array>, limit: number): Promise<Blob> {
  const reader = stream.getReader()
  const chunks: BlobPart[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new OperationError('INVALID_OPERATION', 'Image exceeds the thumbnail processing limits.')
      }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
  if (size === 0) throw new OperationError('INVALID_OPERATION', 'Image file is empty.')
  return new Blob(chunks)
}

function requireSearch(url: string, allowed: readonly string[]): URLSearchParams {
  const params = new URL(url).searchParams
  for (const key of params.keys()) if (!allowed.includes(key) || params.getAll(key).length !== 1) {
    throw new OperationError('INVALID_OPERATION', 'Unknown or duplicate query parameter.')
  }
  return params
}
function resourceField(value: string): string { return value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-') }
async function mapLimit<T, R>(values: readonly T[], limit: number, map: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      results[index] = await map(values[index]!)
    }
  }))
  return results
}
function optionalQueryInt(params: URLSearchParams, key: string): number | undefined {
  const value = params.get(key)
  if (value === null) return undefined
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new OperationError('INVALID_OPERATION', 'Invalid media numeric filter.')
  }
  return Number(value)
}
function mediaKindList(value: string | null): readonly MediaKind[] | undefined {
  if (value === null) return undefined
  const kinds = value.split(',') as MediaKind[]
  if (kinds.length > mediaKinds.length || kinds.some(kind => !mediaKinds.includes(kind))) {
    throw new OperationError('INVALID_OPERATION', 'Invalid media kind.', { errorReason: 'mediaTypeUnsupported' })
  }
  return kinds
}
function readFilterExpression(raw: string | null, validate: (input: unknown) => FilterExpression | undefined): FilterExpression | undefined {
  if (raw === null) return
  try {
    const expression = raw.length <= filterExpressionLimit ? validate(JSON.parse(raw)) : undefined
    if (expression) return expression
  } catch { /* Invalid representations are rejected below. */ }
  throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid filter expression.')
}

function mediaCatalogQuery(url: string): MediaCatalogQuery {
  const params = requireSearch(url, ['models', 'kinds', 'search', 'sort', 'page', 'limit', 'from', 'to', 'minBytes', 'maxBytes', 'filterExpression'])
  const models = params.get('models')?.split(',')
  if (models && (models.length > 100 || models.some(model => !model || model.length > 100))) {
    throw new OperationError('INVALID_OPERATION', 'Invalid media collections.', { errorReason: 'mediaCollectionUnavailable' })
  }
  const kinds = mediaKindList(params.get('kinds'))
  const sort = params.get('sort') as MediaSort | null
  if (sort !== null && !mediaSorts.includes(sort)) throw new OperationError('INVALID_OPERATION', 'Invalid media sort.', { errorReason: 'mediaSearchInvalid' })
  const numbers = Object.fromEntries(['page', 'limit', 'minBytes', 'maxBytes'].flatMap(key => {
    const value = optionalQueryInt(params, key)
    return value !== undefined ? [[key, value]] : []
  }))
  const strings = Object.fromEntries(['search', 'from', 'to'].flatMap(key => {
    const value = params.get(key)
    return value !== null ? [[key, value]] : []
  }))
  const filterExpression = readFilterExpression(params.get('filterExpression'), parseMediaFilterExpression)
  return { ...numbers, ...strings, ...(filterExpression?.length ? { filterExpression } : {}), ...(models ? { models } : {}), ...(kinds ? { kinds } : {}), ...(sort ? { sort } : {}) }
}

function dashboardMediaMetadata(metadata: NonNullable<Awaited<ReturnType<import('@aonida/runtime').MediaAPI['stat']>>>) {
  const { filename, size, contentType, createdAt, width, height, kind } = metadata
  return { filename, size, contentType, createdAt, width, height, kind }
}

function impactOperation(value: string | null): ImpactInput['operation'] {
  if (value === 'publish' || value === 'publish-all' || value === 'unpublish' || value === 'trash' || value === 'restore' || value === 'purge') return value
  throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown integrity operation.')
}

function readImpactToken(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new OperationError('INVALID_OPERATION', 'The operation impact token is invalid.')
  return value
}

async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const declaredLength = request.headers.get('content-length')
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) return undefined
  const reader = request.clone().body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        return undefined
      }
      chunks.push(value)
    }
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
    return JSON.parse(new TextDecoder().decode(body)) as unknown
  } catch {
    return undefined
  } finally {
    reader.releaseLock()
  }
}

function permissionSegment(value: string): string {
  let segment = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  if (!/^[a-z]/.test(segment)) segment = `x-${segment}`
  return segment
}

function principalFieldPermissions(principal: TrustedPrincipal | undefined, modelId: string, model: CompiledModel,
  schemaModels?: readonly CompiledModel[]): readonly string[] | undefined {
  if (principal?.type === 'user' && !principal.superAdmin) return principal.permissions
  if (principal?.type !== 'machine' || principal.kind !== 'secret' || principal.access.fields === undefined) return undefined
  return secretFieldPermissions(modelId, model.fields, principal.access.fields.find(grant => grant.model === modelId)?.fields ?? [],
    schemaModels, principal.access.fields, principal.access.models)
}

export function secretFieldPermissions(modelId: string, fields: readonly CompiledField[], grants: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[],
  schemaModels?: readonly CompiledModel[], allGrants?: readonly { readonly model: string; readonly fields: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[] }[],
  modelScope?: '*' | readonly string[]): string[] {
  const byPath = new Map(grants.map(grant => [grant.path, grant]))
  const permissions: string[] = []
  const visit = (items: readonly CompiledField[], parent = '', blockId?: string) => {
    for (const field of items) {
      const path = parent ? `${parent}.${field.name}` : field.name
      const grant = byPath.get(field.path)
      const fieldPath = blockId ? `${blockId}.${path}` : path
      const dependenciesReadable = schemaModels && allGrants && modelScope
        ? canReadKeyComputation(modelId, field, schemaModels, allGrants, modelScope)
        : canReadLocalComputation(fields, field, dependency => dependency.split('.').every((_segment, index, parts) => byPath.get(parts.slice(0, index + 1).join('.'))?.read === true))
      if (grant?.read && dependenciesReadable) permissions.push(`field.${permissionSegment(modelId)}.${permissionSegment(fieldPath)}:read`)
      if (grant?.write) permissions.push(`field.${permissionSegment(modelId)}.${permissionSegment(fieldPath)}:write`)
      visit(field.fields ?? [], path, blockId)
      for (const block of field.blocks ?? []) visit(block.fields, path, block.id)
    }
  }
  visit(fields)
  return permissions
}

function canReadKeyComputation(modelId: string, field: CompiledField, models: readonly CompiledModel[],
  grants: readonly { readonly model: string; readonly fields: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[] }[],
  modelScope: '*' | readonly string[]): boolean {
  const modelMap = new Map(models.map(model => [model.id, model]))
  const inScope = (id: string) => modelScope === '*' || modelScope.includes(id)
  const hasRead = (id: string, path: string) => {
    const grantMap = new Map((grants.find(item => item.model === id)?.fields ?? []).map(item => [item.path, item.read]))
    return path.split('.').every((_segment, index, parts) => grantMap.get(parts.slice(0, index + 1).join('.')) === true)
  }
  const fieldAt = (model: CompiledModel, path: string): CompiledField | undefined => {
    let candidates = model.fields
    let result: CompiledField | undefined
    for (const part of path.split('.')) {
      result = candidates.find(item => item.name === part)
      if (!result) return undefined
      candidates = result.fields ?? []
    }
    return result
  }
  const visitField = (model: CompiledModel, dependency: CompiledField, visiting: Set<string>): boolean => {
    const identity = `${model.id}.${dependency.path}`
    if (visiting.has(identity)) return true
    if (dependency.type !== 'computed' && dependency.type !== 'generated') return hasRead(model.id, dependency.path)
    if (!dependency.expression || !hasRead(model.id, dependency.path)) return false
    visiting.add(identity)
    const readable = visitExpression(model, dependency.expression as unknown as Record<string, unknown>, visiting)
    visiting.delete(identity)
    return readable
  }
  const visitExpression = (owner: CompiledModel, expression: Record<string, unknown>, visiting: Set<string>): boolean => {
    const operation = expression.op
    if (operation === 'literal') return true
    if (operation === 'field') {
      const path = expression.path
      const dependency = typeof path === 'string' ? fieldAt(owner, path) : undefined
      return Boolean(dependency && visitField(owner, dependency, visiting))
    }
    if (operation === 'lookup' || operation === 'aggregate') {
      const relationPath = expression.relation
      const relation = typeof relationPath === 'string' ? fieldAt(owner, relationPath) : undefined
      if (!relation || relation.type !== 'relationship' || !hasRead(owner.id, relation.path)) return false
      const target = relation.relationTo ? modelMap.get(relation.relationTo) : undefined
      if (!target || !inScope(target.id)) return false
      if (operation === 'lookup' || expression.field !== undefined) {
        const targetField = typeof expression.field === 'string' ? fieldAt(target, expression.field) : undefined
        if (!targetField || !visitField(target, targetField, visiting)) return false
      }
      return true
    }
    const children = Object.values(expression).flatMap(value =>
      Array.isArray(value) ? value.filter(isRecord) : isRecord(value) && typeof value.op === 'string' ? [value] : [])
    return children.every(child => visitExpression(owner, child, visiting))
  }
  const source = modelMap.get(modelId)
  return Boolean(source && visitField(source, field, new Set()))
}

function allSecretFieldPermissions(models: readonly CompiledModel[], principal: { readonly access: MachineAccess }): string[] {
  const permissions: string[] = [...principal.access.permissions]
  for (const model of models) {
    if (principal.access.models !== '*' && !principal.access.models.includes(model.id)) continue
    permissions.push(`model.${permissionSegment(model.id)}:read`)
    const grant = principal.access.fields?.find(item => item.model === model.id)
    permissions.push(...secretFieldPermissions(model.id, model.fields, grant?.fields ?? [], models, principal.access.fields, principal.access.models))
  }
  return permissions
}

function containsReadableRelationship(modelId: string, fields: readonly CompiledField[], grants: readonly string[]): boolean {
  const visit = (items: readonly CompiledField[], parent = '', blockId?: string): boolean => items.some(field => {
    const path = parent ? `${parent}.${field.name}` : field.name
    return field.type === 'relationship' && roleReadPermission(modelId, path, grants, blockId) ||
      visit(field.fields ?? [], path, blockId) || (field.blocks ?? []).some(block => visit(block.fields, path, block.id))
  })
  return visit(fields)
}

const roleScalarTypes = new Set(['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'identifier'])

function isRoleSupportedField(field: CompiledField): boolean {
  if (roleScalarTypes.has(field.type)) return true
  if (field.type === 'userReference' && field.nativeUserDirectory) return true
  if (field.type === 'relationship') return Boolean(field.relationTo && field.path === field.name)
  if (field.type === 'group' || field.type === 'array') return (field.fields ?? []).every(isRoleSupportedField)
  if (field.type === 'blocks') return (field.blocks ?? []).every(block => block.fields.every(isRoleSupportedField))
  return false
}

function nativeUserReferencePermission(fields: readonly CompiledField[], requestedPath: string,
  permissionPath = '', block?: string): { path: string; block?: string } | undefined {
  for (const field of fields) {
    const path = permissionPath ? `${permissionPath}.${field.name}` : field.name
    if (field.type === 'userReference' && field.nativeUserDirectory && field.path === requestedPath) {
      return { path, ...(block ? { block } : {}) }
    }
    if (field.type === 'group' || field.type === 'array') {
      const nested = nativeUserReferencePermission(field.fields ?? [], requestedPath, path, block)
      if (nested) return nested
    }
    if (field.type === 'blocks') for (const definition of field.blocks ?? []) {
      const nested = nativeUserReferencePermission(definition.fields, requestedPath, path, definition.id)
      if (nested) return nested
    }
  }
  return undefined
}

function roleCanReadRelationshipTargets(fields: readonly CompiledField[], models: readonly CompiledModel[], grants: readonly string[]): boolean {
  const targets = new Set<string>()
  const collect = (field: CompiledField) => {
    if (field.type === 'relationship' && field.relationTo) targets.add(field.relationTo)
    for (const child of field.fields ?? []) collect(child)
    for (const block of field.blocks ?? []) for (const child of block.fields) collect(child)
  }
  fields.forEach(collect)
  return [...targets].every(id => {
    const target = models.find(candidate => candidate.id === id)
    const segment = permissionSegment(id)
    const modelRead = target?.upload
      ? grants.includes('media:read') && grants.includes(`model.${segment}:read`)
      : grants.includes('documents:read') || grants.includes(`model.${segment}:read`)
    return Boolean(target && !target.singleton && !target.hierarchy && target.fields.every(isRoleSupportedField) && modelRead &&
      roleHasEveryFieldGrant(id, target.fields, grants, 'read'))
  })
}

function roleReadableFields(modelId: string, fields: readonly CompiledField[], grants: readonly string[]): string[] {
  return fields.filter(field => hasAnyRoleRead(modelId, field, grants)).map(field => field.name)
}

function roleReadPermission(modelId: string, path: string, grants: readonly string[], blockId?: string): boolean {
  const fieldPath = blockId ? `${blockId}.${path}` : path
  const permission = `field.${permissionSegment(modelId)}.${permissionSegment(fieldPath)}:read`
  return grants.includes(permission)
}

function hasAnyRoleRead(modelId: string, field: CompiledField, grants: readonly string[], path = field.name, blockId?: string): boolean {
  if (!roleReadPermission(modelId, path, grants, blockId)) return false
  if (field.type === 'group' || field.type === 'array') {
    return (field.fields ?? []).some(child => hasAnyRoleRead(modelId, child, grants, `${path}.${child.name}`, blockId))
  }
  if (field.type === 'blocks') {
    return (field.blocks ?? []).some(block => block.fields.some(child => hasAnyRoleRead(modelId, child, grants, `${path}.${child.name}`, block.id)))
  }
  return true
}

export function isRoleQueryablePath(modelId: string, fields: readonly CompiledField[], path: string, grants: readonly string[]): boolean {
  const segments = path.split('.')
  let candidates = fields
  let prefix = ''
  for (const [index, segment] of segments.entries()) {
    const field = candidates.find(candidate => candidate.name === segment)
    if (!field) return false
    prefix = prefix ? `${prefix}.${segment}` : segment
    if (!roleReadPermission(modelId, prefix, grants)) return false
    if (index === segments.length - 1) return roleScalarTypes.has(field.type)
    if (field.type !== 'group') return false
    candidates = field.fields ?? []
  }
  return false
}

function* whereFieldNames(where: Where): Generator<string> {
  for (const [key, value] of Object.entries(where)) {
    if ((key === 'and' || key === 'or') && Array.isArray(value)) {
      for (const child of value) if (isRecord(child)) yield* whereFieldNames(child as Where)
    } else yield key
  }
}

export function projectRoleDocument<T extends Readonly<Record<string, JsonValue>>>(modelId: string, document: T, fields: readonly CompiledField[], grants: readonly string[]): T {
  const projection = Object.create(null) as Record<string, JsonValue>
  for (const key of ['id', 'createdAt', 'updatedAt', 'locale', 'localeId', 'version', 'status']) {
    const value = document[key]
    if (value !== undefined) projection[key] = value
  }
  for (const field of fields) {
    const value = document[field.name]
    if (value === undefined) continue
    const projected = projectRoleField(field, value, grants, field.name, undefined, modelId)
    if (projected !== undefined) projection[field.name] = projected
  }
  return projection as T
}

function projectRoleField(field: CompiledField, value: unknown, grants: readonly string[], path: string, blockId: string | undefined, modelId: string): JsonValue | undefined {
  if (!roleReadPermission(modelId, path, grants, blockId)) return undefined
  if (field.type === 'group') {
    if (!isRecord(value)) return undefined
    const nested = Object.create(null) as Record<string, JsonValue>
    for (const child of field.fields ?? []) {
      const childValue = value[child.name]
      if (childValue === undefined) continue
      const projected = projectRoleField(child, childValue, grants, `${path}.${child.name}`, blockId, modelId)
      if (projected !== undefined) nested[child.name] = projected
    }
    return Object.keys(nested).length ? nested : undefined
  }
  if (field.type === 'array') {
    if (!Array.isArray(value)) return undefined
    return value.flatMap(item => {
      if (!isRecord(item)) return []
      const row = Object.create(null) as Record<string, JsonValue>
      if (typeof item.id === 'string') row.id = item.id
      for (const child of field.fields ?? []) {
        const childValue = item[child.name]
        if (childValue === undefined) continue
        const projected = projectRoleField(child, childValue, grants, `${path}.${child.name}`, blockId, modelId)
        if (projected !== undefined) row[child.name] = projected
      }
      return Object.keys(row).length ? [row] : []
    })
  }
  if (field.type === 'blocks') {
    if (!Array.isArray(value)) return undefined
    return value.flatMap(item => {
      if (!isRecord(item) || typeof item.type !== 'string') return []
      const block = field.blocks?.find(candidate => candidate.id === item.type)
      if (!block) return []
      const instance = Object.create(null) as Record<string, JsonValue>
      if (typeof item.id === 'string') instance.id = item.id
      instance.type = item.type
      let included = false
      for (const child of block.fields) {
        const childValue = item[child.name]
        if (childValue === undefined) continue
        const projected = projectRoleField(child, childValue, grants, `${path}.${child.name}`, block.id, modelId)
        if (projected !== undefined) { instance[child.name] = projected; included = true }
      }
      return included ? [instance] : []
    })
  }
  return value as JsonValue
}

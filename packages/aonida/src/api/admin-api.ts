import { shareLanding } from '../presentation/share.js'
import { isNotificationTransport } from '@aonida/modules/browser'
import { collectCommittedModels } from 'aonida/execution/transaction'
import { matchGlossary } from '@aonida/modules/localization'
import { optionField, requestedOptions } from './field-options.js'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { documentValidator, matchesRevision } from './document-validator.js'
import {
  createManagementPolicy,
  isRoleQueryablePath, permissionSegment, actorFieldPermissions, projectRoleWorkspace, projectRoleDocument,
  canReadOrganizerScope, canOrganize, roleFieldScope, roleReadableFields, roleReadPermission, whereFieldNames,
  authorizeDiscussion, changePresetLibrary, collectionChanges, createInboxOperations, discussion,
  canReadCommentAnchor, listEditorialCalendar, PresetError, swapAdjacentDraftRanks, trashWithReceipt,
  canReadEditorialDocument,
} from 'aonida/internal'
import type { CommentAccess } from 'aonida/internal'
import { normalizePagination, pageMetadata } from 'aonida/internal'
import type { Pagination } from '@aonida/sdk/contracts'
export { isRoleQueryablePath, projectRoleDocument, secretFieldPermissions } from 'aonida/internal'
import { parseMediaFilterExpression } from '@aonida/modules/browser'
import { collectionFilterWhere, filterExpressionLimit, filterGroups, parseFilterExpression, statusFilterWhere } from 'aonida/contracts/dashboard'
import type { FilterExpression } from 'aonida/contracts/dashboard'
import { protectedMedia } from './protected-media.js'
import { createHash, timingSafeEqual } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { inspectHealthPage, healthCategory } from 'aonida/internal'
import { inspectReferences } from '@aonida/modules/content'
import { importExportAuthorization } from '@aonida/modules/content-transfer'
import { attemptLimiter, ProvisioningError } from '@aonida/modules/auth'
import type { AdminAuthentication } from '@aonida/modules/auth'
import type { RunAppRequest } from './execution.js'
import { authorizeHumanPermissions, fieldPermissionId } from 'aonida/internal'
import { authorizeRoleFieldWrite, roleHasEveryFieldGrant } from 'aonida/internal'
import type { HumanActor } from 'aonida/internal'
import { effectiveModelLocales, modelLocalePolicy, publicQuerySchema } from 'aonida/internal'
import { matchManagementOperation } from 'aonida/contracts/management'
import { managementOpenApi } from './management-openapi.js'
import type { ManagementAccessAssignableTeamRolesResponse, ManagementAccessBulkChangeResponse, ManagementAccessRoleTeamsResponse, ManagementAccessTeamCandidatesResponse, ManagementAccessTeamDeleteResponse, ManagementAccessTeamListResponse, ManagementAccessTeamMembersChangeResponse, ManagementAccessTeamMembersResponse, ManagementAccessTeamResponse, ManagementAccessTeamRolesChangeResponse, ManagementAccessTeamRolesResponse, ManagementAccessUserTeamsChangeResponse, ManagementApplicationListResponse, ManagementCollectionChangeResponse, ManagementConfigurationApplyResponse, ManagementConfigurationPlanResponse, ManagementConfigurationResponse, ManagementContentReleaseResponse, ManagementContentReleasesResponse, ManagementCredentialCreateInput, ManagementCredentialCreateResponse, ManagementCredentialListResponse, ManagementCredentialRevokeResponse, ManagementCredentialRotateResponse, ManagementCredentialUpdateResponse, ManagementDiagnosticsResponse, ManagementDocumentCreateInput, ManagementDocumentDependenciesResponse, ManagementDocumentImpactResponse, ManagementDocumentLifecycleInput, ManagementDocumentLifecycleResponse, ManagementDocumentListItem, ManagementDocumentListResponse, ManagementDocumentLocalizationResponse, ManagementDocumentMutationResponse, ManagementDocumentMutationResult, ManagementDocumentQualityResponse, ManagementDocumentResponse, ManagementDocumentTrashResponse, ManagementDocumentUpdateInput, ManagementInputName, ManagementJobResponse, ManagementLocaleDeleteResponse, ManagementLocaleResponse, ManagementLocaleVariantDeleteResponse, ManagementLocalesResponse, ManagementMediaDeleteResponse, ManagementMediaListResponse, ManagementMediaMetadataResponse, ManagementMediaRenditionResponse, ManagementMediaRenditionsResponse, ManagementMediaRetirementResponse, ManagementMediaRetirementRevalidationResponse, ManagementMediaRetirementConfirmationResponse, ManagementMediaUpdateResponse, ManagementMediaUploadResponse, ManagementMediaUsageResponse, ManagementModelListResponse, ManagementModelLocalePolicyResponse, ManagementModelResponse, ManagementOutboxFailuresResponse, ManagementOutboxRetryResponse, ManagementOutboxStatusResponse, ManagementPublicationScheduleResponse, ManagementPublicationSchedulesResponse, ManagementPublishAllResponse, ManagementTranslationResponse, ManagementTranslationStatusResponse, ManagementTrashResponse, ManagementTrashRestoreResponse } from './management.js'
import { managementLocale, routingMediaType, managementLocalesResponse, managementModelSchema, managementModelSummaries, managementProjectResponse, validateManagementInput } from './management.js'
import { mediaKinds, mediaSorts } from '@aonida/modules/media'
import type { MediaCatalogQuery, MediaKind, MediaSort } from '@aonida/modules/media'
import { createImageThumbnail } from '@aonida/modules/media/image-processing'
import { Hono } from 'hono'
import { isOperationError } from 'aonida/errors'
import { OperationError, canonicalLocaleCode, diffContent, isDocumentId, localeFlagUrl, resolveDashboardI18n, resolveDashboardText, diagnosticCheck } from 'aonida/internal'
import type { ContentLocaleInput, ImpactInput, CompiledField, CompiledModel, CompiledSchema, JsonValue, LocalDocument, AppServices, TranslationFilter, Where } from 'aonida/internal'
import type { DashboardBootstrap, DashboardField, DashboardModel, DashboardSearchReference, HierarchyPlacement, HierarchySnapshot } from 'aonida/contracts/dashboard'
import { isNumericCollectionField, isTableIdentity, layoutScopePattern, parseLayoutPreference, parseTablePerspectives, readNumericCollectionFilter } from 'aonida/contracts/dashboard'
import type { LayoutPreference } from 'aonida/contracts/dashboard'
import { issue as issuePresentation, keys as presentationKeys, verifyCheck } from '../presentation/protocol.js'
import { PresentationLedger } from '../presentation/ledger.js'
import { editorialFeedDefaultLimit, editorialFeedMaxLimit, editorialFeedModes } from 'aonida/database'
import type { EditorialFeedGrant, ModelLocalePolicy } from 'aonida/database'


export { authorizeRoleFieldWrite }

class PayloadTooLargeError extends Error {}



// One server-generated id per request. A caller-supplied X-Request-Id is never trusted as an identity.
const requests = new AsyncLocalStorage<{ id: string; logger: AppServices['logger'] }>()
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

export function createAdminAPI(runtime: AppServices, options: { readonly origin?: string; readonly apiPath?: string; readonly production?: boolean; readonly allowLocalMutations?: boolean; readonly allowLocalSearch?: boolean; readonly allowLocalEditorialFeed?: boolean; readonly allowQueryPlayground?: boolean; readonly authentication: AdminAuthentication; readonly runRequest: RunAppRequest; readonly execute?: (name: string, input: unknown, options: { idempotencyKey?: string }) => Promise<unknown>; readonly comments?: (request: Request, actor: HumanActor) => CommentAccess | undefined | Promise<CommentAccess | undefined> }): Hono {
  const app = new Hono()
  let activeTransfers = 0
  const maxConcurrentTransfers = 2
  type TransferAPI = NonNullable<typeof runtime.importExport>
  type Review = NonNullable<Parameters<TransferAPI['importFile']>[0]['review']>
  const reviews = new Map<string, { actor: string; expires: number; review: Review }>()
  const presentationLedger = new PresentationLedger()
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
  const setupDisabled = production || process.env.NODE_ENV === 'production'
  const setupToken = setupDisabled ? undefined : process.env.AONIDA_SETUP_TOKEN ?? process.env.DASHBOARD_SETUP_TOKEN
  const localSetup = !setupDisabled && options.production === false && options.allowLocalMutations === true &&
    process.env.AONIDA_PLAYGROUND_SETUP === '1' && setupToken === undefined &&
    originPolicy?.protocol === 'http:' && originPolicy.hostname === '127.0.0.1'
  const setupPeer = (context: { env: unknown; req: { raw: Request } }) => (context.env as { requestIP?: (request: Request) => { address: string } | null } | undefined)?.requestIP?.(context.req.raw)?.address
  if (setupToken !== undefined && !/^[A-Za-z0-9_-]{43,}$/.test(setupToken)) {
    throw new Error('AONIDA_SETUP_TOKEN must be an operator-provisioned base64url credential containing at least 32 random bytes.')
  }
  const authentication = options.authentication
  const currentActor = () => runtime.execution.current()?.actor
  async function commentAccess(request: Request, model: string, stage: 'draft' | 'published') {
    const actor = currentActor()
    const compiled = runtime.schema.models.find(candidate => candidate.id === model)
    return actor?.type === 'user' && compiled
      ? authorizeDiscussion(actor, compiled, stage, await options.comments?.(request, actor)) : undefined
  }

  async function authorizeCommentMapping(request: Request, model: string, id: string) {
    const access = await commentAccess(request, model, 'draft')
    const subject = { model, id, stage: 'draft' } as const
    const canRead = await access?.allows(subject, 'read', { scope: 'document' })
    return (anchor: Parameters<NonNullable<typeof access>['allows']>[2]) =>
      canRead ? access?.allows(subject, 'read', anchor) ?? false : false
  }

  function partialReader(id: string) {
    const actor = currentActor()
    if (actor?.type !== 'user' || actor.superAdmin) return
    const model = runtime.schema.models.find(item => item.id === id)!
    const grants = roleFieldScope(model, runtime.schema.models, actor.permissions)
    if (roleHasEveryFieldGrant(id, model.fields, grants, 'read')) return
    return {
      workspace: (value: Parameters<typeof projectRoleWorkspace>[1]) => projectRoleWorkspace(model, value, grants),
      project: (document: LocalDocument) => projectRoleDocument(id, document, model.fields, grants),
      queryable: (path: string) => ['id', 'createdAt', 'updatedAt'].includes(path) ||
        isRoleQueryablePath(id, model.fields, path, grants),
    }
  }
  const dashboardContext = {
    source: 'studio' as const,
    get actor() { return activeDashboardContext(runtime).actor },
    get authorization() { return activeDashboardContext(runtime).authorization },
  }
  const recordCapabilities = async (model: string, id: string, locale: string | undefined, stage: 'draft' | 'published', trashed = false) => {
    const compiled = runtime.schema.models.find(candidate => candidate.id === model)
    const actor = currentActor()
    const restricted = actor && actor.type !== 'user' && compiled
      ? managementPolicy.restrictedRecordCapabilities(actor, compiled, locale) : undefined
    const grants = actor?.type === 'user' && !actor.superAdmin && compiled
      ? roleFieldScope(compiled, runtime.schema.models, actor.permissions) : undefined
    const can = async (operation: 'update' | 'delete' | 'restore' | 'publish' | 'unpublish'): Promise<boolean> => {
      if (trashed && operation !== 'restore') return false
      if ((operation === 'publish' || operation === 'unpublish') && !compiled?.publishing) return false
      if (restricted && !restricted[operation]) return false
      if (grants && compiled) {
        const resource = 'model.' + permissionSegment(model)
        if (operation === 'update') {
          if (compiled.upload ? !grants.includes('media:write') || !grants.includes(resource + ':update')
            : !grants.includes('documents:write') && !grants.includes(resource + ':update')) return false
          // Groups support partial patches. Arrays and blocks replace their full contents.
          const editable = (field: CompiledField, parent = ''): boolean => {
            const path = parent ? parent + '.' + field.name : field.name
            if (field.type === 'group') return roleReadPermission(model, path, grants) &&
              grants.includes(fieldPermissionId(model, path, 'write')) && Boolean(field.fields?.some(child => editable(child, path)))
            return roleHasEveryFieldGrant(model, [field], grants, 'read', parent) &&
              roleHasEveryFieldGrant(model, [field], grants, 'write', parent)
          }
          if (!compiled.fields.some(field => editable(field))) return false
        } else {
          const action = operation === 'restore' ? 'update' : operation
          const permission = operation === 'delete' || operation === 'restore' ? 'trash:write' : 'publication:' + operation
          if (!grants.includes(resource + ':' + action) || !grants.includes(permission)) return false
          if (!roleHasEveryFieldGrant(model, compiled.fields, grants, 'read') ||
              operation !== 'unpublish' && !roleHasEveryFieldGrant(model, compiled.fields, grants, 'write')) return false
        }
      }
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
  function canonicalCredentialInput(input: ManagementCredentialCreateInput): ManagementCredentialCreateInput {
    const scope = (value: '*' | readonly string[]) => {
      if (value === '*') return value
      const locales = value.map(canonicalLocaleCode)
      if (new Set(locales).size !== locales.length) throw new OperationError('INVALID_OPERATION', 'Choose each credential locale only once.')
      return locales
    }
    return { ...input, locales: scope(input.locales),
      ...(input.contentGrants ? { contentGrants: input.contentGrants.map(grant => ({ ...grant, locales: scope(grant.locales) })) } : {}) }
  }
  const validateContentKeyGrants = async (kind: 'secret' | 'publishable', input: { models: '*' | readonly string[]; locales: '*' | readonly string[]; contentGrants?: readonly import('aonida/internal').PublishableModelGrant[]; fieldGrants?: readonly import('aonida/internal').SecretFieldGrant[] }, requireSecretFields = false) => {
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
  const canSearchDashboard = (actor = currentActor()) => {
    return options.allowLocalSearch !== false && actor?.type === 'user' && (actor.superAdmin || actor.permissions.includes('documents:read'))
  }
  const editorialFeed = !production && options.allowLocalEditorialFeed === true
    ? runtime.database?.editorialFeed : undefined

  const presetStore = !production && options.allowLocalMutations && options.allowQueryPlayground
    ? runtime.database?.queryPresets : undefined
  const installation = presetStore?.installation().catch(() => undefined)
  const dashboardI18n = resolveDashboardI18n(runtime.config.dashboard?.i18n, runtime.modules.ordered)
  const models = new Map(runtime.schema.models.map(model => [model.id, projectModel(model, runtime.schema.models)]))
  app.use('/api/admin/*', async (context, next) => {
    const host = context.req.header('host') ?? ''
    if (!acceptHost(host)) return errorResponse(context, 403, 'HOST_REJECTED', 'The request Host does not match the application origin.')
    const origin = context.req.header('origin')
    if (context.req.method !== 'GET' && context.req.method !== 'HEAD') {
      const path = new URL(context.req.url).pathname
      const setupRequest = path === '/api/admin/setup' || path === '/api/admin/setup/administrator'
      if (setupRequest && setupDisabled) return context.notFound()
      const authorizedSetup = setupRequest && ((localSetup && setupPeer(context) === '127.0.0.1') ||
        (setupToken !== undefined && hasSetupCredential(context.req.raw, setupToken)))
      if (setupRequest && !authorizedSetup) return errorResponse(context, 403, 'SETUP_AUTHORITY_REQUIRED', 'Project initialization requires the operator-provisioned setup credential.')
      const readOnlyPlanning = path === '/api/admin/management/v1/configuration/plan'
      const jobAdministration = /^\/api\/admin\/management\/v1\/(?:jobs\/[^/]+\/(?:cancel|retry)|content-transfer\/jobs\/[^/]+\/cancel|schedules(?:\/[^/]+(?:\/active)?)?)$/.test(path)
      // Layout preferences are personal Dashboard settings, not content, so they stay editable on a read-only installation.
      const layoutPreference = path.startsWith('/api/admin/layouts/')
      const tablePerspective = path.startsWith('/api/admin/perspectives/') || path === '/api/admin/notifications/read-state' || path === '/api/admin/notification-preferences'
      if (!authorizedSetup && !readOnlyPlanning && !layoutPreference && !jobAdministration && !tablePerspective && !options.allowLocalMutations) return errorResponse(context, 403, 'MUTATIONS_DISABLED', 'Dashboard content mutations are disabled for this installation.')
      if (authorizedSetup && path === '/api/admin/setup' && (await runtime.project.get()).initialized) return errorResponse(context, 409, 'PROJECT_ALREADY_INITIALIZED', 'This project is already initialized. The setup credential can no longer be used.')
      if (!origin) return errorResponse(context, 403, 'ORIGIN_REQUIRED', 'Mutation requests require a same-origin Origin header.')
      const fetchSite = context.req.header('sec-fetch-site')
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return errorResponse(context, 403, 'ORIGIN_REJECTED', 'Cross-origin mutation requests are not accepted.')
      const uploadRequest = context.req.method === 'PUT' && /\/media\/upload-intents\/[^/]+\/[^/]+\/parts\/\d+$/.test(path) || context.req.method === 'POST' && (path === '/api/admin/account/avatar' || /\/models\/[^/]+\/assets$/.test(path) || /\/management\/v1\/media\/[^/]+\/upload$/.test(path) || /\/management\/v1\/media\/[^/]+\/[^/]+\/renditions$/.test(path) || /\/management\/v1\/models\/[^/]+\/content-transfer\/(inspect|validate|import|import-job)$/.test(path))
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
  // (which answers only with what a signed-out browser needs) and the development setup routes. A missing session is
  // 401, a valid session without an administrator grant is 403. Loopback, Origin and DASHBOARD_LOCAL_MUTATIONS above
  // only restrict further; none of them grants identity.
  const publicAdminPaths = new Set(['/api/admin/bootstrap', '/api/admin/setup', '/api/admin/setup/administrator'])
  const managementPolicy = createManagementPolicy(runtime, readBoundedJson, parseWhereParameter,
    async id => (await runtime.publicationSchedules.get(requireJobId(id)))?.model)
  // Authorization gate. Everything under /api/admin requires a trusted actor: a signed-in administrator, or a machine
  // credential with explicit permissions. Only the bootstrap (a signed-out browser receives just the sign-in state) and the
  // development setup routes are open. Status mapping: 401 no valid credential (or an ambiguous session-plus-key),
  // 403 valid but not permitted, 429 key rate limit. Loopback, Origin and DASHBOARD_LOCAL_MUTATIONS above only restrict
  // further; none of them grants identity or authority.
  app.use('/api/admin/*', async (context, next) => {
    if (publicAdminPaths.has(new URL(context.req.url).pathname)) return next()
    let resolved = await authentication.actor(context.req.raw)
    const requestUrl = new URL(context.req.raw.url)
    // This exact POST is authorized by the registered Operation inside the authenticated request scope.
    const business = context.req.method === 'POST' && /^\/api\/admin\/management\/v1\/operations\/[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(requestUrl.pathname)
    const teamRequest = context.req.method === 'GET' && requestUrl.pathname === '/api/admin/account/team-activity'
    const avatarRequest = requestUrl.pathname === '/api/admin/account/avatar' || /^\/api\/admin\/account\/avatar\/[^/]+$/.test(requestUrl.pathname)
    const ownNotifications = context.req.method === 'GET' && (/^\/api\/admin\/notifications(?:\/[a-z0-9-]+)?$/.test(requestUrl.pathname) || requestUrl.pathname === '/api/admin/notification-preferences') ||
      context.req.method === 'POST' && requestUrl.pathname === '/api/admin/notifications/read-state' ||
      context.req.method === 'PUT' && requestUrl.pathname === '/api/admin/notification-preferences'
    const personalTablePreference = /^(GET|PUT)$/.test(context.req.method) && /^\/api\/admin\/perspectives\/[^/]+$/.test(requestUrl.pathname)
    const commentRequest = /^(GET|POST)$/.test(context.req.method) && /^\/api\/admin\/models\/[^/]+\/documents\/[^/]+\/comments$/.test(requestUrl.pathname)
    const paletteRequest = context.req.method === 'GET' && requestUrl.pathname === '/api/admin/search'
    const fieldOptionsRequest = context.req.method === 'POST' && /^\/api\/admin\/models\/[^/]+\/field-options$/.test(requestUrl.pathname)
    const presenceRequest = /^(GET|POST|DELETE)$/.test(context.req.method) && /^\/api\/admin\/models\/[^/]+\/documents\/[^/]+\/(?:presence|coordination)$/.test(requestUrl.pathname)
    const presentationRequest = context.req.method === 'POST' && requestUrl.pathname === '/api/admin/presentation'
    if (resolved.status === 'forbidden' && !context.req.raw.headers.has('x-api-key') &&
      (personalTablePreference || teamRequest || avatarRequest || ownNotifications || commentRequest || presenceRequest || presentationRequest || paletteRequest || requestUrl.pathname.startsWith('/api/admin/management/v1/') || requestUrl.pathname.startsWith('/api/admin/models/') ||
        requestUrl.pathname.startsWith('/api/admin/media/') || requestUrl.pathname === '/api/admin/media' || requestUrl.pathname === '/api/admin/trash') && authentication.sessionIdentity) {
      const roleResolution = authentication.roleActor
        ? authentication.roleActor(context.req.raw)
        : authentication.sessionIdentity(context.req.raw).then(async identity => {
          if (identity.status !== 'ok') return identity
          const effective = await runtime.accessManagement.resolveUser(identity.user.id)
          return effective?.status === 'active' ? { status: 'ok' as const, actor: Object.freeze({
            type: 'user' as const, id: `user:${identity.user.id}`, name: identity.user.name, email: identity.user.email,
            superAdmin: effective.superAdmin, permissions: Object.freeze([...effective.permissions]), roles: Object.freeze(effective.roles.map(role => role.id)),
          }), setCookies: identity.setCookies } : { status: 'forbidden' as const }
        })
      const sessionActor = await roleResolution
      if (sessionActor.status === 'ok' && !sessionActor.actor.superAdmin) {
          const roleActor = sessionActor.actor
          let rolePath = requestUrl.pathname.replace('/api/admin/models/', '/api/admin/management/v1/models/')
            .replace(/\/documents\/([^/]+)\/translations$/, '/documents/$1/localization')
            .replace(/\/documents\/([^/]+)\/(?:activity|comparison)$/, '/documents/$1/revisions/role-check')
            .replace(/\/documents\/([^/]+)\/restore-trash$/, '/documents/$1/trash/restore')
          if (context.req.method === 'GET') rolePath = rolePath.replace(/(\/documents\/[^/]+)\/release-preview$/, '$1')
          if (context.req.method === 'GET') rolePath = rolePath.replace(/(\/documents\/[^/]+)\/glossary$/, '$1')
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
            params.set('model', assetCollection[1]!)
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
          const decision = business || personalTablePreference || teamRequest || avatarRequest || ownNotifications || commentRequest || presenceRequest || presentationRequest || fieldOptionsRequest || paletteRequest ? { allowed: true as const } : await managementPolicy.authorizeRoleManagement(roleContext.req.raw, roleContext.req.method, roleActor)
          if (!decision.allowed) return errorResponse(context, 403, 'FORBIDDEN', decision.reason)
          resolved = { status: 'ok', actor: roleActor, setCookies: sessionActor.setCookies }
      }
    }
    if (resolved.status === 'unauthenticated') return errorResponse(context, 401, 'UNAUTHENTICATED', 'Sign in, or send a valid x-api-key credential.')
    if (resolved.status === 'ambiguous') return errorResponse(context, 401, 'AMBIGUOUS_CREDENTIALS', 'Send either a session cookie or an x-api-key credential, not both.')
    if (resolved.status === 'rate-limited') return errorResponse(context, 429, 'RATE_LIMITED', 'The credential exceeded its rate limit.')
    if (resolved.status === 'forbidden') return errorResponse(context, 403, 'FORBIDDEN', 'This account is not authorized to manage the application.')
    if (resolved.status === 'unavailable') return errorResponse(context, 503, 'AUTHENTICATION_UNAVAILABLE', 'Authentication is unavailable. Check that the authentication migrations have been applied.')
    if (business && resolved.actor.type !== 'user' && (resolved.actor.type !== 'machine' || resolved.actor.kind !== 'secret'))
      return errorResponse(context, 403, 'FORBIDDEN', 'This credential cannot execute business operations.')
    if (!business && resolved.actor.type !== 'user' && !presentationRequest) {
      const decision = await managementPolicy.authorizeRestricted(context.req.raw, context.req.method, resolved.actor)
      if (!decision.allowed) return errorResponse(context, 403, 'FORBIDDEN', decision.reason)
    }
    await options.runRequest(resolved.actor, 'studio', () => next(), requests.getStore()?.id, context.req.raw)
    for (const cookie of resolved.setCookies) context.header('Set-Cookie', cookie, { append: true })
  })

  // Aonida owns /api/auth. Only an allow-list of its routes is reachable (see authentication.ts).
  app.all('/api/auth/*', async context => {
    const host = context.req.header('host') ?? ''
    if (!acceptHost(host)) return errorResponse(context, 403, 'HOST_REJECTED', 'The request Host does not match the application origin.')
    const server = context.env as { requestIP?: (request: Request) => { address: string } | null } | undefined
    return authentication.handle(context.req.raw, server?.requestIP?.(context.req.raw)?.address)
  })

  const provisioningFailure = (context: Parameters<typeof errorResponse>[0], error: unknown) => {
    if (!(error instanceof ProvisioningError)) return handleError(context, error)
    return error.code === 'INVALID' ? errorResponse(context, 400, 'INVALID_OPERATION', error.message)
      : error.code === 'UNAVAILABLE' ? errorResponse(context, 503, 'AUTHENTICATION_UNAVAILABLE', error.message)
      : errorResponse(context, 409, error.code === 'ALREADY_PROVISIONED' ? 'ADMINISTRATOR_EXISTS' : 'SETUP_BUSY', error.message)
  }

  // Invitation tokens are the only public account-establishment path. The ordinary sign-up HTTP endpoint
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
    } catch (error) { return provisioningFailure(context, error) }
  })

  const privateStorage = runtime.config.providers?.storage?.private
  const avatars = privateStorage?.durable === true && privateStorage.capabilities.publiclyReadable === false ? privateStorage : undefined

  if (runtime.config.presentation) {
    const frontend = runtime.config.presentation.url
    app.get('/api/presentation/share', () => shareLanding(frontend))
    app.post('/api/admin/presentation', async context => {
      context.header('Cache-Control', 'private, no-store')
      const config = runtime.config.presentation
      const actor = currentActor()
      if (!config || !actor || actor.type !== 'user') return errorResponse(context, 403, 'FORBIDDEN', 'Presentation requires an authenticated human.')
      if (!presentationLedger.allow(actor.id)) return errorResponse(context, 429, 'RATE_LIMITED', 'Presentation issuance is temporarily rate limited.')
      const parsedBody: unknown = await readBoundedJson(context.req.raw, 16_384)
      if (!isRecord(parsedBody) || typeof parsedBody.action !== 'string') return errorResponse(context, 400, 'INVALID_INPUT', 'Invalid Presentation request.')
      let body: Record<string, unknown> = parsedBody
      const secrets = presentationKeys(config.secret)
      const permission = (name: string) => actor.superAdmin || actor.permissions.includes(name)
      if (body.action === 'member') {
        if (!permission('presentation:use') || typeof body.release !== 'string' ||
          typeof body.documentId !== 'string' || typeof body.model !== 'string' || typeof body.locale !== 'string' ||
          !runtime.schema.models.some(model => model.id === body.model && model.presentation))
          return errorResponse(context, 403, 'FORBIDDEN', 'Presentation member unavailable.')
        try {
          const release = requireJobId(body.release)
          const member = await runtime.readDocuments(async (_api, db) =>
            (await db.previewCampaign?.(release))?.find(item => item.model === body.model &&
              item.documentId === body.documentId && item.locale === body.locale))
          if (!member) return context.json({ member: null })
          const result = await runtime.contentReleases.campaign(release, { action: 'read', memberId: member.id }, humanIssuer())
          return context.json({ member: result.member })
        } catch (error) { return handleError(context, error) }
      }
      if (body.action === 'site') {
        if (!permission('presentation:use')) return errorResponse(context, 403, 'FORBIDDEN', 'Presentation permission is required.')
        const current = runtime.execution.current()
        if (!current) return errorResponse(context, 403, 'FORBIDDEN', 'Presentation requires an active authenticated request.')
        const project = await runtime.project.get()
        const locale = project.defaultLocale ?? project.locales[0]?.code
        if (!locale) return errorResponse(context, 503, 'CONFIGURATION_UNAVAILABLE', 'No default locale is configured.')
        let selected: { model: string; documentId: string } | undefined
        for (const candidate of runtime.schema.models) {
          if (candidate.presentation !== true || !authorizeHumanPermissions(actor, ['documents:read', `model.${permissionSegment(candidate.id)}:read`]).allowed) continue
          const document = await runtime.api.findOne({ model: candidate.id,
            ...(candidate.localization !== 'none' && { locale }), ...(candidate.publishing && { stage: 'draft' }), context: current.context })
          if (document) { selected = { model: candidate.id, documentId: document.id }; break }
        }
        if (!selected) return errorResponse(context, 404, 'NOT_FOUND', 'No accessible Presentation document is available.')
        body = { ...body, action: 'issue', ...selected, locale, mode: body.mode ?? 'live', perspective: body.perspective ?? 'draft' }
      }
      if (body.action === 'resolve') {
        if (!permission('presentation:use') || typeof body.model !== 'string' || typeof body.locale !== 'string' ||
          !isRecord(body.params) || Object.entries(body.params).length === 0 || Object.entries(body.params).length > 16)
          return errorResponse(context, 400, 'INVALID_INPUT', 'Invalid Presentation navigation request.')
        const model = runtime.schema.models.find(item => item.id === body.model && item.presentation === true)
        if (!model || !authorizeHumanPermissions(actor, ['documents:read', `model.${permissionSegment(model.id)}:read`]).allowed)
          return errorResponse(context, 403, 'FORBIDDEN', 'Presentation document read permission is required.')
        const project = await runtime.project.get()
        if (!project.locales.some(locale => locale.code === body.locale))
          return errorResponse(context, 400, 'INVALID_INPUT', 'Presentation locale is not registered.')
        const conditions: Record<string, { eq: string }> = Object.create(null)
        for (const [fieldName, value] of Object.entries(body.params)) {
          const field = model.fields.find(candidate => candidate.name === fieldName && candidate.type === 'text' && !candidate.encrypted && !candidate.sensitive)
          if (!field || typeof value !== 'string' || value.length > 2048 ||
            !authorizeHumanPermissions(actor, [fieldPermissionId(model.id, fieldName, 'read')]).allowed)
            return errorResponse(context, 400, 'INVALID_INPUT', 'Presentation navigation parameters must match readable text fields.')
          conditions[fieldName] = { eq: value }
        }
        const current = runtime.execution.current()
        if (!current) return errorResponse(context, 403, 'FORBIDDEN', 'Presentation requires an active authenticated request.')
        const document = await runtime.api.findOne({ model: model.id, locale: body.locale, stage: 'draft',
          where: conditions, context: current.context })
        return document ? context.json({ documentId: document.id })
          : errorResponse(context, 404, 'NOT_FOUND', 'No accessible Presentation document matches this route.')
      }
      if (body.action === 'list') {
        if (!permission('presentation:share')) return errorResponse(context, 403, 'FORBIDDEN', 'Presentation share permission is required.')
        return context.json({ shares: presentationLedger.list(actor.id) })
      }
      if (body.action === 'revoke') {
        if (!permission('presentation:share') || typeof body.jti !== 'string' || !presentationLedger.revoke(body.jti, actor.id))
          return errorResponse(context, 404, 'NOT_FOUND', 'Share link not found.')
        return context.json({ ok: true })
      }
      if (body.action !== 'issue' || typeof body.model !== 'string' || typeof body.documentId !== 'string' ||
        typeof body.locale !== 'string' || !['live', 'share', 'published'].includes(String(body.mode)))
        return errorResponse(context, 400, 'INVALID_INPUT', 'Invalid Presentation request.')
      const mode = body.mode as 'live' | 'share' | 'published'
      const model = runtime.schema.models.find(item => item.id === body.model)
      if (!model || model.presentation !== true) return errorResponse(context, 404, 'NOT_FOUND', 'Presentation is not enabled for this model.')
      if (!permission('presentation:use') || mode === 'share' && !permission('presentation:share'))
        return errorResponse(context, 403, 'FORBIDDEN', 'Presentation permission is required.')
      const project = await runtime.project.get()
      if (!project.locales.some(locale => locale.code === body.locale))
        return errorResponse(context, 400, 'INVALID_INPUT', 'Presentation locale is not registered.')
      if (!authorizeHumanPermissions(actor, ['documents:read', 'model.' + permissionSegment(model.id) + ':read']).allowed)
        return errorResponse(context, 403, 'FORBIDDEN', 'Document read permission is required.')
      const execution = runtime.execution.current()
      if (!execution) return errorResponse(context, 403, 'FORBIDDEN', 'Presentation requires an active authenticated request.')
      const document = await runtime.api.findById({ model: model.id, id: body.documentId,
        ...(model.localization !== 'none' && { locale: body.locale }),
        ...(model.publishing && { stage: mode === 'published' ? 'published' : 'draft' }), context: execution.context })
      if (!document) return errorResponse(context, 404, 'NOT_FOUND', 'Presentation document not found.')
      const params: Record<string, string> = {}
      let parameterCount = 0
      for (const field of model.fields) {
        if (field.encrypted || field.sensitive || (field.type !== 'text' && field.type !== 'relationship') ||
          !authorizeHumanPermissions(actor, [fieldPermissionId(model.id, field.name, 'read')]).allowed) continue
        if (++parameterCount > 32) break
        if (field.type === 'text') {
          const value = document[field.name]
          if (typeof value === 'string' && value.length <= 2048) params[field.name] = value
          continue
        }
        const targetId = document[field.name]
        const target = typeof targetId === 'string' && field.relationTo
          ? runtime.schema.models.find(candidate => candidate.id === field.relationTo) : undefined
        const slug = target?.fields.find(candidate => candidate.type === 'text' && candidate.name === 'slug' && !candidate.encrypted && !candidate.sensitive)
        if (typeof targetId !== 'string' || !field.relationTo || !target || !slug ||
          !authorizeHumanPermissions(actor, ['model.' + permissionSegment(target.id) + ':read']).allowed ||
          !authorizeHumanPermissions(actor, [fieldPermissionId(field.relationTo, 'slug', 'read')]).allowed) continue
        const related = await runtime.api.findById({ model: field.relationTo, id: targetId,
          ...(target.localization !== 'none' && { locale: body.locale }),
          ...(target.publishing && { stage: mode === 'published' ? 'published' : 'draft' }), context: execution.context })
        const value = related?.[slug.name]
        if (typeof value === 'string' && value.length <= 2048) params[field.name] = value
      }
      try {
        const dashboardSessionId = authentication.sessionId(actor) ?? (mode === 'live' && authentication.sessionIdentity
          ? await authentication.sessionIdentity(context.req.raw).then(identity => identity.status === 'ok' && 'user:' + identity.user.id === actor.id ? identity.sessionId : undefined) : undefined)
        const perspective = parsePresentationPerspective(body.perspective, mode)
        if (!perspective) return errorResponse(context, 400, 'INVALID_INPUT', 'Invalid Presentation perspective.')
        const { claims, token } = issuePresentation(secrets[0]!, {
          mode, model: model.id, documentId: body.documentId, locale: body.locale,
          perspective, params,
          iss: options.origin ?? new URL(context.req.url).origin, aud: config.url,
        }, Math.floor(Date.now() / 1000), parsePresentationTTL(config.share?.ttl ?? '24h'))
        const liveAuthorize = async () => {
          if (mode === 'share') return true
          const userId = actor.id.replace(/^user:/, '')
          const effective = await runtime.accessManagement.resolveUser(userId)
          const sessionActive = mode !== 'live' || dashboardSessionId !== undefined &&
            (await authentication.listUserSessions(userId)).some(session => session.id === dashboardSessionId && Date.parse(session.expiresAt) > Date.now())
          return sessionActive && effective?.status === 'active' && (effective.superAdmin || effective.permissions.includes('presentation:use'))
        }
        presentationLedger.record(claims, actor.id, {
          ...(typeof body.password === 'string' ? { password: body.password } : {}),
          ...(Number.isSafeInteger(body.useLimit) ? { limit: body.useLimit as number } : {}),
        }, liveAuthorize)
        runtime.logger({ level: 'info', component: 'presentation', event: 'token.issued', actor: actor.id,
          model: model.id, documentId: body.documentId, surface: mode,
          perspective: JSON.stringify(body.perspective ?? (mode === 'published' ? 'published' : 'draft')),
          time: new Date().toISOString() })
        return context.json({ token, jti: claims.jti, frontendUrl: new URL('/api/presentation', config.url).toString() }, 201)
      } catch { return errorResponse(context, 400, 'INVALID_INPUT', 'Invalid Presentation request.') }
    })

    app.post('/api/presentation/check', async context => {
      context.header('Cache-Control', 'private, no-store')
      const config = runtime.config.presentation
      if (!config) return context.json({ ok: false }, 403)
      const raw = await readBoundedText(context.req.raw, 2048)
      if (raw === null) return context.json({ ok: false }, 403)
      const mac = context.req.header('x-aonida-signature') ?? ''
      if (raw.length > 2048 || !verifyCheck(presentationKeys(config.secret), raw, mac)) return context.json({ ok: false }, 403)
      try {
        const body: unknown = JSON.parse(raw)
        if (!isRecord(body) || typeof body.jti !== 'string' || !['consume', 'active'].includes(String(body.action)) ||
          (body.action === 'consume' && !presentationLedger.allow('check:' + body.jti))) return context.json({ ok: false }, 403)
        const ok = body.action === 'consume'
          ? await presentationLedger.consume(body.jti, typeof body.password === 'string' ? body.password : '')
          : await presentationLedger.active(body.jti)
        return context.json({ ok })
      } catch { return context.json({ ok: false }, 403) }
    })
  }

  app.get('/api/admin/bootstrap', async context => {
    context.header('Cache-Control', 'private, no-store')
    const project = await runtime.project.get()
    const resolved = await authentication.humanActor(context.req.raw)
    const status = await authentication.status()
    let actor: HumanActor | undefined = resolved.status === 'ok' ? resolved.actor : undefined
    let setCookies: readonly string[] = resolved.status === 'ok' ? resolved.setCookies : []
    let sessionRow = actor && authentication.sessionId?.(actor)
    let roleModels: readonly DashboardModel[] | undefined
    if (!actor && authentication.sessionIdentity) {
      const identity = await authentication.sessionIdentity(context.req.raw)
      if (identity.status === 'ok') {
        const effective = await runtime.accessManagement.resolveUser(identity.user.id)
        if (effective?.status === 'active' && !effective.superAdmin) {
          const roleActor: HumanActor = { type: 'user', id: `user:${identity.user.id}`, name: identity.user.name,
            email: identity.user.email, superAdmin: false, permissions: effective.permissions, roles: effective.roles.map(role => role.id) }
          roleModels = roleDashboardModels(projectSchema(runtime.schema, project), runtime.schema, roleActor.permissions)
          // A valid active account remains signed in even when its current grants expose no supported content model.
          // The authenticated shell still provides account and allowed module workflows; model navigation stays empty.
          actor = roleActor
          sessionRow = identity.sessionId
          setCookies = identity.setCookies
        }
      }
    }
    const unprovisioned = status.superAdmin === 'unprovisioned'
    const localProvisioning = unprovisioned && (localSetup && setupPeer(context) === '127.0.0.1')
    const authenticationState = {
      ...(localProvisioning ? { localProvisioning: true } : {}),
      status: status.schema !== 'available' || (unprovisioned && setupDisabled) ? 'unavailable' : unprovisioned ? 'setup-required'
        : actor ? 'authenticated' : resolved.status === 'unauthenticated' ? 'signed-out' : resolved.status,
      ...(authentication.signInMethods?.length && { signInMethods: authentication.signInMethods }),
      recovery: authentication.recoveryEnabled, emailOtp: authentication.otpEnabled, ...(authentication.requireEmailCode ? { requireEmailCode: true } : {}), minPasswordLength: authentication.minPasswordLength,
      ...(actor ? { account: { name: actor.name, email: actor.email } } : {}),
    }
    if (!actor) {
      // Signed-out browsers learn only what the sign-in and setup screens need.
      return context.json({ authentication: authenticationState, projectInitialized: project.initialized, setupAvailable: localProvisioning || (setupToken !== undefined && unprovisioned), dashboardI18n })
    }
    const administrator = actor.superAdmin
    const queryPlaygroundScope = administrator ? await installation : undefined
    const comments = actor?.type === 'user' && runtime.database?.documents.comments && await options.comments?.(context.req.raw, actor)
    for (const cookie of setCookies) context.header('Set-Cookie', cookie, { append: true })
    const schema = projectSchema(runtime.schema, project)
    const visibleModels = administrator ? schema.models : roleModels ?? []
    const storage = runtime.config.providers?.storage ?? {}
    const transport = administrator ? runtime.config.providers?.upload : undefined
    const uploads = new Map(runtime.schema.models.map(model => [model.id, model.upload]))
    const dashboardModels = visibleModels.map(model => {
      if (!model.upload || !administrator && !model.access?.mediaUpload) return model
      const upload = uploads.get(model.id)
      if (!upload?.destinations) return model
      const destinations = upload.destinations.filter(name => {
        const adapter = storage[name]
        return adapter && (!transport || adapter.id === transport.storage && adapter.capabilities.directUpload)
      })
      const defaultDestination = destinations.find(name => storage[name]?.id === upload.storage)
      return { ...model, upload: { ...model.upload, destinations, ...(defaultDestination && { defaultDestination }) } }
    })
    return context.json({ ...schema, ...(runtime.config.presentation && (actor.superAdmin || actor.permissions.includes('presentation:use')) && { presentationUrl: runtime.config.presentation.url,
      presentationBreakpoints: runtime.config.presentation.breakpoints ?? [1440, 768, 390] }), models: dashboardModels, project, projectInitialized: project.initialized,
      authentication: authenticationState, administrator, dashboardI18n,
      ...(avatars && runtime.database?.accessControl?.replaceAvatar ? { avatars: true } : {}),
      teamActivity: await runtime.database?.accessControl?.teamActivity?.(actor.id.replace(/^user:/, '')) ?? [],
      ...(sessionRow ? { sessionRow } : {}),
      accessScope: createHash('sha256').update(JSON.stringify([actor.id, administrator,
        [...actor.permissions].sort(), [...(actor.roles ?? [])].sort()])).digest('base64url'),
      permissions: administrator ? runtime.permissions.all().map(permission => permission.id) : actor.permissions,
      dashboardSearch: canSearchDashboard(actor),
      ...(administrator ? { dashboardEditorialFeed: Boolean(editorialFeed),
        jobStorage: Boolean(runtime.database?.jobs),
        serverMediaProcessing: Boolean(runtime.config.media?.serverProcessor),
        ...(runtime.config.providers?.upload ? { uploadTransport: { id: runtime.config.providers?.upload.id } } : {}),
        jobs: runtime.modules.ordered.flatMap(module => (module.jobs ?? []).map(job => ({
          name: job.name, owner: module.name, adminInput: job.dashboard?.input === true,
        }))),
      } : {}),
      ...(administrator && queryPlaygroundScope ? { queryPlayground: true, queryPlaygroundScope } : {}), ...(administrator && (originPolicy || !production) ? {
      workspaceIdentity: actor.id, dashboardModules: runtime.modules.ordered.map(module => module.name),
    } : !administrator ? { workspaceIdentity: actor.id,
      // A browser contribution only identifies an installed module. Its requests still pass the normal role policy.
      dashboardModules: runtime.modules.ordered.filter(module => module.name === 'content-transfer'
        ? runtime.importExport && authorizeHumanPermissions(actor, ['transfer:import', 'transfer:export'], true).allowed
        : module.models?.some(model => roleModels?.some(visible => visible.id === model.id)) ||
          actor.permissions.some(permission => runtime.permissions.ownerOf(permission) === module.name)).map(module => module.name),
    } : {}),
      ...(runtime.importExportBackground ? { backgroundContentTransfer: true } : {}),
      ...(runtime.config.contentAPI?.cursorSecret ? { cursorAvailable: true } : {}),
      mutationsAllowed: options.allowLocalMutations === true,
      ...(options.allowLocalMutations === true && runtime.translation.status().available &&
        authorizeHumanPermissions(actor, ['translation:generate', 'documents:read', 'documents:write']).allowed ? { translationAvailable: true } : {}),
      ...(administrator ? { permanentDeletionAllowed: canPurgeTrash() } : {}), ...(comments ? { comments: true } : {}),
      ...(administrator && options.allowLocalMutations ? { recoveryIdentity: actor.id } : {}) })
  })

  // Versioned, machine-oriented discovery for trusted local development clients.
  // This remains inside the Playground's loopback-only boundary; it is not production auth.
  app.use('/api/admin/management/v1/*', async (context, next) => {
    context.header('Cache-Control', 'private, no-store')
    if (!originPolicy && production) return errorResponse(context, 403, 'LOCAL_ONLY', 'This management adapter requires an explicit application origin in production.')
    if (context.req.raw.headers.has('if-match') && !['GET', 'HEAD'].includes(context.req.method)) {
      const operation = matchManagementOperation(context.req.method, new URL(context.req.url).pathname)?.operation.id
      if (operation !== 'updateDocument' && operation !== 'saveSingleton')
        return errorResponse(context, 400, 'INVALID_OPERATION', 'This operation does not support If-Match.')
    }
    await next()
  })

  app.post('/api/admin/management/v1/operations/:name', async context => {
    const name = context.req.param('name')
    const contract = runtime.modules.management.get(name)
    if (!options.execute || !contract || !runtime.modules.getOperation(name)?.management ||
        new URL(context.req.url).pathname !== '/api/admin/management/v1/operations/' + name)
      return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Operation unavailable.')
    const body = await readBoundedJson(context.req.raw, 1048576)
    if (!isRecord(body) || body.contractVersion !== 1 || !Object.hasOwn(body, 'input') ||
        Object.keys(body).some(key => key !== 'input' && key !== 'contractVersion') || new URL(context.req.url).search)
      return errorResponse(context, 400, 'VALIDATION_FAILED', 'Expected contractVersion 1 and input.')
    const key = context.req.header('Idempotency-Key')
    try {
      context.req.raw.signal.throwIfAborted()
      const execute = options.execute
      const invoke = () => execute(name, body.input, key === undefined ? {} : { idempotencyKey: key })
      const actor = currentActor()
      // Only Dashboard sessions receive invalidation hints. No project lookup:
      // use the same schema and grants the bootstrap projects for this actor.
      const capture = actor?.type === 'user' && contract.operation.kind === 'mutation'
        ? await collectCommittedModels(invoke) : undefined
      const result = capture ? capture.result : await invoke()
      let changes
      if (capture && actor?.type === 'user' && (capture.models.length || capture.overflow)) {
        const changed = capture.models.flatMap(id => {
          const model = models.get(id)
          return model ? [model] : []
        })
        const visible = actor.superAdmin ? changed : roleDashboardModels({ models: changed }, runtime.schema, actor.permissions)
        if (visible.length || capture.overflow)
          changes = { models: visible.map(model => model.id), overflow: capture.overflow }
      }
      return context.body(JSON.stringify({ contractVersion: 1, result, changes }), 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    } catch (error) {
      // Never send operation messages, parser diagnostics or provider details across this boundary.
      if (isOperationError(error)) {
        const { code } = error
        if (code === 'RATE_LIMITED') {
          if ('retryAfter' in error && typeof error.retryAfter === 'number') context.header('Retry-After', String(error.retryAfter))
          return errorResponse(context, 429, code, 'Rate limit exceeded.')
        }
        if (code === 'OPERATION_NOT_FOUND') return errorResponse(context, 404, code, 'Operation or resource unavailable.')
        if (code === 'LIMIT_UNAVAILABLE' || code === 'DATABASE_CONNECTION_ERROR' || code === 'DATABASE_ADAPTER_ERROR') return errorResponse(context, 503, code, 'Service unavailable.')
        if (code === 'RECORD_ACCESS_DENIED' || code === 'LIFECYCLE_ACTION_DISABLED') return errorResponse(context, 403, code, 'Operation denied.')
        // A nested document error can describe fields outside the public operation.
        // Echo only declared input names, never refinement messages or arbitrary issue paths.
        if (code === 'VALIDATION_FAILED' && error.operation === name && error.outcome === 'not_started') {
          const properties = isRecord(contract.input) ? contract.input.properties : undefined
          if (isRecord(properties)) {
            const paths = new Set(error.validationIssues?.map(issue => issue.path).filter(path =>
              /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(path) && Object.hasOwn(properties, path)))
            if (paths.size) return context.json({ error: {
              code, message: 'Invalid operation request.',
              validationIssues: Array.from(paths, path => ({ path, code: 'invalid', message: 'Invalid field.' })),
            } }, 400)
          }
        }
        if (code === 'VALIDATION_FAILED' || code === 'INVALID_OPERATION') return errorResponse(context, 400, code, 'Invalid operation request.')
        if (code === 'OPERATION_IN_PROGRESS') context.header('Retry-After', '1')
        if (['BUSINESS_CONFLICT','CONCURRENCY_CONFLICT','REFERENCE_BUSY','UNIQUE_CONFLICT','IDEMPOTENCY_CONFLICT','OPERATION_IN_PROGRESS'].includes(code))
          return errorResponse(context, 409, code, 'Check current state before retrying.')
      }
      return errorResponse(context, 500, 'OPERATION_FAILED', 'Unable to confirm operation outcome.')
    }
  })

  app.get('/api/admin/management/v1/openapi.json', context => {
    const render = () => JSON.stringify(managementOpenApi(runtime.modules.management, options.apiPath ?? '/api'))
    return context.body(runtime.staticJSON?.('management-openapi', render) ?? render(), 200, {
      'Content-Type': 'application/json',
    })
  })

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
  function accessWindow(url: string, filters: readonly string[] = ['q']) {
    const { pathname } = new URL(url)
    const searchParams = requireSearch(url, ['pagination', ...filters])
    const pagination = readPaginationParameter(searchParams, runtime.config.pagination, 100)
    searchParams.delete('pagination')
    return { plan: normalizePagination(pagination, runtime.config.pagination, 100),
      secret: runtime.config.contentAPI?.cursorSecret, binding: { pathname, actor: currentActor(), filters: Object.fromEntries(searchParams) } }
  }
  app.get('/api/admin/management/v1/access/roles/:id/teams', async context => {
    try {
      const window = accessWindow(context.req.url)
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listRoleTeams({ roleId: context.req.param('id'), ...(query ? { query } : {}), window })
      return context.json({ contractVersion: 1, ...result } satisfies ManagementAccessRoleTeamsResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/access/users', async context => {
    try {
      const window = accessWindow(context.req.url, ['q', 'roleId', 'roleAssignment', 'teamId', 'withoutTeams', 'status'])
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
        ...(roleId ? { roleId } : {}), window,
        ...(roleAssignment ? { roleAssignment } : {}), ...(teamId ? { teamId } : {}), ...(withoutTeams === 'true' ? { withoutTeams: true } : {}),
      })
      return context.json({ contractVersion: 1, ...result, profileFields: runtime.accessManagement.userFields.map(projectField) })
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
      const window = accessWindow(context.req.url)
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listTeams({ ...(query ? { query } : {}), window })
      return context.json({ contractVersion: 1, ...result } satisfies ManagementAccessTeamListResponse)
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
      const window = accessWindow(context.req.url)
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listTeamMembers({ teamId: context.req.param('id'), ...(query ? { query } : {}), window })
      return context.json({ contractVersion: 1, ...result } satisfies ManagementAccessTeamMembersResponse)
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
      const window = accessWindow(context.req.url)
      const query = context.req.query('q')
      const result = await runtime.accessManagement.listUserTeams({ userId: context.req.param('userId'), ...(query ? { query } : {}), window })
      return context.json({ contractVersion: 1, ...result } satisfies ManagementAccessTeamListResponse)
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
      const window = accessWindow(context.req.url, ['status'])
      const status = context.req.query('status')
      if (status !== undefined && !['pending', 'accepted', 'expired', 'revoked'].includes(status)) throw new OperationError('INVALID_OPERATION', 'Invitation status filter is invalid.')
      const result = await runtime.accessManagement.listInvitations({ window, ...(status ? { status: status as 'pending' | 'accepted' | 'expired' | 'revoked' } : {}) })
      return context.json({ contractVersion: 1, ...result })
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/access/invitations', async context => {
    let created: Awaited<ReturnType<typeof runtime.accessManagement.createInvitation>> | undefined
    try {
      if (!authentication.emailDeliveryAvailable || !authentication.sendInvitationEmail) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Configure a delivering Email adapter before sending invitations.')
      const input = await managementBody(context.req.raw, 'invitationCreate')
      created = await runtime.accessManagement.createInvitation({ ...input, actorId: humanIssuer() })
      await authentication.sendInvitationEmail({ to: created.invitation.email, token: created.token, expiresAt: created.invitation.expiresAt })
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
    const actor = currentActor()
    if (actor?.type !== 'user') throw new OperationError('INVALID_OPERATION', 'Credentials are managed by signed-in administrators.')
    return actor.id.replace(/^user:/, '')
  }
  app.get('/api/admin/management/v1/credentials', async context => {
    try { return context.json({ contractVersion: 1, credentials: await authentication.listCredentials() } satisfies ManagementCredentialListResponse) }
    catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/credentials', async context => {
    try {
      const issuer = humanIssuer()
      const input = canonicalCredentialInput(await managementBody(context.req.raw, 'credentialCreate'))
      if (input.models !== '*') for (const model of input.models) if (!models.has(model)) throw new OperationError('INVALID_OPERATION', `Model "${model}" does not exist.`)
      if (input.permissions.some(permission => !runtime.permissions.has(permission))) throw new OperationError('INVALID_OPERATION', 'permissions contains a capability that is not registered by this project.')
      await validateContentKeyGrants(input.kind ?? 'secret', input, true)
      let created: { id: string; secret: string }
      try { created = await authentication.createCredential(issuer, { ...input, kind: input.kind ?? 'secret' }) }
      catch (error) { if (error instanceof RangeError) throw new OperationError('INVALID_OPERATION', error.message); throw error }
      const credential = (await authentication.listCredentials()).find(item => item.id === created.id)
      if (!credential) throw new OperationError('DATABASE_OPERATION_ERROR', 'The credential was created but could not be read back.')
      return context.json({ contractVersion: 1, credential, secret: created.secret } satisfies ManagementCredentialCreateResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.patch('/api/admin/management/v1/credentials/:id', async context => {
    try {
      humanIssuer()
      const body = canonicalCredentialInput(await managementBody(context.req.raw, 'credentialUpdate'))
      if (body.models !== '*') for (const model of body.models) if (!models.has(model)) throw new OperationError('INVALID_OPERATION', `Model "${model}" does not exist.`)
      const current = (await authentication.listCredentials()).find(item => item.id === context.req.param('id'))
      if (!current) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such key.')
      await validateContentKeyGrants(current.kind, body)
      let updated: boolean | 'busy'
      try { updated = await authentication.updateCredential(context.req.param('id'), body) }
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

  // The existing human administrator gate still protects this capability response.
  app.get('/api/admin/management/v1/applications', context => context.json({
    contractVersion: 1, remote: { enabled: false, resource: null, permissions: [] }, applications: [],
  } satisfies ManagementApplicationListResponse))

  // Dashboard layout customization. Humans only: the gate refuses restricted actors on every non-Management route.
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

  // Personal DataGrid preferences are isolated by the authenticated human actor and stable table identity.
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

  // Protected, bounded and read-only. Public probes are /health/live and /health/ready.
  app.get('/api/admin/management/v1/diagnostics', async context => {
    try {
      const [{ cache, ...components }, status] = await Promise.all([runtime.diagnostics(), authentication.status()])
      // Management v1 has a closed components object. Keep optional runtime counters in checks.
      const cacheChecks = cache ? ['content-cache', 'application-cache'].map(capability => diagnosticCheck(capability, 'unknown',
        'Process totals. ' + Object.entries(cache)
          .filter(([name]) => /^(ttl|static)/.test(name) === (capability === 'application-cache')).map(([name, value]) =>
          name + '=' + (Number.isInteger(value) ? value : value.toFixed(2))).join(' '))) : []
      const authenticationCheck = diagnosticCheck('authentication',
        status.schema !== 'available' ? 'unavailable' : status.superAdmin === 'provisioned' ? 'healthy' : 'misconfigured',
        status.schema !== 'available' ? 'Authentication schema is unavailable.' : status.superAdmin === 'provisioned' ? 'Authentication is ready and a protected administrator is provisioned.' : 'Authentication is ready; protected administrator setup is incomplete.',
        status.superAdmin === 'provisioned' ? undefined : 'Complete the protected first administrator setup flow.',
        status.schema === 'available' && status.superAdmin !== 'provisioned' ? 'AUTHENTICATION_SETUP_REQUIRED' : undefined)
      return context.json({ contractVersion: 1, components: { ...components, checks: [...components.checks.filter(check => check.capability !== 'authentication'), ...cacheChecks, authenticationCheck], authentication: { schema: status.schema, administrator: status.superAdmin, recovery: authentication.recoveryEnabled } } } satisfies ManagementDiagnosticsResponse)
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

  registerJobRoutes(app, runtime)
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
      const params = requireSearch(context.req.url, ['from', 'to', 'model', 'locale', 'type', 'status', 'mine', 'tags'])
      const events = await listEditorialCalendar(runtime, actorId, params, activeDashboardContext(runtime))
      return context.json({ contractVersion: 1, events })
    } catch (error) { return handleError(context, error) }
  })
  // Keep the Local API's range errors private, including details from the cron parser.
  function scheduleWriteError(error: unknown): never {
    if (error instanceof RangeError) throw new OperationError('VALIDATION_FAILED', 'Check the schedule recurrence, time zone and input size.')
    throw error
  }
  app.post('/api/admin/management/v1/schedules', async context => {
    try {
      const input = await managementBody(context.req.raw, 'jobScheduleCreate')
      const definition = runtime.modules.ordered.flatMap(module => module.jobs ?? []).find(job => job.name === input.name)
      if (!definition) throw new OperationError('OPERATION_NOT_FOUND', `Job "${input.name}" is not registered.`)
      if (!definition.dashboard?.input) return errorResponse(context, 403, 'INVALID_OPERATION', 'This registered job does not allow administrator supplied inputs.')
      const schedule = await runtime.jobs.createSchedule(input).catch(scheduleWriteError)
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
        if (!definition?.dashboard?.input) return errorResponse(context, 403, 'INVALID_OPERATION', 'This registered job does not allow administrator supplied inputs.')
      }
      if (input.cron !== undefined && input.everyMs !== undefined) throw new OperationError('VALIDATION_FAILED', 'Choose exactly one schedule recurrence.')
      const changed = await runtime.jobs.updateSchedule(id, input).catch(scheduleWriteError)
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
      const params = requireSearch(context.req.url, ['pagination', 'status', 'model', 'documentId', 'locale'])
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100) ?? true
      const status = params.get('status') ?? undefined
      if (status && !['modifying', 'scheduled', 'publishing', 'active', 'unpublishing', 'completed', 'failed', 'conflict', 'expired', 'cancelled'].includes(status)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown publication schedule status.')
      const all = await runtime.accessManagement.canUser(actorId, 'publication:schedule-manage-any')
      const schedules = await runtime.publicationSchedules.list({ pagination, actorId, ...(status ? { status: status as import('aonida/internal').PublicationScheduleStatus } : {}), ...(params.get('model') ? { model: params.get('model')! } : {}), ...(params.get('documentId') ? { documentId: params.get('documentId')! } : {}), ...(params.get('locale') ? { locale: params.get('locale')! } : {}), ...(!all ? { createdBy: actorId } : {}) })
      return context.json({ contractVersion: 1, ...schedules } satisfies ManagementPublicationSchedulesResponse)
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

  function releaseFilter() {
    const actor = currentActor()
    if (actor?.type !== 'user') throw new OperationError('RECORD_ACCESS_DENIED', 'A signed-in editor is required.')
    return actor.superAdmin ? {} : { scope: managementPolicy.releaseScope(actor) }
  }
  function checkReleaseEntries(entries: readonly { model: string; operation: string; revisionIds?: readonly string[] }[]) {
    const { scope } = releaseFilter()
    if (scope && entries.some(entry => !scope.some(grant => grant.model === entry.model &&
        grant.operation === entry.operation && (!entry.revisionIds?.length || grant.revisions))))
      throw new OperationError('RECORD_ACCESS_DENIED', 'The release is outside your publication scope.')
  }
  async function checkedReleaseId(value: string, version: number) {
    const id = requireJobId(value)
    if (!releaseFilter().scope) return id
    const stored = await runtime.contentReleases.get(id)
    if (!stored) throw new OperationError('RECORD_ACCESS_DENIED', 'Release unavailable.')
    checkReleaseEntries(stored.entries)
    if (stored.version !== version) throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the release before editing.')
    return id
  }
  app.get('/api/admin/management/v1/content-releases', async context => {
    try {
      const actorId = humanIssuer()
      const params = requireSearch(context.req.url, ['pagination', 'status'])
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100) ?? true
      const status = params.get('status') as import('aonida/internal').ContentReleaseStatus | null
      if (status && !['draft','scheduled','executing','completed','failed','conflict','cancelled','archived'].includes(status)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown content release status.')
      const releases = await runtime.contentReleases.list({ pagination, actorId, ...releaseFilter(), ...(status ? { status } : {}), createdBy: actorId })
      return context.json({ contractVersion: 1, ...releases } satisfies ManagementContentReleasesResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/management/v1/content-releases/:id', async context => {
    try {
      const actorId = humanIssuer(), release = await runtime.contentReleases.get(requireJobId(context.req.param('id')))
      if (!release) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'No such content release.')
      checkReleaseEntries(release.entries)
      if (release.createdBy !== actorId && !await runtime.accessManagement.canUser(actorId, 'documents:write')) return errorResponse(context, 403, 'INVALID_OPERATION', 'This release is not available to the current editor.')
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseCreate')
      checkReleaseEntries(input.entries)
      const release = await runtime.contentReleases.create(input, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse, 201)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/content-releases/:id', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseUpdate')
      checkReleaseEntries(input.entries)
      const release = await runtime.contentReleases.update(await checkedReleaseId(context.req.param('id'), input.expectedVersion), input, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/campaign', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseCampaign')
      const result = await runtime.contentReleases.campaign(requireJobId(context.req.param('id')), input, humanIssuer())
      return context.json({ contractVersion: 1, ...result })
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/review', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const result = await runtime.contentReleases.review(await checkedReleaseId(context.req.param('id'), expectedVersion), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release: result.release, review: { ready: result.ready, issues: result.issues, findings: result.findings } } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/publish', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.publish(await checkedReleaseId(context.req.param('id'), expectedVersion), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/retry', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.retry(await checkedReleaseId(context.req.param('id'), expectedVersion), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/schedule', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseSchedule')
      const release = await runtime.contentReleases.schedule(await checkedReleaseId(context.req.param('id'), input.expectedVersion), input.expectedVersion, new Date(input.at), input.timeZone, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/management/v1/content-releases/:id/schedule', async context => {
    try {
      const input = await managementBody(context.req.raw, 'contentReleaseSchedule')
      const release = await runtime.contentReleases.reschedule(await checkedReleaseId(context.req.param('id'), input.expectedVersion), input.expectedVersion, new Date(input.at), input.timeZone, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/cancel', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.cancel(await checkedReleaseId(context.req.param('id'), expectedVersion), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-releases/:id/archive', async context => {
    try {
      const { expectedVersion } = await managementBody(context.req.raw, 'contentReleaseAction')
      const release = await runtime.contentReleases.archive(await checkedReleaseId(context.req.param('id'), expectedVersion), expectedVersion, humanIssuer())
      return context.json({ contractVersion: 1, release } satisfies ManagementContentReleaseResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const project = await runtime.project.get()
      const actor = currentActor()
      const visible = actor?.type === 'user' && !actor.superAdmin
        ? new Set(roleDashboardModels(projectSchema(runtime.schema, project), runtime.schema, actor.permissions).map(item => item.id))
        : actor && actor.type !== 'user' && actor.access.models !== '*' ? new Set(actor.access.models) : undefined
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
      const actor = currentActor()
      if (actor?.type === 'user' && !actor.superAdmin) {
        const visible = roleDashboardModels(projectSchema(runtime.schema, project), runtime.schema, actor.permissions).find(item => item.id === model.id)
        if (!visible) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Model unavailable.')
        type Field = typeof model.fields[number]
        function projectSchemaFields(fields: readonly Field[], allowed: readonly DashboardField[]): Field[] {
          return fields.flatMap(field => {
            const item = allowed.find(candidate => candidate.name === field.name)
            if (!item) return []
            return [{ ...field, ...(item.readOnly ? { readOnly: true } : {}),
              ...(field.type === 'group' && field.fields ? { fields: projectSchemaFields(field.fields, item.fields ?? []) } : {}) }]
          })
        }
        return context.json({ contractVersion: 1, model: { ...model, fields: projectSchemaFields(model.fields, visible.fields) } })
      }
      const response: ManagementModelResponse = { contractVersion: 1, model }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  type Configuration = ManagementConfigurationResponse['configuration']
  const configurationView = (configuration: Configuration): Configuration => {
    const localization = configuration.localization
    if (!localization?.locales) return configuration
    return { ...configuration, localization: { ...localization, locales: localization.locales.map(managementLocale) } }
  }
  function configurationResponse(context: import('hono').Context, body: ManagementConfigurationResponse | ManagementConfigurationApplyResponse | ManagementConfigurationPlanResponse) {
    context.header('Vary', 'Accept', { append: true })
    context.header('Cache-Control', 'private, no-store')
    if (context.req.header('Accept') === routingMediaType) {
      return context.body(JSON.stringify(body), 200, { 'Content-Type': routingMediaType })
    }
    if ('plan' in body) {
      if (body.plan.desired.localization?.locales?.some(locale => locale.group !== undefined || locale.fallback !== undefined)) {
        throw new OperationError('INVALID_OPERATION', 'Request the localization representation with Accept: ' + routingMediaType)
      }
      return context.json(body)
    }
    const result = 'result' in body ? body.result : body
    return context.json('result' in body
      ? { ...body, result: { ...body.result, configuration: configurationView(result.configuration) } }
      : { ...body, configuration: configurationView(result.configuration) })
  }

  app.get('/api/admin/management/v1/configuration', async context => {
    try {
      return configurationResponse(context, { contractVersion: 1, configuration: await runtime.project.exportConfiguration() } satisfies ManagementConfigurationResponse)
    } catch (error) { return handleError(context, error) }
  })

  // Read-only: compares and describes, persists nothing.
  app.post('/api/admin/management/v1/configuration/plan', async context => {
    try {
      const { configuration } = await managementBody(context.req.raw, 'configurationPlan')
      return configurationResponse(context, { contractVersion: 1, plan: await runtime.project.planConfiguration(configuration) } satisfies ManagementConfigurationPlanResponse)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/configuration/apply', async context => {
    try {
      const { plan } = await managementBody(context.req.raw, 'configurationApply')
      return configurationResponse(context, { contractVersion: 1, result: await runtime.project.applyConfiguration(plan) } satisfies ManagementConfigurationApplyResponse)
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
      const response: ManagementLocaleResponse = { contractVersion: 1, locale: managementLocale(locale) }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/locales', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const locale = await runtime.project.registerLocale(await managementBody(context.req.raw, 'localeCreate'))
      const response: ManagementLocaleResponse = { contractVersion: 1, locale: managementLocale(locale) }
      return context.json(response, 201)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/locales/:code', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const metadata = await managementBody(context.req.raw, 'localeUpdate')
      const response: ManagementLocaleResponse = { contractVersion: 1, locale: managementLocale(await runtime.project.updateLocale({ code: context.req.param('code'), ...metadata })) }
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
      const params = requireSearch(context.req.url, ['scopeKey', 'query', 'statusCode', 'origin', 'enabled', 'sort', 'pagination'])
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
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100) ?? true
      const result = await runtime.redirects.list({ pagination,
        ...(selectedScope ? { scopeId: selectedScope.id } : {}),
        ...(params.get('query') ? { query: params.get('query')! } : {}),
        ...(status ? { statusCode: Number(status) as 301 | 302 } : {}),
        ...(origin ? { origin: origin as 'manual' | 'automatic' } : {}),
        ...(enabled ? { enabled: enabled === 'true' } : {}), ...(sort ? { sort: sort as 'source-asc' | 'source-desc' | 'updated-asc' | 'updated-desc' } : {}),
      }, currentActor()?.id)
      return context.json({ contractVersion: 1, ...result })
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

  app.post('/api/admin/management/v1/tags', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = currentActor()
      if (!actor) throw new OperationError('RECORD_ACCESS_DENIED', 'Authentication required.')
      const command = await managementBody(context.req.raw, 'tags')
      return context.json({ contractVersion: 1, ...await runtime.tags(command, actor, 'studio') })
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

  app.get('/api/admin/management/v1/media/:model/:id/retirement', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const review = await runtime.media.previewRetirement({ model: context.req.param('model'), id: context.req.param('id'), context: dashboardContext })
      const response: ManagementMediaRetirementResponse = { contractVersion: 1, review }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/media/:model/:id/retirement/revalidate', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const body = await managementBody(context.req.raw, 'mediaRetirementRevalidate')
      const result = await runtime.media.revalidateRetirement({ model: context.req.param('model'), id: context.req.param('id'), ...body, context: dashboardContext })
      const response: ManagementMediaRetirementRevalidationResponse = { contractVersion: 1, result }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/media/:model/:id/retirement/confirm', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const body = await managementBody(context.req.raw, 'mediaRetirementConfirm')
      const result = await runtime.media.confirmRetirement({ model: context.req.param('model'), id: context.req.param('id'), ...body, context: dashboardContext })
      const response: ManagementMediaRetirementConfirmationResponse = { contractVersion: 1, result }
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
        const rendition = await runtime.media.createServerRendition({ model: context.req.param('model'), id: context.req.param('id'), recipe: recipe as import('@aonida/modules/media').MediaRecipe,
          ...(params.get('filename') ? { filename: params.get('filename')! } : {}), signal: context.req.raw.signal })
        const response: ManagementMediaRenditionResponse = { contractVersion: 1, rendition }
        return context.json(response, 201)
      }
      if (processing !== 'browser') throw new OperationError('INVALID_OPERATION', 'Rendition processing must be browser or server.')
      const body = context.req.raw.body
      if (!body) throw new OperationError('INVALID_OPERATION', 'Rendition body is required.')
      const rendition = await runtime.media.createRendition({ model: context.req.param('model'), id: context.req.param('id'), recipe: recipe as import('@aonida/modules/media').MediaRecipe,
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
      if (renditionId === '') throw new OperationError('QUERY_VALIDATION_ERROR', 'A rendition ID is required.')
      return await protectedMedia(context.req.raw, runtime.media, {
        ...identity, ...(renditionId ? { renditionId } : {}), context: dashboardContext,
      }, download === '1') ?? errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The asset or its file is unavailable.')
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/media/:model/upload', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) throw new OperationError('INVALID_OPERATION', `Model "${model.id}" is not an upload collection.`)
      const params = requireSearch(context.req.url, ['filename', 'kind', 'kinds', 'destination'])
      const filename = params.get('filename')
      if (!filename) throw new OperationError('INVALID_OPERATION', 'filename is required.')
      const kind = params.get('kind') as MediaKind | null
      if (kind !== null && !mediaKinds.includes(kind)) throw new OperationError('INVALID_OPERATION', 'Invalid media kind.', { errorReason: 'mediaTypeUnsupported' })
      const kinds = mediaKindList(params.get('kinds'))
      const body = context.req.raw.body
      if (!body) throw new OperationError('INVALID_OPERATION', 'Upload body is required.')
      const uploaded = await runtime.media.upload({ model: model.id, filename, ...(params.has('destination') && { destination: params.get('destination')! }), contentType: context.req.header('content-type') ?? 'application/octet-stream',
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
      const params = requireSearch(context.req.url, ['pagination', 'locale', 'stage', 'fields', 'where', 'sort', 'tags', 'search'])
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100)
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
      const readActor = currentActor()
      const compiledModel = runtime.schema.models.find(candidate => candidate.id === model.id)!
      const fieldPermissions = actorFieldPermissions(readActor, model.id, compiledModel, runtime.schema.models)
      const roleReadFields = fieldPermissions
        ? roleReadableFields(model.id, compiledModel.fields, fieldPermissions)
        : undefined
      if (roleReadFields) {
        const readable = new Set(roleReadFields)
        const requested = selectedFields ?? roleReadFields
        if (requested.some(field => !readable.has(field))) return errorResponse(context, 403, 'FORBIDDEN', 'The user cannot read one or more requested fields.')
        if (where && [...whereFieldNames(where, compiledModel.fields)].some(path => !isRoleQueryablePath(model.id, compiledModel.fields, path, fieldPermissions!, true))) {
          return errorResponse(context, 403, 'FORBIDDEN', 'The query filters on a field the user cannot read.')
        }
        if (sort?.some(value => {
          const path = value.startsWith('-') ? value.slice(1) : value
          return path !== 'id' && path !== 'createdAt' && path !== 'updatedAt' && !isRoleQueryablePath(model.id, compiledModel.fields, path, fieldPermissions!)
        })) return errorResponse(context, 403, 'FORBIDDEN', 'The query sorts on a field the user cannot read.')
      }
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const result = await runtime.api.find({ model: model.id, ...tagQuery(params), ...(locale ? { locale } : {}), ...(where ? { where } : {}),
        stage, ...(params.has('search') ? { search: params.get('search')! } : {}),
        ...(sort || !params.has('search') ? { sort: sort ?? ['-updatedAt'] } : {}), pagination: pagination ?? true, context: dashboardContext })
      const projectionFields = selectedFields ?? roleReadFields
      const items: readonly ManagementDocumentListItem[] = roleReadFields ? result.results.map(document =>
        projectRoleDocument(model.id, document, compiledModel.fields.filter(field => projectionFields!.includes(field.name)), fieldPermissions!) as ManagementDocumentListItem
      ) : selectedFields ? result.results.map(document => {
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
      }) : result.results
      const withCapabilities = await Promise.all(items.map(async item => ({ ...item,
        recordCapabilities: await recordCapabilities(model.id, item.id, locale, stage),
      })))
      const response: ManagementDocumentListResponse = { contractVersion: 1, results: withCapabilities, pagination: result.pagination }
      return context.json(response)
    } catch (error) { return handleError(context, error) }
  })

  // The write grant alone does not authorize evaluating a projected working copy.
  async function canReadRevision(request: Request, locale: string | undefined) {
    const actor = currentActor()
    if (!actor) return false
    if (actor.type === 'user' && actor.superAdmin) return true
    const url = new URL(request.url)
    url.search = '?stage=draft'
    if (locale) url.searchParams.set('locale', locale)
    const read = new Request(url)
    const decision = actor.type === 'user'
      ? await managementPolicy.authorizeRoleManagement(read, 'GET', actor)
      : await managementPolicy.authorizeRestricted(read, 'GET', actor)
    return decision.allowed
  }

  async function managementDocument(model: DashboardModel, id: string, locale: string | undefined, stage: 'draft' | 'published') {
    const document = await runtime.api.findById({ model: model.id, id: id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
    if (!document) return
    const readActor = currentActor()
    const compiledModel = runtime.schema.models.find(candidate => candidate.id === model.id)!
    const fieldPermissions = actorFieldPermissions(readActor, model.id, compiledModel, runtime.schema.models)
    const roleReadFields = fieldPermissions
      ? roleReadableFields(model.id, compiledModel.fields, fieldPermissions)
      : undefined
    const capabilities = await recordCapabilities(model.id, document.id, locale, stage)
    const projected = roleReadFields
      ? projectRoleDocument(model.id, document, compiledModel.fields.filter(field => roleReadFields.includes(field.name)), fieldPermissions!) as typeof document
      : document
    const response: ManagementDocumentResponse = { contractVersion: 1, document: { ...projected, recordCapabilities: capabilities } as typeof document }
    const tag = stage === 'draft' ? documentValidator(model.id, id, locale, document.version, response) : undefined
    return { response, tag, version: document.version }
  }

  app.get('/api/admin/management/v1/models/:model/documents/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const params = requireSearch(context.req.url, ['locale', 'stage'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const current = await managementDocument(model, context.req.param('id'), locale, stage)
      if (!current) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested document does not exist.')
      if (current.tag) context.header('ETag', current.tag)
      return context.json(current.response)
    } catch (error) { return handleError(context, error) }
  })

  async function managementSingleton(model: DashboardModel, locale: string | undefined, stage: 'draft' | 'published') {
    const document = await runtime.api.get({ model: model.id, stage, ...(locale ? { locale } : {}), context: dashboardContext })
    if (!document) return
    const actor = currentActor()
    const compiledModel = runtime.schema.models.find(candidate => candidate.id === model.id)!
    const fieldPermissions = actorFieldPermissions(actor, model.id, compiledModel, runtime.schema.models)
    const projected = fieldPermissions
      ? projectRoleDocument(model.id, document, compiledModel.fields.filter(field => roleReadableFields(model.id, [field], fieldPermissions).includes(field.name)), fieldPermissions) as typeof document
      : document
    const response: ManagementDocumentResponse = { contractVersion: 1, document: projected }
    const tag = stage === 'draft' ? documentValidator(model.id, document.id, locale, document.version, response) : undefined
    return { response, tag, version: document.version, id: document.id }
  }

  app.get('/api/admin/management/v1/models/:model/singleton', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.singleton) throw new OperationError('INVALID_OPERATION', 'This model is a collection.')
      const params = requireSearch(context.req.url, ['locale', 'stage'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const locale = await requestedLocale(model, params.get('locale') ?? undefined, runtime)
      const current = await managementSingleton(model, locale, stage)
      if (!current) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested singleton is unavailable.')
      if (current.tag) context.header('ETag', current.tag)
      return context.json(current.response)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/management/v1/models/:model/singleton', async context => {
    const condition = context.req.raw.headers.get('if-match')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.singleton) throw new OperationError('INVALID_OPERATION', 'This model is a collection.')
      const body = await managementBody(context.req.raw, 'documentUpdate')
      const scope = body.scope
      if (scope === 'shared' && body.locale !== undefined) throw new OperationError('INVALID_OPERATION', 'Shared edits must omit locale.')
      const locale = scope === 'shared' ? undefined : await requestedLocale(model, scope === 'localized' ? requiredString(body.locale, 'locale') : optionalString(body.locale, 'locale'), runtime)
      if (condition !== null && !await canReadRevision(context.req.raw, locale))
        return errorResponse(context, 403, 'FORBIDDEN', 'Conditional edits require read access to the working document.')
      const current = condition === null ? undefined : await managementSingleton(model, locale, 'draft')
      if (condition !== null && (!current || !matchesRevision(condition, current.tag) ||
          (body.expectedVersion !== undefined && body.expectedVersion !== current.version))) {
        return errorResponse(context, 412, 'CONCURRENCY_CONFLICT', 'Reload the document before editing.')
      }
      const expectedVersion = current?.version ?? body.expectedVersion
      // Bind a conditional update to the exact parent read above, never to the create path.
      const document = await runtime.api.update({ model: model.id, ...(current ? { id: current.id } : {}), ...(locale ? { locale } : {}), ...(scope ? { scope } : {}),
        data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion === undefined ? {} : { expectedVersion }), context: dashboardContext })
      return context.json({ contractVersion: 1, result: managementMutationResult(model.id, document) } satisfies ManagementDocumentMutationResponse)
    } catch (error) {
      if (condition !== null && error instanceof OperationError && error.code === 'CONCURRENCY_CONFLICT')
        return errorResponse(context, 412, error.code, 'Reload the document before editing.')
      return handleError(context, error)
    }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/localization', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', 'This model does not have localized content.')
      const params = requireSearch(context.req.url, ['stage'])
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const workspace = await runtime.api.getLocalization({ model: model.id, id: context.req.param('id'), stage, context: dashboardContext })
      if (!workspace) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'The requested document is unavailable.')
      return context.json({ contractVersion: 1, workspace: partialReader(model.id)?.workspace(workspace) ?? workspace } satisfies ManagementDocumentLocalizationResponse)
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
      if (!model.lifecycle?.revisions) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have revision history.`)
      const params = requireSearch(context.req.url, ['locale', 'pagination'])
      const locale = params.has('locale') ? await resolveLocale(model, params.get('locale')!, runtime) : undefined
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100) ?? true
      const result = await runtime.api.findRevisions({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), pagination, includeSummaries: true, context: dashboardContext })
      return context.json({ contractVersion: 1, result })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/management/v1/models/:model/documents/:id/revisions/:revisionId', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.lifecycle?.revisions) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not have revision history.`)
      const revision = await runtime.api.findRevision({ model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId'), context: dashboardContext })
      if (!revision) return errorResponse(context, 404, 'REVISION_NOT_FOUND', 'Revision does not exist for this document.')
      return context.json({ contractVersion: 1, revision })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/management/v1/models/:model/documents/:id/revisions/:revisionId/restore', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.lifecycle?.revisions) throw new OperationError('PUBLISHING_DISABLED', `Model "${model.id}" does not support revision restoration.`)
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
      const params = requireSearch(context.req.url, ['model', 'q', 'pagination'])
      const model = params.get('model')
      if (model) requireModel(models, model)
      const query = params.get('q')
      if (query && query.length > 120) throw new OperationError('QUERY_VALIDATION_ERROR', 'q must be at most 120 characters.')
      const pagination = readPaginationParameter(params, runtime.config.pagination, 25) ?? true
      const result = await runtime.api.listTrash({ ...(model ? { model } : {}), ...(query ? { query } : {}), pagination, context: dashboardContext })
      const entries = await Promise.all(result.results.map(async entry => ({ ...entry,
        recordCapabilities: await recordCapabilities(entry.model, entry.id, undefined, 'draft', true),
      })))
      const response: ManagementTrashResponse = { contractVersion: 1, ...result, results: entries }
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
    const condition = context.req.raw.headers.get('if-match')
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.upload) throw new OperationError('INVALID_OPERATION', 'Use the media metadata operation with an expected timestamp.')
      const body = await managementBody(context.req.raw, 'documentUpdate')
      const scope = body.scope
      if (scope !== undefined && scope !== 'shared' && scope !== 'localized') throw new OperationError('INVALID_OPERATION', 'scope must be "shared" or "localized".')
      if (scope === 'shared' && body.locale !== undefined) throw new OperationError('INVALID_OPERATION', 'Shared edits must omit locale.')
      const locale = scope === 'shared' ? undefined : await requestedLocale(model, scope === 'localized' ? requiredString(body.locale, 'locale') : optionalString(body.locale, 'locale'), runtime)
      if (condition !== null && !await canReadRevision(context.req.raw, locale))
        return errorResponse(context, 403, 'FORBIDDEN', 'Conditional edits require read access to the working document.')
      let revision = body.expectedVersion
      if (condition !== null) {
        const current = await managementDocument(model, context.req.param('id'), locale, 'draft')
        if (!current || !matchesRevision(condition, current.tag) || (revision !== undefined && revision !== current.version))
          return errorResponse(context, 412, 'CONCURRENCY_CONFLICT', 'Reload the document before editing.')
        // The Local API compares again under the transaction's document lock.
        revision = current.version
      }
      const expectedVersion = requiredVersion(revision, model.publishing)
      const input: ManagementDocumentUpdateInput = { ...(locale ? { locale } : {}), ...(scope ? { scope } : {}),
        data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion === undefined ? {} : { expectedVersion }),
        ...(Array.isArray(body.selectionMappingKeys) ? { selectionMappingKeys: body.selectionMappingKeys as string[] } : {}),
        ...(Array.isArray(body.selectionMappings) ? { selectionMappings: body.selectionMappings as NonNullable<ManagementDocumentUpdateInput['selectionMappings']> } : {}) }
      const id = context.req.param('id')
      const authorizeSelectionMapping = input.selectionMappings?.length
        ? await authorizeCommentMapping(context.req.raw, model.id, id) : undefined
      const document = await runtime.api.update({ model: model.id, id, ...input, context: dashboardContext,
        ...(authorizeSelectionMapping ? { authorizeSelectionMapping } : {}) })
      const response: ManagementDocumentMutationResponse = { contractVersion: 1, result: managementMutationResult(model.id, document) }
      return context.json(response)
    } catch (error) {
      if (condition !== null && error instanceof OperationError && error.code === 'CONCURRENCY_CONFLICT')
        return errorResponse(context, 412, error.code, 'Reload the document before editing.')
      return handleError(context, error)
    }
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
      const result = await changeCollection(model, body as unknown as Record<string, unknown>, step === 'execute', activeDashboardContext(runtime))
      return context.json({ contractVersion: 1, ...result } satisfies ManagementCollectionChangeResponse)
    } catch (error) { return handleError(context, error) }
  })

  const transferOwner = () => {
    const actor = currentActor()
    if (actor?.type !== 'user') throw new OperationError('TRANSFER_ACCESS_DENIED', 'Background transfers require a signed-in editor.')
    return actor.id.replace(/^user:/, '')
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
        if (!runtime.importExport) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Import/export is not enabled.')
        const background = action === 'import-job' ? runtime.importExportBackground : undefined
        if (action === 'import-job' && !background) return errorResponse(context, 503, 'CAPABILITY_NOT_CONFIGURED', 'Background import/export requires persistent Jobs and private, durable providers.storage.private.')
        const model = requireModel(models, context.req.param('model'))
        const form = await boundedTransferForm(context.req.raw, 17 * 1024 * 1024)
        const file = form.get('file')
        if (!(file instanceof File)) throw new OperationError('INVALID_OPERATION', 'Choose one transfer file.')
        const locale = context.req.query('locale') === undefined ? undefined : canonicalLocaleCode(context.req.query('locale'))
        const config = action === 'inspect' ? undefined : parseTransferConfig(form.get('config'))
        const bytes = new Uint8Array(await file.arrayBuffer())
        const authorization = importExportAuthorization(runtime, dashboardContext, currentActor(), model.id, locale, 'draft', 'import')
        if (action === 'inspect') {
          await authorization.assertModel({ model: model.id, ...(locale ? { locale } : {}), operation: 'write' })
          return context.json({ contractVersion: 1, ...await runtime.importExport.inspect({ bytes, filename: file.name }) })
        }
        const selectedLocale = config?.locale ?? locale
        const request = { bytes, filename: file.name, model: model.id, ...(config?.worksheet ? { worksheet: config.worksheet } : {}), ...(config?.mapping ? { mapping: config.mapping } : {}), ...(config?.idColumn ? { idColumn: config.idColumn } : {}), ...(config?.localeColumn ? { localeColumn: config.localeColumn } : {}), ...(selectedLocale ? { locale: selectedLocale } : {}), mode: config!.mode, ...(config?.matchField ? { matchField: config.matchField } : {}), ...(config?.emptyCell ? { emptyCell: config.emptyCell } : {}), authorization }
        const actor = currentActor()
        const principal = JSON.stringify([actor?.type, actor?.id])
        if (action === 'validate') {
          const subset = form.get('reviewItems')
          if (subset !== null && (typeof subset !== 'string' || subset.length > 10000 || !/^[1-9]\d{0,3}(?:,[1-9]\d{0,3})*$/.test(subset)))
            throw new OperationError('INVALID_OPERATION', 'Invalid review selection.')
          let reviewId: string | undefined
          const result = await runtime.importExport.validate({ ...request, ...(subset ? { items: subset.split(',').map(Number) } : {}), captureReview(review) {
            if (!actor?.id) return
            const now = Date.now()
            for (const [id, entry] of reviews) if (entry.expires <= now) reviews.delete(id)
            if (reviews.size >= 128) reviews.delete(reviews.keys().next().value!)
            reviewId = crypto.randomUUID()
            reviews.set(reviewId, { actor: principal, expires: now + 15 * 60_000, review })
          } })
          return context.json({ contractVersion: 1, ...result, ...(reviewId ? { reviewId } : {}) })
        }
        // Direct callers may import without a preview. A submitted review must never fall back to that mode.
        const token = form.get('reviewId')
        const saved = typeof token === 'string' ? reviews.get(token) : undefined
        if (token !== null && (!saved || saved.actor !== principal || saved.expires <= Date.now()))
          throw new OperationError('CONCURRENCY_CONFLICT', 'The import review is unavailable. Validate the file again.')
        if (typeof token === 'string') reviews.delete(token)
        const reviewed = saved ? { ...request, review: saved.review } : request
        if (background) {
          const job = await background.enqueueImport({ ...reviewed, ownerId: transferOwner() })
          return context.json({ contractVersion: 1, job }, 202)
        }
        const result = await runtime.importExport.importFile({ ...reviewed, context: dashboardContext, signal: context.req.raw.signal })
        return context.json({ contractVersion: 1, ...result })
      } catch (error) { return handleError(context, error) }
    })
  }
  for (const action of ['export', 'export-job'] as const) app.post(`/api/admin/management/v1/models/:model/content-transfer/${action}`, async context => {
    try {
      if (!runtime.importExport) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Import/export is not enabled.')
      const background = action === 'export-job' ? runtime.importExportBackground : undefined
      if (action === 'export-job' && !background) return errorResponse(context, 503, 'CAPABILITY_NOT_CONFIGURED', 'Background import/export requires persistent Jobs and private, durable providers.storage.private.')
      const model = requireModel(models, context.req.param('model'))
      const input = await managementBody(context.req.raw, 'exportContent')
      if (input.scope === 'selected' && !input.ids?.length) throw new OperationError('INVALID_OPERATION', 'Select one or more documents for selected export.')
      if (input.scope !== 'selected' && input.ids) throw new OperationError('INVALID_OPERATION', 'Document IDs are only valid for selected export.')
      const locale = input.locale ?? (context.req.query('locale') === undefined ? undefined : canonicalLocaleCode(context.req.query('locale')))
      const authorization = importExportAuthorization(runtime, dashboardContext, currentActor(), model.id, locale, input.stage ?? 'draft', 'export')
      const compiled = runtime.schema.models.find(candidate => candidate.id === model.id)!
      const grants = actorFieldPermissions(currentActor(), model.id, compiled, runtime.schema.models)
      if (grants) {
        const filters = input.scope === 'filtered' && input.where ? [...whereFieldNames(input.where, compiled.fields)] : []
        const queryPaths = (input.sort ?? []).map(path => path.replace(/^-/, ''))
        if (filters.some(path => !['id', 'createdAt', 'updatedAt'].includes(path) && !isRoleQueryablePath(model.id, compiled.fields, path, grants, true)) ||
          queryPaths.some(path => !['id', 'createdAt', 'updatedAt'].includes(path) && !isRoleQueryablePath(model.id, compiled.fields, path, grants))) {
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
      const exported = await runtime.importExport.exportFile({ ...request, authorization })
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
      const job = await runtime.importExportBackground?.get(transferJobIdentity(context.req.param('id')))
      return job ? context.json({ contractVersion: 1, job }) : errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Transfer unavailable.')
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/management/v1/content-transfer/jobs/:id/cancel', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      await managementBody(context.req.raw, 'jobAction')
      const transfer = runtime.importExportBackground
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
      const file = await runtime.importExportBackground?.download(transferJobIdentity(context.req.param('id')))
      if (!file) return errorResponse(context, 404, 'OPERATION_NOT_FOUND', 'Transfer artifact unavailable.')
      return new Response(file.body, { headers: { 'cache-control': 'private, no-store', 'content-type': file.contentType,
        'content-length': String(file.size), 'x-content-type-options': 'nosniff',
        ...(file.count === undefined ? {} : { 'x-aonida-exported-count': String(file.count) }),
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

  // First-run provisioning. Setup is available in development only until the first
  // administrator exists: from then on both routes answer 409, so an old token is never ongoing access.
  const allowSetupAttempt = attemptLimiter(10, 60_000)
  const setupAdministrator = (value: unknown) => {
    if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', 'Provide the Super Admin name, email and password.')
    assertKeys(value, ['name', 'email', 'password'])
    return { name: requiredString(value.name, 'name'), email: requiredString(value.email, 'email'), password: requiredString(value.password, 'password') }
  }
  // Fresh installation: project, first locale and first administrator.
  if (!setupDisabled) app.post('/api/admin/setup', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      if (!allowSetupAttempt(setupPeer(context) ?? 'local')) return errorResponse(context, 429, 'RATE_LIMITED', 'Too many setup attempts. Wait a minute.')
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
      await authentication.provisionSuperAdmin(administrator, async () => {
        try {
          await runtime.project.initialize({ projectName, locale })
        } catch (error) {
          if (error instanceof OperationError && (error.code === 'INVALID_OPERATION' || error.code === 'INVALID_LOCALIZATION')) {
            throw new ProvisioningError('INVALID', error.message)
          }
          throw error
        }
      })
      return context.json({ provisioned: true })
    } catch (error) { return provisioningFailure(context, error) }
  })

  // Existing initialized project that has no administrator yet: provisions the account without touching project, locales or content.
  if (!setupDisabled) app.post('/api/admin/setup/administrator', async context => {
    context.header('Cache-Control', 'no-store')
    try {
      if (!allowSetupAttempt(setupPeer(context) ?? 'local')) return errorResponse(context, 429, 'RATE_LIMITED', 'Too many setup attempts. Wait a minute.')
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['administrator'])
      const administrator = setupAdministrator(body.administrator)
      if (!(await runtime.project.get()).initialized) return errorResponse(context, 409, 'PROJECT_NOT_INITIALIZED', 'Initialize the project first.')
      await authentication.provisionSuperAdmin(administrator)
      return context.json({ provisioned: true })
    } catch (error) { return provisioningFailure(context, error) }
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
      assertKeys(body, ['label', 'direction', 'flag', 'group', 'fallback'])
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
    const actorId = currentActor()?.id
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
      const params = requireSearch(context.req.url, ['q', 'locale', 'stage', 'workspace', 'scope', 'model', 'pagination'])
      const stage = params.get('stage')
      if (stage !== 'draft' && stage !== 'published') throw new OperationError('QUERY_VALIDATION_ERROR', 'stage must be draft or published.')
      const locale = params.get('locale') ?? undefined
      const scope = params.get('scope') ?? 'all'
      if (scope !== 'all' && scope !== 'media') throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid search scope.')
      const selected = params.get('model')?.split(',')
      const result = await runtime.authorizedSearch({
        pagination: readPaginationParameter(params, runtime.config.pagination, 50) ?? (runtime.config.contentAPI?.cursorSecret ? { mode: 'cursor' } : true),
        query: params.get('q') ?? '', stage, ...(selected ? { model: selected } : {}),
        ...(locale !== undefined ? { locale } : {}),
        signal: context.req.raw.signal,
      }, { scope, allLocales: workspaceRequested(params.get('workspace') ?? undefined) })
      const actor = currentActor()
      const term = params.get('q')?.trim()
      const tags = !selected && scope === 'all' && term && /[\p{L}\p{N}]/u.test(term) && actor?.type === 'user' && (actor.superAdmin || actor.permissions.includes('tags:read'))
        ? (await runtime.tags({ action: 'list', search: term, pagination: { limit: Math.min(5, runtime.config.pagination?.maxLimit ?? 5) } }, actor, 'studio')).results.map(({ id, name }) => ({ id, name })) : undefined
      return context.json({ ...result, ...(tags?.length ? { tags } : {}), results: result.results.map(hit => ({
        kind: hit.kind, model: hit.model, id: hit.id, title: hit.title, collection: models.get(hit.model)!.label,
        singleton: hit.kind === 'singleton', stage, ...(hit.locale ? { locale: hit.locale } : {}),
      })) })
    } catch (error) {
      if (context.req.raw.signal.aborted) return new Response(null, { status: 499 })
      if (isOperationError(error) && error.code === 'QUERY_VALIDATION_ERROR')
        return context.json({ error: operationErrorBody(error) }, 400)
      if (isOperationError(error) && (error.code === 'SEARCH_TIMEOUT' || error.code === 'SEARCH_INCOMPLETE' || error.code === 'SEARCH_INDEX_INCOMPLETE' || error.code === 'SEARCH_UNAVAILABLE')) {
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
            ? (await runtime.api.find({ model: model.id, ...(locale ? { locale } : {}), allLocales: true, stage, where: { id: { eq: ref.id } }, pagination: { limit: 1 }, context: dashboardContext })).results[0] ?? null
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
      const scoped = await commentAccess(context.req.raw, model.id, stage)
      if (!scoped) return errorResponse(context, 403, 'FORBIDDEN', 'You do not have access to these comments.')
      const body = context.req.method === 'POST' ? await readObjectBody(context.req.raw) : undefined
      return context.json(await discussion(discussionServices, scoped, { model: model.id, id: context.req.param('id'), stage },
        new URL(context.req.url).searchParams, dashboardContext, body))
    } catch (error) { return handleError(context, error) }
  })

  const editorUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  app.get('/api/admin/account/team-activity', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const viewer = humanIssuer()
      const people = await runtime.database?.accessControl?.teamActivity?.(viewer) ?? []
      return context.json({ viewer: 'user:' + viewer, people })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/account/avatar/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const id = context.req.param('id')
      if (!editorUuid.test(id) || !avatars) return context.notFound()
      const avatar = await runtime.database?.accessControl?.avatar?.(humanIssuer(), id)
      if (!avatar || avatar.storage !== avatars.id || !['image/png', 'image/jpeg'].includes(avatar.type)) return context.notFound()
      const object = await avatars.get({ key: avatar.key })
      if (!object) return context.notFound()
      return new Response(object.body, { headers: { 'Content-Type': avatar.type, 'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } })
    } catch (error) { return handleError(context, error) }
  })
  app.on(['POST', 'DELETE'], '/api/admin/account/avatar', async context => {
    try {
      const userId = humanIssuer()
      const store = runtime.database?.accessControl
      if (!store?.replaceAvatar || !avatars) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Private avatar storage is unavailable.')
      const params = requireSearch(context.req.url, ['expected', 'x', 'y'])
      const expected = params.get('expected')
      if (!expected || expected !== 'none' && !editorUuid.test(expected))
        throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the profile before changing the avatar.')
      let next = null
      if (context.req.method === 'POST') {
        const stream = context.req.raw.body
        const focalPoint = { x: Number(params.get('x') ?? 0.5), y: Number(params.get('y') ?? 0.5) }
        if (!stream || !Object.values(focalPoint).every(n => Number.isFinite(n) && n >= 0 && n <= 1))
          throw new OperationError('INVALID_OPERATION', 'Choose a valid avatar crop.')
        const image = await createImageThumbnail(await readBlobWithinLimit(stream, 5 * 1024 * 1024), focalPoint)
        const id = crypto.randomUUID()
        const stored = await avatars.put({ key: 'avatar-' + id, filename: image.type === 'image/png' ? 'avatar.png' : 'avatar.jpg',
          contentType: image.type, body: image.stream(), maxBytes: 65536, width: 64, height: 64 })
        next = { id, key: stored.key, storage: avatars.id, type: image.type }
      }
      const result = await store.replaceAvatar(userId, expected === 'none' ? null : expected, next)
      if (!result) {
        if (next) await avatars.delete(next.key)
        throw new OperationError('CONCURRENCY_CONFLICT', 'Your avatar changed. Reload the profile.')
      }
      const previous = result.previous
      if (previous && previous.storage === avatars.id && previous.key !== next?.key) await avatars.delete(previous.key)
      return context.json({ avatar: next?.id ?? null })
    } catch (error) { return handleError(context, error) }
  })

  function editorIdentity(value: unknown) {
    const actor = currentActor()
    const sessionId = actor?.type === 'user' && authentication.sessionId(actor)
    if (!sessionId || !actor || actor.type !== 'user') throw new OperationError('RECORD_ACCESS_DENIED', 'Sign in to edit.')
    if (!isRecord(value) || typeof value.clientId !== 'string' || !editorUuid.test(value.clientId))
      throw new OperationError('INVALID_OPERATION', 'Invalid editor identity.')
    const fences = value.fences ?? {}
    if (!isRecord(fences) || Object.entries(fences).some(([key, token]) => key.length > 4096 || typeof token !== 'string' || !editorUuid.test(token)))
      throw new OperationError('INVALID_OPERATION', 'Invalid field proof.')
    return { administrator: actor.superAdmin, releaseOnSave: value.releaseOnSave === true, clientId: value.clientId, sessionId, userId: actor.id.replace(/^user:/, ''), fences: fences as Record<string, string> }
  }

  async function lockEditorAccess(db: import('aonida/database').DatabaseTransaction, editor: ReturnType<typeof editorIdentity>) {
    const actor = currentActor()
    const access = db.accessControl
    if (!access || !db.leases || actor?.type !== 'user') throw new OperationError('RECORD_ACCESS_DENIED', 'Editing is unavailable.')
    // The session query locks the protected administrator grant directly.
    if (actor.superAdmin) return db.leases
    const live = await runtime.accessManagement.resolveUser(editor.userId, {
      getUserAuthorization: id => access.getUserAuthorization(id, 'share'),
    })
    if (!live || live.status !== 'active' || live.superAdmin !== actor.superAdmin ||
        !actor.superAdmin && (actor.permissions.some(id => !live.permissions.includes(id)) ||
          (actor.roles ?? []).some(id => !live.roles.some(role => role.id === id))))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Editing permissions changed.')
    return db.leases
  }

  app.post('/api/admin/models/:model/field-options', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const compiled = runtime.schema.models.find(item => item.id === model.id)
      const actor = currentActor()
      const denied = () => new OperationError('RECORD_ACCESS_DENIED', 'Field options are unavailable.')
      if (!compiled || compiled.upload || actor?.type !== 'user' || !canReadEditorialDocument(actor, compiled, 'draft') ||
          !['create', 'update'].some(action => authorizeHumanPermissions(actor,
            ['documents:write', 'model.' + permissionSegment(model.id) + ':' + action]).allowed)) throw denied()
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['field', 'locale', 'values'])
      const field = optionField(compiled.fields, requiredString(body.field, 'field'))
      if (!field || field.readOnly || field.sensitive) throw denied()
      if (!actor.superAdmin) {
        const grants = roleFieldScope(compiled, runtime.schema.models, actor.permissions)
        const owner = compiled.fields.find(item => item.name === field.path.split(/[.[{]/)[0])
        if (!owner || !roleHasEveryFieldGrant(model.id, [owner], grants, 'read') ||
            !roleHasEveryFieldGrant(model.id, [owner], grants, 'write') ||
            field.dependsOn?.some(key => (key.startsWith('$root.') || field === owner) &&
              !isRoleQueryablePath(model.id, compiled.fields, key.replace(/^\$root\./, ''), grants))) throw denied()
      }
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const scope = runtime.fieldRuntime()
      const modules = scope?.modulesFor?.(model.id, field.path)
      const load = () => requestedOptions(field, body.values, {
        model: model.id, actor: Object.freeze({ type: actor.type, id: actor.id }), locale,
        signal: context.req.raw.signal, app: modules ? Object.freeze({ modules }) : undefined,
      })
      const choices = await (scope?.runFor ? scope.runFor(model.id, field.path, load) : load())
      return context.json({ options: choices.map(choice => ({ value: choice.value,
        label: resolveDashboardText(choice.label, locale ?? 'en') ?? choice.value })) })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/documents/:id/coordination', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const compiled = runtime.schema.models.find(item => item.id === model.id)
      const ref = { model: model.id, id: readHierarchyId(context.req.param('id'), 'id') }
      const actor = currentActor()
      if (!compiled || compiled.upload || actor?.type !== 'user' || !canReadEditorialDocument(actor, compiled, 'draft') ||
          !authorizeHumanPermissions(actor, ['documents:write', `model.${permissionSegment(model.id)}:update`]).allowed)
        throw new OperationError('RECORD_ACCESS_DENIED', 'Editing is unavailable.')
      const body = await readObjectBody(context.req.raw)
      if (body.action === 'acquire' || body.action === 'sync') requireLifecycleAction(compiled, 'update')
      assertKeys(body, ['clientId', 'action', 'paths', 'fences', 'locale'])
      const editor = editorIdentity(body)
      const action = body.action
      if (action !== 'acquire' && action !== 'sync' && action !== 'release' && action !== 'leave')
        throw new OperationError('INVALID_OPERATION', 'Unknown editor action.')
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const grants = actor.superAdmin ? undefined : roleFieldScope(compiled, runtime.schema.models, actor.permissions)
      const allowed = new Map<string, string[]>()
      function visit(fields: readonly CompiledField[], parent: string[] = []) {
        for (const field of fields) {
          const path = [...parent, field.name]
          if (field.readOnly || field.identifierFrom || grants && (!roleReadPermission(model.id, field.path, grants) ||
              !grants.includes(fieldPermissionId(model.id, field.path, 'write')))) continue
          if (field.type === 'group') visit(field.fields ?? [], path)
          else if ((!field.localized || locale) && (!grants ||
            roleHasEveryFieldGrant(model.id, [field], grants, 'write', parent.join('.')) &&
            roleHasEveryFieldGrant(model.id, [field], grants, 'read', parent.join('.'))))
            allowed.set(JSON.stringify([field.localized ? locale : null, field.path]), path)
        }
      }
      visit(compiled.fields)
      const requested = body.paths ?? []
      if (!Array.isArray(requested) || requested.length > allowed.size || action === 'acquire' && !requested.length)
        throw new OperationError('INVALID_OPERATION', 'Choose editable fields.')
      const keys = new Map([...allowed].map(([key, path]) => [JSON.stringify(path), key]))
      const paths = requested.map(path => {
        const key = keys.get(JSON.stringify(path))
        if (!key) throw new OperationError('RECORD_ACCESS_DENIED', 'This field is unavailable.')
        return key
      })
      if (new Set(paths).size !== paths.length || Object.keys(editor.fences).some(key => !allowed.has(key)))
        throw new OperationError('INVALID_OPERATION', 'Invalid editor fields.')
      const result = await runtime.api.transaction(async (api, db) => {
        const store = await lockEditorAccess(db, editor)
        await store.verify(editor)
        if (!db.integrity) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Editing is unavailable.')
        await db.integrity.lock(ref, true)
        const record = { ...ref, ...(locale ? { locale } : {}), stage: 'draft' as const, context: dashboardContext }
        await api.assertRecordAccess({ ...record, operation: 'read' })
        await api.assertRecordAccess({ ...record, operation: 'update' })
        const version = await db.lockLifecycleDocument(ref)
        const rows = await store.coordinate(ref, editor, action, paths)
        const participants = new Map<string, { id: string; name: string }>()
        const leases = rows.flatMap(({ participant, ...row }) => {
          const path = allowed.get(row.key)
          if (!path) return []
          if (!row.fence) participants.set(participant.id, participant)
          const mine = Boolean(row.fence)
          const sameAccount = participant.id === 'user:' + editor.userId
          return [{ ...row, path, mine,
            ...(!mine ? { holder: { sameAccount, ...(!sameAccount ? { name: participant.name } : {}) } } : {}) }]
        })
        return { version, leases, participants: [...participants.values()], now: new Date().toISOString() }
      })
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.on(['GET', 'POST', 'DELETE'], '/api/admin/models/:model/documents/:id/presence', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const actor = currentActor()
      const compiled = runtime.schema.models.find(candidate => candidate.id === model.id)
      const sessionId = actor?.type === 'user' ? options.authentication.sessionId(actor) : undefined
      const store = runtime.database?.documents.comments
      if (!actor || actor.type !== 'user' || !compiled || !sessionId || !store || !canReadEditorialDocument(actor, compiled, 'draft')) {
        return errorResponse(context, 403, 'FORBIDDEN', 'You do not have access to editor presence for this document.')
      }
      const documentId = context.req.param('id')
      const clientIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      const body = context.req.method === 'GET' ? undefined : await readObjectBody(context.req.raw)
      let locale: string | null
      if (context.req.method === 'GET') {
        locale = context.req.query('locale') ?? null
      } else if (context.req.method === 'DELETE') {
        if (Object.keys(body!).some(key => !['clientId', 'locale'].includes(key)) || typeof body!.clientId !== 'string' || !clientIdPattern.test(body!.clientId) ||
            !(body!.locale === null || typeof body!.locale === 'string')) {
          throw new OperationError('INVALID_OPERATION', 'Invalid editor presence request.')
        }
        locale = body!.locale as string | null
      } else {
        if (Object.keys(body!).some(key => !['clientId', 'locale', 'fieldPath'].includes(key)) ||
            typeof body!.clientId !== 'string' || !clientIdPattern.test(body!.clientId) ||
            !(body!.locale === null || typeof body!.locale === 'string') ||
            !(body!.fieldPath === undefined || body!.fieldPath === null || Array.isArray(body!.fieldPath) && body!.fieldPath.length <= 32 && body!.fieldPath.every(part => typeof part === 'string' && part.length > 0 && part.length <= 160))) {
          throw new OperationError('INVALID_OPERATION', 'Invalid editor presence request.')
        }
        locale = body!.locale as string | null
      }
      const project = await runtime.project.get()
      if (model.localization === 'none' ? locale !== null : locale === null || !effectiveModelLocales(compiled, project).includes(locale)) {
        throw new OperationError('INVALID_LOCALIZATION', 'Choose a supported locale for this document.')
      }
      const document = await runtime.api.findById({ model: model.id, id: documentId, ...(locale ? { locale } : {}), stage: 'draft', context: dashboardContext })
      if (!document) return errorResponse(context, 404, 'NOT_FOUND', 'The document is unavailable.')
      if (context.req.method === 'GET') {
        await store.prunePresence()
        return context.json({ items: await store.presence({ model: model.id, id: documentId }) })
      }
      if (context.req.method === 'DELETE') {
        await store.leave({ model: model.id, id: documentId, actorId: actor.id, sessionId, clientId: body!.clientId as string })
        return context.json({ ok: true })
      }
      const writable = authorizeHumanPermissions(actor, ['documents:write', `model.${permissionSegment(model.id)}:update`]).allowed
      if (!writable) return errorResponse(context, 403, 'FORBIDDEN', 'You do not have permission to edit this document.')
      const fieldPath = body!.fieldPath as string[] | null | undefined
      if (fieldPath?.length) {
        const shared = canReadCommentAnchor(actor, compiled, { scope: 'shared', path: fieldPath })
        const localized = locale !== null && canReadCommentAnchor(actor, compiled, { scope: 'localized', path: fieldPath, locale })
        if (!shared && !localized) return errorResponse(context, 403, 'FORBIDDEN', 'You do not have access to this editor field.')
      }
      const now = new Date()
      await store.heartbeat({ model: model.id, id: documentId, sessionId, clientId: body!.clientId as string,
        actor: { id: actor.id, name: actor.name }, locale, fieldPath: fieldPath?.length ? fieldPath : null,
        now, expiresAt: new Date(now.getTime() + 60_000) })
      await store.prunePresence()
      return context.json({ ok: true })
    } catch (error) { return handleError(context, error) }
  })

  async function readLocales(database: import('aonida/database').DatabaseTransaction) {
    const project = await database.localization?.read()
    if (!project) return undefined
    return {
      initialized: project.initialized,
      defaultLocale: project.defaultLocale,
      forModel: (model: CompiledModel) => effectiveModelLocales(model, project),
    }
  }
  const discussionServices = { schema: runtime.schema, api: runtime.api, notifications: runtime.notifications,
    ...(runtime.database && { database: runtime.database }), readLocales }
  const inbox = createInboxOperations(runtime.api, runtime.schema.models, runtime.notifications, readLocales)
  const inboxActor = () => {
    const actor = currentActor()
    return actor?.type === 'user' && /^user:[A-Za-z0-9_-]{1,128}$/.test(actor.id) ? actor : undefined
  }
  const inboxScope = async (actor: HumanActor, request: Request) => ({
    actor, context: activeDashboardContext(runtime), comments: await options.comments?.(request, actor),
  })
  app.get('/api/admin/notifications/types', context => {
    context.header('Cache-Control', 'private, no-store')
    if (!inboxActor()) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
    return context.json({ types: runtime.notifications.types, categories: runtime.notifications.categories })
  })
  app.get('/api/admin/notifications', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = inboxActor()
      if (!actor) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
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
      const page = await inbox.list(await inboxScope(actor, context.req.raw), {
        ...(category ? { category } : {}), ...(type ? { type } : {}), ...(unreadValue === 'true' ? { unread: true } : {}),
        ...(query.get('cursor') ? { cursor: query.get('cursor')! } : {}), limit,
      })
      return context.json(page)
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/notifications/:id', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = inboxActor()
      if (!actor) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
      const id = context.req.param('id')
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return errorResponse(context, 404, 'NOT_FOUND', 'Notification unavailable.')
      const { items: [item] } = await inbox.list(await inboxScope(actor, context.req.raw), { id, limit: 1 })
      return item ? context.json({ item }) : errorResponse(context, 404, 'NOT_FOUND', 'Notification unavailable.')
    } catch (error) { return handleError(context, error) }
  })
  app.post('/api/admin/notifications/read-state', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = inboxActor()
      if (!actor) return errorResponse(context, 403, 'FORBIDDEN', 'Notifications are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      const body = await readObjectBody(context.req.raw)
      if (body.action === 'allRead' && Object.keys(body).length === 1) {
        const changed = await inbox.markAllRead(await inboxScope(actor, context.req.raw))
        return context.json({ changed })
      }
      if ((body.action !== 'read' && body.action !== 'unread') || !Array.isArray(body.ids) || body.ids.length > 100 ||
          !body.ids.every(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) || Object.keys(body).some(key => !['action', 'ids'].includes(key))) {
        throw new OperationError('INVALID_OPERATION', 'Invalid notification read-state update.')
      }
      const ids = [...new Set(body.ids as string[])]
      const changed = await inbox.setRead(await inboxScope(actor, context.req.raw), ids, body.action === 'read')
      return context.json({ changed })
    } catch (error) { return handleError(context, error) }
  })
  app.get('/api/admin/notification-preferences', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = inboxActor()
      if (!actor) return errorResponse(context, 403, 'FORBIDDEN', 'Notification preferences are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      return context.json({ preferences: await inbox.preferences(actor) })
    } catch (error) { return handleError(context, error) }
  })
  app.put('/api/admin/notification-preferences', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = inboxActor()
      if (!actor) return errorResponse(context, 403, 'FORBIDDEN', 'Notification preferences are available to signed-in users only.')
      const store = runtime.database?.documents.notifications
      if (!store) return errorResponse(context, 501, 'NOTIFICATIONS_UNAVAILABLE', 'Notifications are not supported by this database adapter.')
      const body = await readObjectBody(context.req.raw)
      if (!Array.isArray(body.preferences) || body.preferences.length > 100 || Object.keys(body).some(key => key !== 'preferences')) throw new OperationError('INVALID_OPERATION', 'Invalid notification preferences.')
      const preferences = body.preferences.map(value => {
        if (!isRecord(value) || typeof value.category !== 'string' || !isNotificationTransport(value.channel) || typeof value.enabled !== 'boolean') throw new OperationError('INVALID_OPERATION', 'Invalid notification preference.')
        return { category: value.category, channel: value.channel, enabled: value.enabled } as const
      })
      await inbox.savePreferences(actor, preferences)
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
      const params = requireSearch(context.req.url, ['model', 'locale', 'workspace', 'stage', 'pagination', 'q', 'severity', 'category'])
      const model = requireModel(models, params.get('model') ?? '')
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const allLocales = workspaceRequested(params.get('workspace') ?? undefined)
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, params.get('locale') ?? undefined, runtime)
      const requestedPagination = readPaginationParameter(params, runtime.config.pagination, 10)
      const plan = normalizePagination(requestedPagination ?? { mode: 'page', limit: 10, total: true }, runtime.config.pagination, 10)
      if (plan.mode !== 'page' || !plan.total || plan.page > 1000) throw new OperationError('INVALID_PAGINATION', 'Health listings require numbered pagination with exact totals and a page no greater than 1000.')
      const search = params.get('q')?.trim() ?? ''
      if (search.length > 200 || search && !model.titleField) throw new OperationError('QUERY_VALIDATION_ERROR', 'Search requires a configured title field and at most 200 characters.')
      const severity = params.get('severity')
      if (severity !== null && severity !== 'blocking' && severity !== 'warning' && severity !== 'info') throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown issue severity.')
      const category = params.get('category')
      if (category && !['validation','relationships','localization','publication'].includes(category)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown health category.')
      const actor = currentActor()
      const definition = runtime.schema.models.find(item => item.id === model.id)
      const canInspect = (target: CompiledModel) => actor?.type === 'user' && (actor.superAdmin ||
        actor.permissions.includes('model.' + permissionSegment(target.id) + ':read') &&
        actor.permissions.includes(target.upload ? 'media:read' : 'documents:read') && !partialReader(target.id))
      if (!definition || !canInspect(definition) || definition.access?.read !== undefined)
        return errorResponse(context, 403, 'FORBIDDEN', 'This access scope does not support content health inspection.')
      const titleField = definition.fields.find(field => field.name === model.titleField && !field.encrypted && !field.sensitive)
      if (search && !titleField) throw new OperationError('QUERY_VALIDATION_ERROR', 'Title search unavailable.')
      return context.json(await runtime.readDocuments(async (api, db) => {
        const result = await api.find({ model: model.id, stage, pagination: { mode: 'page', page: plan.page, limit: plan.limit, total: true },
          ...(locale ? { locale, allLocales: stage === 'draft' || allLocales } : {}),
          ...(search && titleField ? { where: { [titleField.name]: { contains: search } } } : {}), context: dashboardContext })
        const project = result.results.length && definition.localization !== 'none' ? await db.localization?.read() : undefined
        const locales = project ? effectiveModelLocales(definition, project) : []
        const findings = await inspectHealthPage(db, api, runtime.schema, runtime.richText, definition, result.results.map(row => row.id),
          stage, locales, allLocales ? undefined : locale, dashboardContext, canInspect)
        const rows = result.results.flatMap(document => {
          const title = titleField && typeof document[titleField.name] === 'string' ? String(document[titleField.name]) : document.id
          const issues = findings.get(document.id)!.filter(issue => (!severity || issue.severity === severity) && (!category || healthCategory(issue) === category))
          return issues.length ? [{ id: document.id, title, issues }] : []
        })
        return { results: rows, pagination: result.pagination, evaluated: result.results.length }
      }))
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/trash', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const params = requireSearch(context.req.url, ['model', 'pagination', 'q', 'stage'])
      if (params.get('stage') === 'published') return errorResponse(context, 403, 'PERSPECTIVE_READ_ONLY', 'Trash requires the working perspective.')
      const model = params.get('model')
      if (model) requireModel(models, model)
      const query = params.get('q')
      if (query && query.length > 120) throw new OperationError('QUERY_VALIDATION_ERROR', 'Search must be at most 120 characters.')
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100)
      const result = await runtime.api.listTrash({ ...(model ? { model } : {}), ...(query ? { query } : {}), ...(pagination !== undefined ? { pagination } : {}), context: dashboardContext })
      const results = await Promise.all(result.results.map(async entry => ({ ...entry,
        recordCapabilities: await recordCapabilities(entry.model, entry.id, undefined, 'draft', true),
      })))
      return context.json({ ...result, results })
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
      assertKeys(body, ['model', 'filename', 'contentType', 'size', 'destination'])
      if (typeof body.size !== 'number' || !Number.isSafeInteger(body.size)) throw new OperationError('INVALID_OPERATION', 'The upload size is invalid.', { errorReason: 'uploadTooLarge' })
      const actor = currentActor()
      if (!actor) throw new OperationError('INVALID_OPERATION', 'An authenticated actor is required.')
      context.header('Cache-Control', 'private, no-store')
      const origin = options.origin ?? context.req.header('origin') ?? ''
      const apiBase = origin ? new URL(`${(options.apiPath ?? '/api').replace(/\/$/, '')}/`, origin).toString() : ''
      return context.json(await runtime.media.createUploadTransfer({ model: requiredString(body.model, 'model'), filename: requiredString(body.filename, 'filename'),
        ...(body.destination !== undefined && { destination: requiredString(body.destination, 'destination') }),
        contentType: requiredString(body.contentType, 'contentType'), size: body.size, subject: actor.id, origin: apiBase }), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/media/upload-intents/:model/:id/resume', async context => {
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['ticket'])
      const actor = currentActor()
      if (!actor) throw new OperationError('INVALID_OPERATION', 'An authenticated actor is required.')
      const result = await runtime.media.resumeUploadTransfer({ model: context.req.param('model'), id: context.req.param('id'), ticket: requiredString(body.ticket, 'ticket'), subject: actor.id, origin: context.req.header('origin') ?? '' })
      context.header('Cache-Control', 'private, no-store')
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.put('/api/admin/media/upload-intents/:model/:id/parts/:partNumber', async context => {
    try {
      const ticket = context.req.header('authorization')?.replace(/^Bearer\s+/i, '')
      const actor = currentActor()
      const size = Number(context.req.header('content-length'))
      const partNumber = Number(context.req.param('partNumber'))
      if (!actor || !ticket || ticket.length > 256 || !context.req.raw.body || !Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(partNumber))
        throw new OperationError('INVALID_OPERATION', 'The multipart request is invalid.', { errorReason: 'mediaUploadCompletionInvalid' })
      const result = await runtime.media.uploadTransferPart({ model: context.req.param('model'), id: context.req.param('id'), ticket,
        subject: actor.id, origin: context.req.header('origin') ?? '', partNumber, size, body: context.req.raw.body })
      context.header('Cache-Control', 'no-store')
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/media/upload-intents/:model/:id/cancel', async context => {
    try {
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['ticket'])
      const ticket = requiredString(body.ticket, 'ticket')
      const actor = currentActor()
      if (!actor) throw new OperationError('INVALID_OPERATION', 'An authenticated actor is required.')
      const cancelled = await runtime.media.cancelUploadTransfer({ model: context.req.param('model'), id: context.req.param('id'), ticket, subject: actor.id, origin: context.req.header('origin') ?? '' })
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
      const receipt = body.receipt === undefined ? undefined : requiredString(body.receipt, 'receipt')
      const modelId = context.req.param('model'), id = context.req.param('id')
      const actor = currentActor()
      if (!actor) throw new OperationError('INVALID_OPERATION', 'An authenticated actor is required.')
      await runtime.media.completeUploadTransfer({ model: modelId, id, ticket, ...(receipt === undefined ? {} : { receipt }), subject: actor.id, origin: context.req.header('origin') ?? '' })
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
      const query = requireSearch(context.req.url, ['q', 'kind', 'pagination'])
      const pagination = readPaginationParameter(query, runtime.config.pagination, 12) ?? true
      const q = (query.get('q') ?? '').trim()
      const kind = query.get('kind')
      if (q.length > 200 ||
        (kind !== null && kind !== 'image' && kind !== 'video')) {
        return errorResponse(context, 400, 'INVALID_QUERY', 'Invalid asset search.')
      }
      const result = await runtime.media.listVisual({ model: model.id, pagination, search: q, ...(kind ? { kind } : {}), context: dashboardContext })
      return context.json({ ...result, results: result.results.map(item => ({ ...item, metadata: dashboardMediaMetadata(item.metadata) })) })
    } catch (error) { return handleError(context, error) }
  })

  app.post('/api/admin/models/:model/assets', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.upload) return errorResponse(context, 400, 'UPLOAD_DISABLED', `Model "${model.id}" is not an upload collection.`)
      const params = requireSearch(context.req.url, ['filename', 'kind', 'kinds', 'destination'])
      const filename = params.get('filename')
      const kind = params.get('kind') as MediaKind | null
      const kinds = mediaKindList(params.get('kinds'))
      if (kind !== null && !mediaKinds.includes(kind)) return errorResponse(context, 400, 'INVALID_KIND', 'Invalid upload kind.')
      if (!filename) return errorResponse(context, 400, 'INVALID_FILENAME', 'A filename query parameter is required.')
      const body = context.req.raw.body
      if (!body) return errorResponse(context, 400, 'BODY_REQUIRED', 'Upload body is required.')
      const uploaded = await runtime.media.upload({ model: model.id, filename, ...(params.has('destination') && { destination: params.get('destination')! }), contentType: context.req.header('content-type') ?? 'application/octet-stream', body, data: {}, ...(kind ? { kind } : {}), ...(kinds ? { kinds } : {}), context: dashboardContext })
      return context.json(await readDocumentResult(runtime, model, uploaded.document.id, undefined, 'draft'), 201)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/assets/:id/metadata', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const metadata = await runtime.media.stat({ model: context.req.param('model'), id: context.req.param('id'), context: dashboardContext })
      return metadata ? context.json(dashboardMediaMetadata(metadata)) : errorResponse(context, 404, 'ASSET_NOT_FOUND', 'Asset does not exist or its file is unavailable.')
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/assets/:id/thumbnail', async context => {
    context.header('Cache-Control', 'private, no-store')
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
    context.header('Cache-Control', 'private, no-store')
    try {
      const model = requireModel(models, context.req.param('model'))
      const id = context.req.param('id')
      const renditionId = context.req.query('rendition')
      if (renditionId === '') throw new OperationError('QUERY_VALIDATION_ERROR', 'A rendition ID is required.')
      return await protectedMedia(context.req.raw, runtime.media, {
        model: model.id, id, ...(renditionId ? { renditionId } : {}), context: dashboardContext,
      }, context.req.query('download') === '1') ?? errorResponse(context, 404, 'ASSET_NOT_FOUND', 'The asset or its file is unavailable.')
    } catch (error) { return handleError(context, error) }
  })

  const changeCollection = collectionChanges(runtime)
  app.post('/api/admin/models/:model/collection-changes/:step', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const step = context.req.param('step')
      if (step !== 'preview' && step !== 'execute') return errorResponse(context, 404, 'INVALID_OPERATION', 'Unknown collection operation.')
      const model = requireModel(models, context.req.param('model'))
      const body = await readObjectBody(context.req.raw)
      assertKeys(body, ['ids', 'change', 'token', 'confirmShared'])
      return context.json(await changeCollection(model, body, step === 'execute', activeDashboardContext(runtime)))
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
          || !isDocumentId(body.first) || !isDocumentId(body.second)) throw new OperationError('INVALID_OPERATION', 'Choose two different adjacent records.', { errorReason: 'manualOrderingAdjacent' })
      const first = body.first, second = body.second
      const firstVersion = requiredVersion(body.firstVersion, true)!
      const secondVersion = requiredVersion(body.secondVersion, true)!
      const requestedLocale = body.locale === undefined ? undefined : requiredString(body.locale, 'locale')
      const locale = model.localization === 'none' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      await swapAdjacentDraftRanks(runtime.api, { model: model.id, field, first, second, firstVersion, secondVersion,
        ...(locale ? { locale } : {}), context: activeDashboardContext(runtime) })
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
      const settings = await runtime.ordering.sources({ model: model.id })
      const actor = currentActor()
      if (actor?.type !== 'user' || actor.superAdmin) return context.json(settings)
      const sources = settings.sources.filter(source => {
        const target = runtime.schema.models.find(item => item.id === source.contextModel)
        return source.enabled && target && canReadOrganizerScope(target, runtime.schema.models, actor.permissions)
      })
      return context.json({ ...settings, sources })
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
      const snapshot = await runtime.hierarchy.snapshot({ model: model.id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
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
      const params = requireSearch(context.req.url, ['relation', 'scope', 'pagination', 'locale', 'stage'])
      const model = requireHierarchyModel(models, context.req.param('model'))
      const id = readHierarchyId(context.req.param('id'), 'id')
      const relation = model.inverseRelations?.find(item => item.name === params.get('relation'))
      if (!relation) throw new OperationError('OPERATION_NOT_FOUND', 'The inverse relation does not exist.')
      const source = requireModel(models, relation.model)
      const scope = params.get('scope') ?? 'direct'
      if (scope !== 'direct' && scope !== 'subtree') throw new OperationError('QUERY_VALIDATION_ERROR', 'scope must be direct or subtree.')
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100)
      const requested = params.get('locale') ?? undefined
      const locale = await hierarchyLocale(runtime, model, requested)
      const sourceLocale = source.localization === 'none' ? undefined : await resolveLocale(source, requested === 'all' ? undefined : requested, runtime)
      const stage = resolveStage(model, params.get('stage') ?? undefined)
      const ids = await runtime.hierarchy.relatedIds({
        model: model.id, id, ...(locale ? { locale } : {}), stage, scope, sourceModel: source.id, field: relation.field,
        ...(sourceLocale ? { sourceLocale } : {}),
      })
      if (!ids.length) return context.json({ results: [], translations: {},
        pagination: pageMetadata(normalizePagination(pagination, runtime.config.pagination, 100), 0, { total: 0, prev: false, next: false }) })
      const result = await runtime.api.find({
        model: source.id, ...(sourceLocale ? { locale: sourceLocale } : {}), stage: source.publishing ? stage : 'draft',
        where: { id: { in: ids } }, sort: ['-updatedAt'], ...(pagination !== undefined ? { pagination } : {}), context: dashboardContext,
      })
      return context.json({ ...result, translations: {} })
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.singleton) return errorResponse(context, 400, 'COLLECTION_REQUIRED', `Model "${model.id}" is a singleton.`)
      const query = getStrictQuery(context.req.url, model, runtime.config.pagination)
      const locale = model.localization !== 'none' ? await resolveLocale(model, query.locale, runtime) : undefined
      const stage = resolveStage(model, query.stage)
      const reader = partialReader(model.id)
      if (reader && (query.sort && !reader.queryable(query.sort.replace(/^-/, '')) ||
          Object.keys(query.filters).some(key => !reader.queryable(key)) ||
          query.filterExpression?.some(condition => !reader.queryable(condition.field))))
        return errorResponse(context, 403, 'FORBIDDEN', 'The query requires a field outside your grants.')
      const whereParts: Where[] = []
      const searchTerm = query.q.trim()
      for (const [fieldId, rawValue] of Object.entries(query.filters)) {
        const field = model.fields.find(candidate => candidate.name === fieldId)
        if (!field) return errorResponse(context, 400, 'INVALID_FILTER', `Unknown filter field "${fieldId}".`)
        if (!isFilterable(field)) return errorResponse(context, 400, 'INVALID_FILTER', `Field "${fieldId}" cannot be filtered in Dashboard.`)
        if (isNumericCollectionField(field)) {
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
        ...tagQuery(new URL(context.req.url).searchParams),
        ...(query.allLocales ? { allLocales: true } : {}),
        ...(query.translation ? { translation: query.translation } : {}),
        ...(query.publication ? { publication: query.publication } : {}),
        ...(whereParts.length === 1 ? { where: whereParts[0] } : whereParts.length > 1 ? { where: { and: whereParts } } : {}),
        ...(searchTerm ? { search: searchTerm } : {}),
        ...(query.sort || !searchTerm ? { sort: [query.sort ?? '-updatedAt'] } : {}),
        pagination: query.pagination ?? (query.relationship
          ? runtime.content.cursorAvailable ? { mode: 'cursor' } : { mode: 'page', total: true }
          : true),
        context: dashboardContext,
      })
      if (query.selection) {
        const results = result.results.map(({ id, createdAt, updatedAt }) => ({ id, createdAt, updatedAt }))
        return context.json({ ...result, results, translations: {} })
      }
      if (query.relationship) {
        const results = (reader ? result.results.map(reader.project) : result.results).map(({ id, createdAt, updatedAt, title, name, label }) => ({ id, createdAt, updatedAt, title, name, label }))
        return context.json({ ...result, results, translations: {} })
      }
      if (reader) return context.json({ ...result, results: result.results.map(reader.project), translations: {} })
      const ids = result.results.map(document => document.id)
      const [counts, lifecycle] = await Promise.all([
        model.localization === 'none' ? [] : runtime.api.getTranslationCounts({ model: model.id, ids, stage, ...(locale && !query.allLocales ? { reviewLocale: locale } : {}), context: dashboardContext }),
        stage === 'draft' && model.publishing ? runtime.api.getLifecycleMetadata({ model: model.id, ids, ...(locale ? { locale } : {}), context: dashboardContext }) : [],
      ])
      return context.json({
        ...result,
        ...(counts.some(item => item.coverage) ? { coverage: Object.fromEntries(counts.map(item => [item.id, item.coverage])) } : {}),
        translations: Object.fromEntries(counts.map(summary => [summary.id, summary.available])),
        ...(lifecycle.length ? { lifecycle: Object.fromEntries(lifecycle.map(item => [item.id, item])) } : {}),
      })
    } catch (error) {
      return handleError(context, error)
    }
  })

  app.get('/api/admin/models/:model/documents/:id/glossary', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const actor = currentActor()
      const glossary = runtime.schema.models.find(model => model.id === 'translationGlossary')
      const model = runtime.schema.models.find(item => item.id === context.req.param('model'))
      if (!model || !glossary || model === glossary || actor?.type !== 'user' ||
        !actor.superAdmin && !actor.permissions.includes('model.' + permissionSegment(glossary.id) + ':read') ||
        partialReader(glossary.id) || partialReader(model.id) || glossary.access?.read !== undefined ||
        glossary.fields.some(field => field.sensitive || field.encrypted)) {
        return errorResponse(context, 403, 'FORBIDDEN', 'Glossary suggestions are unavailable.')
      }
      const source = await resolveLocale(model, requiredString(context.req.query('sourceLocale'), 'sourceLocale'), runtime)
      const locale = await resolveLocale(model, requiredString(context.req.query('locale'), 'locale'), runtime)
      if (!source || !locale || source === locale) throw new OperationError('INVALID_LOCALIZATION', 'Choose distinct source and target languages.')
      await resolveLocale(glossary, source, runtime)
      await resolveLocale(glossary, locale, runtime)
      const id = context.req.param('id')
      const result = await runtime.readDocuments(async (api, db) => {
        const document = await api.findById({ model: model.id, id, locale: source, stage: 'draft', context: dashboardContext })
        if (!document) throw new OperationError('RECORD_ACCESS_DENIED', 'Source unavailable.')
        await api.assertRecordAccess({ operation: 'read', model: model.id, id, locale, stage: 'draft', allowMissingLocale: true, context: dashboardContext })
        return matchGlossary(db, model, document, source, locale, context.req.raw.signal)
      })
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents/:id/translations', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (model.localization === 'none') return errorResponse(context, 400, 'LOCALIZATION_DISABLED', `Model "${model.id}" is not localized.`)
      const stage = resolveStage(model, context.req.query('stage'))
      if (partialReader(model.id)) return errorResponse(context, 403, 'FORBIDDEN', 'Translation summaries require complete field access.')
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
      for (const key of params.keys()) if (!['locale', 'shared', 'action', 'field', 'fieldIdentity', 'from', 'to', 'pagination'].includes(key)) return errorResponse(context, 400, 'INVALID_QUERY', `Unknown activity query parameter "${key}".`)
      const requestedLocale = optionalString(params.get('locale') ?? undefined, 'locale')
      const sharedValue = params.get('shared')
      const locale = !requestedLocale && sharedValue === 'true' ? undefined : await resolveLocale(model, requestedLocale, runtime)
      if (sharedValue !== null && sharedValue !== 'true' && sharedValue !== 'false') return errorResponse(context, 400, 'INVALID_QUERY', 'shared must be true or false.')
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100) ?? true
      const rawIdentity = params.get('fieldIdentity')
      let fieldIdentity: string[] | undefined
      if (rawIdentity !== null) {
        try {
          const decoded: unknown = JSON.parse(rawIdentity)
          if (!Array.isArray(decoded) || !decoded.every(segment => typeof segment === 'string')) throw new Error('Invalid field identity')
          fieldIdentity = decoded
        } catch { return errorResponse(context, 400, 'INVALID_QUERY', 'fieldIdentity must be an array of stable path segments.') }
      }
      const result = await runtime.api.findActivity({ resourceType: 'document', resourceModel: model.id, resourceId: context.req.param('id'), ...(locale ? { locale } : {}), ...(sharedValue !== null ? { shared: sharedValue === 'true' } : {}), ...(params.has('action') ? { action: params.get('action')! } : {}), ...(fieldIdentity ? { fieldIdentity } : {}), ...(params.has('field') ? { changedField: params.get('field')! } : {}), ...(params.has('from') ? { from: params.get('from')! } : {}), ...(params.has('to') ? { to: params.get('to')! } : {}), pagination, context: dashboardContext })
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
        const result = await readLocalization(runtime, model, context.req.param('id'), stage)
        return context.json({ ...result, workspace: partialReader(model.id)?.workspace(result.workspace) ?? result.workspace })
      }
      const reader = partialReader(model.id)
      if (reader) {
        const document = await runtime.api.findById({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), stage, context: dashboardContext })
        return context.json({ document: document && reader.project(document), translations: [] })
      }
      const translations = model.localization === 'none'
        ? []
        : (await runtime.api.getTranslations({ includeLifecycle: false, model: model.id, id: context.req.param('id'), stage, context: dashboardContext }))?.translations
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
      const summary = await runtime.api.getTranslations({ includeLifecycle: false, model: model.id, id: identity.id, stage })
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
      assertKeys(body, ['locale', 'data', 'parentId', 'duplicate'])
      if (body.duplicate !== undefined && body.duplicate !== true) throw new OperationError('INVALID_OPERATION', 'Invalid duplicate command.')
      const data = requireData(body.data)
      if (body.parentId !== undefined && !model.hierarchy) {
        throw new OperationError('INVALID_OPERATION', 'Parent selection requires a hierarchical collection.')
      }
      const requested = optionalString(body.locale, 'locale')
      const locale = model.hierarchy ? await hierarchyLocale(runtime, model, requested) : await requestedLocale(model, requested, runtime)
      if (model.hierarchy && requested === 'all' && (await runtime.hierarchy.snapshot({ model: model.id, ...(locale ? { locale } : {}) })).mode === 'per-locale') {
        throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to create a node.', { errorReason: 'localeRequired' })
      }
      const input = { model: model.id, ...(body.duplicate === true && { duplicate: true as const }), ...(locale ? model.localization === 'none' ? { hierarchyLocale: locale } : { locale } : {}), context: dashboardContext, data: data as Record<string, JsonValue> }
      const document = model.hierarchy
        ? await runtime.hierarchy.createChild({ ...input, parentId: body.parentId == null ? null : readHierarchyId(body.parentId, 'parentId') })
        : await runtime.api.create(input)
      const reader = partialReader(model.id)
      if (reader) return context.json({ document: reader.project(document), translations: [] }, 201)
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
      assertKeys(body, ['locale', 'data', 'expectedVersion', 'expectedUpdatedAt', 'mode', 'scope', 'edit', 'selectionMappingKeys', 'selectionMappings'])
      const scope = body.scope as 'shared' | 'localized' | undefined
      if (scope !== undefined && scope !== 'shared' && scope !== 'localized') throw new OperationError('INVALID_OPERATION', 'Unknown edit scope.')
      if (scope === 'shared' && body.locale !== undefined) throw new OperationError('INVALID_OPERATION', 'Shared edits must omit locale.')
      const locale = scope === 'shared' ? undefined : await requestedLocale(model, scope === 'localized' ? requiredString(body.locale, 'locale') : optionalString(body.locale, 'locale'), runtime)
      const expectedVersion = requiredVersion(body.expectedVersion, model.publishing)
      const expectedUpdatedAt = optionalString(body.expectedUpdatedAt, 'expectedUpdatedAt')
      const selectionMappingInput = validateManagementInput('documentUpdate', { data: body.data, ...(body.locale === undefined ? {} : { locale: body.locale }),
        ...(body.scope === undefined ? {} : { scope: body.scope }), ...(body.expectedVersion === undefined ? {} : { expectedVersion: body.expectedVersion }),
        ...(body.selectionMappingKeys === undefined ? {} : { selectionMappingKeys: body.selectionMappingKeys }),
        ...(body.selectionMappings === undefined ? {} : { selectionMappings: body.selectionMappings }) })
      const id = context.req.param('id')
      const authorizeSelectionMapping = selectionMappingInput.selectionMappings?.length
        ? await authorizeCommentMapping(context.req.raw, model.id, id) : undefined
      const update = { model: model.id, id, ...(locale ? { locale } : {}), ...(scope ? { scope } : {}), context: dashboardContext, data: requireData(body.data) as Record<string, JsonValue>, ...(expectedVersion !== undefined ? { expectedVersion } : {}), ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}), ...(body.mode === 'autosave' ? { mode: 'autosave' as const } : {}),
        ...(selectionMappingInput.selectionMappingKeys ? { selectionMappingKeys: selectionMappingInput.selectionMappingKeys } : {}),
        ...(selectionMappingInput.selectionMappings ? { selectionMappings: selectionMappingInput.selectionMappings } : {}),
        ...(authorizeSelectionMapping ? { authorizeSelectionMapping } : {}) } as const
      const editor = body.edit === undefined ? undefined : editorIdentity(body.edit)
      const document = editor ? await runtime.api.transaction(async (api, db) => {
        await lockEditorAccess(db, editor)
        return api.update({ ...update, editor, mergeDisjoint: true })
      }) : await runtime.api.update(update)
      const reader = partialReader(model.id)
      if (reader) return context.json({ document: reader.project(document), translations: [] })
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
      if (partialReader(model.id)) return errorResponse(context, 403, 'FORBIDDEN', 'Review requires complete field access.')
      assertKeys(body, ['locale', 'field', 'baseline', 'expectedVersion', 'additional'])
      if (body.additional !== undefined && (!Array.isArray(body.additional) || body.additional.length > 99)) {
        throw new OperationError('INVALID_OPERATION', 'Choose up to 99 additional fields.')
      }
      const additional = Array.isArray(body.additional) ? body.additional.map(item => {
        if (!isRecord(item)) throw new OperationError('INVALID_OPERATION', 'Invalid review field.')
        assertKeys(item, ['field', 'baseline'])
        return { field: requiredString(item.field, 'field'), baseline: requiredString(item.baseline, 'baseline') }
      }) : []
      await runtime.api.reviewTranslation({
        model: model.id, id: context.req.param('id'), locale: requiredString(body.locale, 'locale'),
        field: requiredString(body.field, 'field'), baseline: requiredString(body.baseline, 'baseline'), additional,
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
      const pagination = readPaginationParameter(requireSearch(context.req.url, ['locale', 'pagination', 'stage']), runtime.config.pagination, 100) ?? true
      const locale = await resolveLocale(model, context.req.query('locale'), runtime)
      return context.json(await runtime.api.findRevisions({ model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), pagination, includeSummaries: true, context: dashboardContext }))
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

  // Plain groups can be projected by key. Lists, Rich Text and media usages
  // are indivisible here because even an item position can identify a target.
  async function restrictComparisonReferences(model: CompiledModel, locale: string | undefined, snapshots: (Record<string, JsonValue> | null)[]) {
    const uploads = new Set(runtime.schema.models.filter(candidate => candidate.upload).map(candidate => candidate.id))
    const groups = new Map<string, Map<string, Set<string>>>()
    const actor = currentActor()
    const hidden = new Set<string>()
    const boundary = (path: string) => {
      let fields = model.fields
      const names = []
      for (const name of path.split(/[[{]/, 1)[0]!.split('.')) {
        names.push(name)
        const field = fields.find(item => item.name === name)
        if (field?.type !== 'group') break
        fields = field.fields ?? []
      }
      return names.join('.')
    }
    for (const snapshot of snapshots) {
      if (!snapshot) continue
      const { references, invalid } = inspectReferences(model, snapshot, uploads, new Set())
      for (const path of invalid) hidden.add(boundary(path))
      for (const ref of references) {
        const group = groups.get(ref.model) ?? new Map<string, Set<string>>()
        const fields = group.get(ref.id) ?? new Set<string>()
        fields.add(boundary(ref.path))
        group.set(ref.id, fields)
        groups.set(ref.model, group)
      }
    }
    for (const [id, group] of groups) {
      const target = runtime.schema.models.find(candidate => candidate.id === id)
      const allowed = target && actor?.type === 'user' && (actor.superAdmin ||
        actor.permissions.includes('model.' + permissionSegment(id) + ':read') &&
        actor.permissions.includes(target.upload ? 'media:read' : 'documents:read') && !partialReader(id))
      const visible = new Set<string>()
      if (target && allowed && !target.singleton && group.size <= 1000) {
        try {
          const language = target.localization === 'none' ? undefined : await resolveLocale(target, locale, runtime)
          const ids = [...group.keys()].filter(value => isDocumentId(value))
          const limit = Math.min(100, runtime.config.pagination?.maxLimit ?? 100)
          for (let offset = 0; offset < ids.length; offset += limit) {
            const batch = ids.slice(offset, offset + limit)
            const rows = await runtime.api.find({ model: id, where: { id: { in: batch } }, pagination: { limit },
              ...(language ? { locale: language } : {}), stage: 'draft', context: dashboardContext })
            for (const row of rows.results) visible.add(row.id)
          }
        } catch (error) {
          if (!(error instanceof OperationError) || !['INVALID_LOCALIZATION', 'RECORD_ACCESS_DENIED'].includes(error.code)) throw error
          visible.clear()
        }
      }
      for (const [key, paths] of group) if (!visible.has(key)) for (const path of paths) hidden.add(path)
    }
    function omit(object: Record<string, JsonValue>, [name, ...tail]: string[]) {
      if (!name || !Object.hasOwn(object, name)) return
      const value = object[name]!
      if (tail.length && isJsonRecord(value)) {
        omit(value, tail)
        if (Object.keys(value).length) return
      }
      delete object[name]
    }
    for (const snapshot of snapshots) if (snapshot) for (const path of hidden) omit(snapshot, path.split('.'))
  }

  app.get('/api/admin/models/:model/documents/:id/release-preview', async context => {
    context.header('Cache-Control', 'private, no-store')
    try {
      const params = requireSearch(context.req.url, ['release', 'version', 'locale'])
      const model = requireModel(models, context.req.param('model'))
      const compiled = runtime.schema.models.find(item => item.id === model.id)!
      const locale = await resolveLocale(model, params.get('locale') ?? undefined, runtime)
      const perspective = { release: requireJobId(params.get('release') ?? ''), version: parseInteger(params.get('version'), 0, 'version') }
      const target = { model: model.id, id: context.req.param('id'), ...(locale ? { locale } : {}), context: dashboardContext }
      const result = await runtime.readDocuments(async (api, db) => {
        const manifest = await db.previewManifest?.(perspective.release)
        if (manifest?.campaignCount) {
          const members = await db.previewCampaign?.(manifest.id)
          if (!members?.some(member => member.model === target.model && member.documentId === target.id &&
              (!member.locale || member.locale === locale))) throw new OperationError('RECORD_ACCESS_DENIED', 'Campaign member unavailable.')
        }
        const projected = await api.findById({ ...target, perspective })
        const current = await api.findById({ ...target, stage: 'published' })
        const before = current && safeHistorySnapshot(compiled.fields, current)
        const after = projected && safeHistorySnapshot(compiled.fields, projected)
        await restrictComparisonReferences(compiled, locale, [before, after])
        return { before, after }
      })
      return context.json(result)
    } catch (error) { return handleError(context, error) }
  })

  app.get('/api/admin/models/:model/documents/:id/comparison', async context => {
    try {
      const model = requireModel(models, context.req.param('model'))
      if (!model.lifecycle?.revisions) return errorResponse(context, 400, 'PUBLISHING_DISABLED', `Model "${model.id}" does not have revision history.`)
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
          if (revision.locale !== locale) throw new OperationError('INVALID_REVISION', 'A selected revision belongs to a different locale.', { errorReason: 'revisionLocaleMismatch' })
          return { label: `${humanize(revision.operation.replace(/^content\./, ''))} · v${revision.version} · ${revision.createdAt}${revision.locale ? ` · ${revision.locale.toUpperCase()}` : ''}`, snapshot: safeHistorySnapshot(compiled.fields, revision.snapshot ?? {}), revision, stage: undefined as 'draft' | 'published' | undefined }
        }
        const stage = point as 'draft' | 'published'
        const document = await runtime.api.findById({ model: model.id, id, ...(locale ? { locale } : {}), stage, context: dashboardContext })
        return { label: stage === 'draft' ? 'Current draft' : 'Current published', snapshot: document ? safeHistorySnapshot(compiled.fields, document as Readonly<Record<string, JsonValue>>) : null, revision: undefined, stage }
      }
      const [leftSide, rightSide] = await Promise.all([resolvePoint(left), resolvePoint(right)])
      await restrictComparisonReferences(compiled, locale, [leftSide.snapshot, rightSide.snapshot])
      const comparisonScope = 'all'
      const stage = rightSide.stage ?? leftSide.stage ?? 'draft'
      const before = leftSide.snapshot ?? {}
      const after = rightSide.snapshot ?? {}
      const compare = (shared?: boolean) => diffContent(compiled, before as Readonly<Record<string, JsonValue>>, after as Readonly<Record<string, JsonValue>>, { stage, ...(locale ? { locale } : {}), ...(shared !== undefined ? { shared } : {}) })
      const diffs = model.localization === 'none' ? [compare()] : [compare(false), compare(true)]
      const diff = { changes: diffs.flatMap(item => item.changes), changedFields: [...new Set(diffs.flatMap(item => item.changedFields))].sort(), comparable: diffs.every(item => item.comparable) }
      return context.json({ left: { label: leftSide.label, snapshot: leftSide.snapshot, ...(leftSide.stage ? { stage: leftSide.stage } : {}) }, right: { label: rightSide.label, snapshot: rightSide.snapshot, ...(rightSide.stage ? { stage: rightSide.stage } : {}) }, scope: comparisonScope, diff })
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
      assertKeys(body, ['locale', 'expectedVersion', 'includeShared', 'preview', 'replacements', 'keepCurrent', 'impactToken'])
      if (body.preview !== undefined && typeof body.preview !== 'boolean' ||
          body.includeShared !== undefined && typeof body.includeShared !== 'boolean' ||
          body.keepCurrent !== undefined && (!Array.isArray(body.keepCurrent) || body.keepCurrent.some(name => typeof name !== 'string')))
        throw new OperationError('INVALID_OPERATION', 'Invalid revision restore options.')
      const locale = await requestedLocale(model, optionalString(body.locale, 'locale'), runtime)
      const input = { model: model.id, id: context.req.param('id'), revisionId: context.req.param('revisionId'),
        ...(locale ? { locale } : {}), context: dashboardContext, expectedVersion: requiredVersion(body.expectedVersion, true)!,
        ...(body.includeShared === true ? { includeShared: true } : {}),
        ...(body.keepCurrent !== undefined ? { keepCurrent: body.keepCurrent as string[] } : {}),
        ...(body.replacements !== undefined ? { replacements: requireData(body.replacements) as Record<string, JsonValue> } : {}),
        ...(body.impactToken !== undefined ? { impactToken: optionalString(body.impactToken, 'impactToken')! } : {}) }
      if (body.preview === true) {
        context.header('Cache-Control', 'private, no-store')
        return context.json(await runtime.api.previewRevisionRestore(input))
      }
      const document = await runtime.api.restoreRevision(input)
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
        return context.json(await trashWithReceipt(runtime.api, input))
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

function ownProfile(user: NonNullable<Awaited<ReturnType<AppServices['accessManagement']['getOwnProfile']>>>) {
  return {
    userId: user.userId, email: user.email, name: user.name, firstName: user.firstName,
    lastName: user.lastName, profile: user.profile, version: user.version,
  }
}

function projectSchema(schema: CompiledSchema, project: Awaited<ReturnType<AppServices['project']['get']>>): DashboardBootstrap {
  return {
    locales: project.locales.map(locale => locale.code),
    localeMetadata: Object.fromEntries(project.locales.map(locale => {
      const flagUrl = locale.flag ? localeFlagUrl(locale.flag) : undefined
      return [locale.code, { ...(locale.group && { group: locale.group }), label: locale.label, direction: locale.direction, ...(locale.flag ? { flag: locale.flag } : {}), ...(flagUrl ? { flagUrl } : {}) }]
    })),
    ...(project.defaultLocale ? { defaultLocale: project.defaultLocale } : {}),
    project,
    projectInitialized: project.initialized,
    setupAvailable: false,
    models: schema.models.map(model => {
      const result = projectModel(model, schema.models, project)
      const source = schema.translationDrift?.sourceLocale
      return source && model.publishing && model.access?.read === undefined && result.effectiveLocales?.includes(source)
        ? { ...result, coverageSource: source } : result
    }),
  }
}

function projectModel(model: CompiledModel, models: readonly CompiledModel[], project?: Awaited<ReturnType<AppServices['project']['get']>>): DashboardModel {
  const titleField = model.fields.find(field => !field.encrypted && !field.sensitive && field.name === model.search?.titleField) ?? model.fields.find(field => !field.encrypted && !field.sensitive && ['title', 'name', 'label'].includes(field.name) && field.type !== 'group' && field.type !== 'array' && field.type !== 'blocks' && field.dataType === 'string')
    ?? model.fields.find(field => !field.sensitive && !field.encrypted && field.type !== 'group' && field.type !== 'array' && field.type !== 'blocks' && field.dataType === 'string')
  const inverseRelations = models.flatMap(source => source.fields.flatMap(field =>
    field.relationTo === model.id && field.inverse ? [{ name: field.inverse, model: source.id, field: field.name }] : []))
  return {
    id: model.id,
    label: resolveDashboardText(model.label, 'en') ?? humanize(model.id),
    ...(model.labels ? { labels: { singular: resolveDashboardText(model.labels.singular, 'en') ?? humanize(model.id),
      plural: resolveDashboardText(model.labels.plural, 'en') ?? humanize(model.id) } } : {}),
    ...projectDisplayText({ label: model.label, description: model.description, singular: model.labels?.singular, plural: model.labels?.plural }),
    singleton: model.singleton,
    ...(model.presentation !== undefined && { presentation: model.presentation }),
    localization: model.localization,
    ...(model.localization !== 'none' && project ? {
      localePolicy: modelLocalePolicy(model.id, project),
      effectiveLocales: [...effectiveModelLocales(model, project)],
    } : {}),
    publishing: Boolean(model.publishing),
    lifecycle: model.lifecycle,
    ...(model.system && { system: model.system }),
    contentPublic: model.contentPublic,
    searchable: Boolean(model.adminSearch),
    ...(model.hierarchy ? { hierarchy: true } : {}),
    ...(model.orderable ? { orderable: true } : {}),
    ...(model.path ? { path: model.path } : {}),
    ...(inverseRelations.length ? { inverseRelations } : {}),
    ...(model.upload ? { upload: { mimeTypes: model.upload.mimeTypes, maxSizeBytes: model.upload.maxSizeBytes } } : {}),
    fields: model.fields.map(projectField),
    ...(model.admin ? { admin: {
      ...(model.admin.views && { views: model.admin.views }),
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

function roleDashboardModels(bootstrap: Pick<DashboardBootstrap, 'models'>, schema: CompiledSchema, permissions: readonly string[]): readonly DashboardModel[] {
  const summaries = new Map(bootstrap.models.map(model => [model.id, model]))
  return schema.models.flatMap(model => {
    const current = summaries.get(model.id)
    if (!current || model.upload && model.access?.read !== undefined) return []
    const scopedHierarchy = Boolean(model.hierarchy && model.access !== undefined)
    const grants = roleFieldScope(model, schema.models, permissions)
    const modelSegment = permissionSegment(model.id)
    const complete = roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')
    function projectFields(fields: readonly DashboardField[], compiled: readonly CompiledField[], parent = ''): DashboardField[] {
      const result: DashboardField[] = []
      for (const field of fields) {
        const source = compiled.find(item => item.name === field.name)
        const path = parent ? parent + '.' + field.name : field.name
        if (!source || !roleReadPermission(model.id, path, grants)) continue
        if (source.type === 'group') {
          const children = projectFields(field.fields ?? [], source.fields ?? [], path)
          if (!children.length) continue
          const { defaultValue, defaultFrom, admin, ...safe } = field
          const writable = grants.includes(fieldPermissionId(model.id, path, 'write')) && children.some(child => !child.readOnly)
          result.push({ ...(roleHasEveryFieldGrant(model.id, [source], grants, 'read', parent) ? field : safe),
            fields: children, ...(!writable ? { readOnly: true } : {}) })
        } else if (roleHasEveryFieldGrant(model.id, [source], grants, 'read', parent)) {
          result.push(roleHasEveryFieldGrant(model.id, [source], grants, 'write', parent) ? field : { ...field, readOnly: true })
        }
      }
      return result
    }
    const fields = projectFields(current.fields, model.fields)
    const writable = fields.some(field => !field.readOnly)
    const completeWrite = roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
    const canRead = (model.upload
      ? grants.includes('media:read') && grants.includes(`model.${modelSegment}:read`)
      : grants.includes('documents:read') || grants.includes(`model.${modelSegment}:read`)) &&
      (complete || !model.singleton && !model.upload && !model.hierarchy && fields.length > 0)
    const canUpdate = (grants.includes('documents:write') || grants.includes(`model.${modelSegment}:update`)) &&
      writable
    const canMediaWrite = Boolean(model.upload && grants.includes('media:write'))
    const canPublish = Boolean(complete && completeWrite && model.publishing && grants.includes('publication:publish') && grants.includes(`model.${modelSegment}:publish`))
    if (!canRead) return []
    const { admin, titleField, inverseRelations, manualOrderField, orderable, coverageSource, ...summary } = current
    return [{ ...(complete ? current : { ...summary, searchable: Boolean(model.adminSearch),
      ...(titleField && fields.some(field => field.name === titleField) ? { titleField } : {}) }), fields, access: {
      read: true,
      organize: canOrganize(model, schema.models, grants, true),
      create: !scopedHierarchy && complete && (model.upload
        ? canMediaWrite && completeWrite && grants.includes(`model.${modelSegment}:create`)
        : (grants.includes('documents:write') || grants.includes(`model.${modelSegment}:create`)) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')),
      update: model.upload
        ? canMediaWrite && grants.includes(`model.${modelSegment}:update`) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
        : !scopedHierarchy && canUpdate,
      // The current Trash screen uses cross-model admin endpoints without a model-scoped result envelope.
      // The Dashboard scopes ordinary-user Trash to one authorized model at a time.
      trash: !scopedHierarchy && grants.includes('trash:read') && grants.includes('trash:write') &&
        grants.includes('references:read') &&
        grants.includes(`model.${modelSegment}:delete`) && grants.includes(`model.${modelSegment}:update`) &&
        roleHasEveryFieldGrant(model.id, model.fields, grants, 'read') && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write'),
      publication: !scopedHierarchy && canPublish,
      unpublish: !scopedHierarchy && Boolean(complete && model.publishing && grants.includes('publication:unpublish') && grants.includes(`model.${modelSegment}:unpublish`)),
      discard: !scopedHierarchy && complete && (grants.includes('documents:delete') || grants.includes(`model.${modelSegment}:delete`)) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write'),
      published: canPublish,
      revisions: !scopedHierarchy && Boolean(complete && model.lifecycle?.revisions && grants.includes('revisions:read')),
      revisionRestore: !scopedHierarchy && Boolean(complete && model.lifecycle?.revisions && grants.includes('revisions:restore') && grants.includes(`model.${modelSegment}:update`) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')),
      ...(model.upload ? {
        mediaUpload: canMediaWrite && completeWrite && grants.includes(`model.${modelSegment}:create`),
        mediaDelete: grants.includes('media:delete') && grants.includes(`model.${modelSegment}:delete`),
        mediaUsage: grants.includes('references:read') && schema.models.every(candidate =>
          (!candidate.upload || grants.includes('media:read')) &&
          grants.includes(`model.${permissionSegment(candidate.id)}:read`) && roleHasEveryFieldGrant(candidate.id, candidate.fields, grants, 'read')),
      } : {}),
    } }]
  })
}

function projectDisplayText(text: { [K in keyof import('aonida/contracts/dashboard').DashboardDisplayText]?: import('aonida/internal').LocalizedDashboardText | undefined }) {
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
    required: field.required, ...(field.nullable !== undefined && { nullable: field.nullable }),
    ...(typeof field.requiredWhen === 'object' && { requiredWhen: field.requiredWhen }),
    trackChanges: field.trackChanges,
    ...(field.encrypted && { encrypted: true as const }),
    ...(field.sensitive && { sensitive: true as const }),
    ...(field.imageMap ? { imageMap: field.imageMap } : {}),
    ...(field.measurement ? { measurement: {
      ...field.measurement, precision: field.precision ?? 32,
    } } : {}),
    ...(field.telephone ? { telephone: field.telephone } : {}),
    ...(field.content ? { publicContent: { public: field.content.public, filter: Boolean(field.content.filter?.length), sort: field.content.sort === true, search: field.content.search === true } } : {}),
    unique: field.unique,
    ...(field.readOnly ? { readOnly: true } : {}),
    ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
    ...(field.defaultFrom ? { defaultFrom: field.defaultFrom } : {}),
    ...(field.type === 'slug' && field.source ? { source: field.source } : {}),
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
    ...(field.resolveOptions ? { optionSource: { path: field.path, dependsOn: field.dependsOn ?? [] } } : {}),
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
    ...(field.unit !== undefined ? { unit: field.unit } : {}),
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

function getStrictQuery(url: string, model: DashboardModel, config?: import('@aonida/sdk/contracts').PaginationConfig): { pagination?: Pagination; locale?: string; stage?: 'draft' | 'published'; allLocales?: boolean; relationship: boolean; selection: boolean; translation?: TranslationFilter; publication?: 'draft' | 'published' | 'modified'; q: string; sort?: string; filters: Record<string, string>; filterExpression?: FilterExpression } {
  const params = new URL(url).searchParams
  for (const key of params.keys()) if (params.getAll(key).length > 1) throw new OperationError('QUERY_VALIDATION_ERROR', `Query parameter "${key}" must not be repeated.`)
  const filters: Record<string, string> = {}
  const allowed = new Set(['pagination', 'locale', 'stage', 'q', 'sort', 'workspace', 'translation', 'publication', 'view', 'filterExpression', 'tags'])
  for (const [key, value] of params) {
    if (key.startsWith('filter.')) {
      const name = key.slice('filter.'.length)
      if (!name || !model.fields.some(field => field.name === name)) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown filter field "${name}".`)
      filters[name] = value
      continue
    }
    if (!allowed.has(key)) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown query parameter "${key}".`)
  }
  const pagination = readPaginationParameter(params, config, 100)
  const search = params.get('q') ?? ''
  if (search.length > 120) throw new OperationError('QUERY_VALIDATION_ERROR', 'q must be no longer than 120 characters.')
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
  return { ...(pagination !== undefined ? { pagination } : {}), ...(filterExpression ? { filterExpression } : {}), ...(publication ? { publication } : {}), relationship: view === 'relationship', selection: view === 'selection', ...(allLocales ? { allLocales } : {}), ...(translation ? { translation } : {}), ...(params.get('locale') ? { locale: params.get('locale')! } : {}), ...(stage ? { stage } : {}), q: search, ...(params.get('sort') ? { sort: params.get('sort')! } : {}), filters }
}

function workspaceRequested(value: string | undefined): boolean {
  if (value !== undefined && value !== 'all') throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown localization workspace.')
  return value === 'all'
}

async function readLocalization(runtime: AppServices, model: DashboardModel, id: string, stage: 'draft' | 'published') {
  const workspace = await runtime.api.getLocalization({ model: model.id, id, stage, context: activeDashboardContext(runtime) })
  if (!workspace) throw new OperationError('OPERATION_NOT_FOUND', 'Document does not exist.')
  return { document: null, translations: [], workspace }
}

function safeHistorySnapshot(fields: readonly CompiledField[], input: Readonly<Record<string, JsonValue>>): Record<string, JsonValue> {
  const output: Record<string, JsonValue> = {}
  for (const field of fields) {
    if (field.encrypted || field.sensitive || !field.trackChanges || !Object.hasOwn(input, field.name)) continue
    const value = input[field.name]!
    if (field.type === 'group' && value !== null) {
      if (isJsonRecord(value)) output[field.name] = safeHistorySnapshot(field.fields ?? [], value)
    }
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

async function readDocumentResult(runtime: AppServices, model: DashboardModel, id: string, locale: string | undefined, stage: 'draft' | 'published') {
  const context = activeDashboardContext(runtime)
  const document = model.singleton
    ? await runtime.api.get({ model: model.id, ...(locale ? { locale } : {}), stage, context })
    : await runtime.api.findById({ model: model.id, id, ...(locale ? { locale } : {}), stage, context })
  const translations = model.localization === 'none' ? [] : (await runtime.api.getTranslations({ includeLifecycle: false, model: model.id, id, stage, context }))?.translations ?? []
  const lifecycle = stage === 'draft' && model.publishing ? (await runtime.api.getLifecycleMetadata({ model: model.id, ids: [id], ...(locale ? { locale } : {}), context }))[0] : undefined
  const workspace = model.localization === 'none' ? null : await runtime.api.getLocalization({ model: model.id, id, stage, includeReviews: false, context })
  return { document, translations, ...(lifecycle ? { lifecycle } : {}), ...(workspace ? { workspace } : {}) }
}

function activeDashboardContext(runtime: AppServices) {
  const execution = runtime.execution.current()
  if (!execution?.actor || !execution.context.actor || !execution.context.authorization) {
    throw new OperationError('INVALID_OPERATION', 'An authenticated actor is required for Dashboard operations.')
  }
  return { ...execution.context, actor: execution.context.actor, authorization: execution.context.authorization }
}

function registerJobRoutes(app: Hono, runtime: AppServices) {
  app.get('/api/admin/management/v1/jobs', async context => {
    try {
      const params = requireSearch(context.req.url, ['pagination', 'status'])
      const pagination = readPaginationParameter(params, runtime.config.pagination, 100)
      const status = params.get('status') ?? undefined
      if (status && !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(status)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown job status.')
      return context.json({ contractVersion: 1, ...await runtime.jobs.list({ ...(pagination !== undefined ? { pagination } : {}), ...(status ? { status: status as import('aonida/internal').JobStatus } : {}) }) })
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
  assertKeys(value, includeCode ? ['code', 'label', 'direction', 'flag', 'group', 'fallback'] : ['label', 'direction', 'flag', 'group', 'fallback'])
  return {
    ...(includeCode ? { code: requiredString(value.code, 'code') } : {}),
    ...(value.label === undefined ? {} : { label: requiredString(value.label, 'label') }),
    ...(value.direction === undefined ? {} : { direction: value.direction as 'ltr' | 'rtl' }),
    ...(value.group === undefined ? {} : { group: value.group === null ? null : requiredString(value.group, 'group') }),
    ...(value.fallback === undefined ? {} : { fallback: value.fallback === null ? null : requiredString(value.fallback, 'fallback') }),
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

async function resolveLocale(model: Pick<DashboardModel, 'id' | 'localization'>, requested: string | undefined, runtime: AppServices): Promise<string | undefined> {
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

/** Validate an explicit locale but preserve omission so Framework resolves the default inside its mutation transaction. */
async function requestedLocale(model: Pick<DashboardModel, 'id' | 'localization'>, requested: string | undefined, runtime: AppServices): Promise<string | undefined> {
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

function projectHierarchySnapshot(snapshot: Awaited<ReturnType<AppServices['hierarchy']['snapshot']>>): HierarchySnapshot {
  return {
    mode: snapshot.mode,
    version: snapshot.version,
    nodes: snapshot.nodes.map(({ id, parentId, rank, title, icon, path }) => ({
      id, parentId, rank, title: title ?? id, icon: icon ?? null, path: path ?? null,
    })),
  }
}

async function hierarchyLocale(runtime: AppServices, model: DashboardModel, requested?: string): Promise<string | undefined> {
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

function parseTransferConfig(value: FormDataEntryValue | null): ReturnType<typeof validateManagementInput<'importContent'>> {
  if (typeof value !== 'string') throw new OperationError('INVALID_OPERATION', 'Transfer configuration is required.')
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw new OperationError('INVALID_OPERATION', 'Transfer configuration must be valid JSON.') }
  return validateManagementInput('importContent', parsed)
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
  const status = ['INVALID_OPERATION_OUTPUT', 'AFTER_COMMIT_FAILED', 'OUTCOME_UNKNOWN', 'OPERATION_FAILED'].includes(error.code) ? 500
    : error.code === 'PROVIDER_FAILED' || error.code === 'TRANSLATION_FAILED' ? 502 : error.code === 'COMMENT_ACCESS_DENIED' || error.code === 'RECORD_ACCESS_DENIED' || error.code === 'TRANSFER_ACCESS_DENIED' ? 403 : conflict ? 409 : notFound ? 404 : unavailable ? 503 : error.code.startsWith('DATABASE_') ? 500 : 400
  const database = error.code.startsWith('DATABASE_')
  if (status >= 500) logDashboardFailure(error.code, error)
  if (status >= 500 || status === 403) return context.json({ error: {
    code: error.code, requestId: requests.getStore()?.id, ...(error.outcome ? { outcome: error.outcome } : {}),
    message: status === 403 ? 'Access denied.' : database ? 'The database operation failed.' : 'The operation failed.',
  } }, status)
  return context.json({ error: operationErrorBody(error) }, status)
}

function logDashboardFailure(code: string, error: unknown): void {
  // Exception messages can carry storage credentials, document values or SQL parameters, so only the code and stack frames are logged.
  const frames = process.env.NODE_ENV === 'development' && error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 12).join(' | ').slice(0, 2000) : undefined
  const requestId = requests.getStore()?.id
  requests.getStore()?.logger({ level: 'error', component: 'management-api', event: 'request.failed', code, ...(requestId ? { requestId } : {}), ...(frames ? { frames } : {}) })
}

function operationErrorBody(error: OperationError, database = false) {
  return {
    code: error.code,
    requestId: requests.getStore()?.id,
    ...(error.domainCode ? { domainCode: error.domainCode } : {}),
    ...(error.outcome ? { outcome: error.outcome } : {}),
    message: database ? 'The database operation failed.' : error.message.slice(0, 500).replace(/^\[[A-Z_]+\] /, ''),
    ...(!database && error.params ? { params: error.params } : {}),
    ...(!database && error.presentation ? { presentation: error.presentation } : {}),
    ...(!database && error.errorReason ? { errorReason: error.errorReason } : {}),
    ...(!database && error.issues?.length ? { issues: error.issues.slice(0, 50) } : {}),
    ...(!database && error.validationIssues?.length ? { validationIssues: error.validationIssues } : {}),
    ...(!database && error.validation ? { validation: error.validation } : {}),
  }
}

function errorResponse(context: { json: (body: unknown, status?: number) => Response }, status: number, code: string, message: string,
  details?: { readonly params?: import('aonida/internal').OperationParameters; readonly presentation?: import('aonida/internal').OperationMessage; readonly errorReason?: import('aonida/internal').OperationErrorReason }): Response {
  return context.json({ error: { code, message, ...details } }, status)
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
function readPaginationParameter(params: URLSearchParams, config: import('@aonida/sdk/contracts').PaginationConfig | undefined, maxLimit: number): Pagination | undefined {
  const raw = params.get('pagination')
  if (raw === null) return undefined
  if (raw.length > 4096) throw new OperationError('INVALID_PAGINATION', 'Invalid pagination options or limit.')
  let value: unknown
  try { value = raw === 'true' ? true : raw === 'false' ? false : JSON.parse(raw) }
  catch { throw new OperationError('INVALID_PAGINATION', 'Invalid pagination options or limit.') }
  const plan = normalizePagination(value, config, maxLimit)
  if (plan.page > 1_000_000) throw new OperationError('INVALID_PAGINATION', 'Page must not exceed 1000000.')
  return value as Pagination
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

function tagQuery(params: URLSearchParams): { tags?: import('../contracts/dashboard/tags.js').TagFilter } {
  const raw = params.get('tags')
  if (raw === null) return {}
  try {
    if (raw.length <= 4096) return { tags: JSON.parse(raw) }
  } catch { /* Report a query error without reflecting input. */ }
  throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid tag filter.')
}

function mediaCatalogQuery(url: string): MediaCatalogQuery {
  const params = requireSearch(url, ['model', 'kinds', 'search', 'sort', 'pagination', 'from', 'to', 'minBytes', 'maxBytes', 'filterExpression', 'tags'])
  const models = params.get('model')?.split(',')
  if (models && (models.length > 100 || models.some(model => !model || model.length > 100))) {
    throw new OperationError('INVALID_OPERATION', 'Invalid media collections.', { errorReason: 'mediaCollectionUnavailable' })
  }
  const kinds = mediaKindList(params.get('kinds'))
  const sort = params.get('sort') as MediaSort | null
  if (sort !== null && !mediaSorts.includes(sort)) throw new OperationError('INVALID_OPERATION', 'Invalid media sort.', { errorReason: 'mediaSearchInvalid' })
  const pagination = readPaginationParameter(params, undefined, 100)
  const numbers = Object.fromEntries(['minBytes', 'maxBytes'].flatMap(key => {
    const value = optionalQueryInt(params, key)
    return value !== undefined ? [[key, value]] : []
  }))
  const strings = Object.fromEntries(['search', 'from', 'to'].flatMap(key => {
    const value = params.get(key)
    return value !== null ? [[key, value]] : []
  }))
  const filterExpression = readFilterExpression(params.get('filterExpression'), parseMediaFilterExpression)
  return { ...numbers, ...strings, ...tagQuery(params), ...(pagination !== undefined ? { pagination } : {}), ...(filterExpression?.length ? { filterExpression } : {}), ...(models ? { model: models } : {}), ...(kinds ? { kinds } : {}), ...(sort ? { sort } : {}) }
}

function dashboardMediaMetadata(metadata: NonNullable<Awaited<ReturnType<import('aonida/internal').MediaAPI['stat']>>>) {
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

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declaredLength = request.headers.get('content-length')
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) return null
  const reader = request.clone().body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) { await reader.cancel(); return null }
      chunks.push(value)
    }
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch { return null }
  finally { reader.releaseLock() }
}

function parsePresentationTTL(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value)
  if (!match) throw new Error('Invalid Presentation share lifetime')
  const unit = { s: 1, m: 60, h: 3600, d: 86400 }[match[2] as 's' | 'm' | 'h' | 'd']
  const seconds = Number(match[1]) * unit
  if (!Number.isSafeInteger(seconds) || seconds < 1) throw new Error('Invalid Presentation share lifetime')
  return seconds
}

function parsePresentationPerspective(value: unknown, mode: 'live' | 'share' | 'published'):
  'published' | 'draft' | { release: string } | { at: string } | null {
  if (value === undefined) return mode === 'published' ? 'published' : 'draft'
  if (value === 'published' || value === 'draft') return value
  if (!isRecord(value) || Object.keys(value).length !== 1) return null
  if (typeof value.release === 'string' && value.release.length > 0) return { release: value.release }
  if (typeof value.at === 'string' && !Number.isNaN(Date.parse(value.at))) return { at: new Date(value.at).toISOString() }
  return null
}

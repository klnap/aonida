import type { CompiledField, CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { HumanActor, RestrictedActor } from 'aonida/contracts/actor'
import type { Where } from '../content/types.js'
import type { ProjectAPI } from '../localization/localization.js'
import type { TranslationAPI } from '../localization/translation.js'
import { managementOperations, matchManagementOperation } from "aonida/contracts/management"
import { authorizeAccess, authorizeHumanPermissions } from './authorization.js'
import type { AccessDecision } from './authorization.js'
import { authorizeRoleFieldWrite, fieldPermissionId, roleHasEveryFieldGrant } from './permissions.js'
import {
  actorFieldPermissions, allSecretFieldPermissions, containsReadableRelationship, forbiddenDocumentWriteField, isDocumentSortAllowed, isRoleQueryablePath, isRoleSupportedField,
  roleFieldScope, canReadOrganizerScope, canOrganize, canManagePublication, nativeUserReferencePermission, permissionSegment, roleCanReadRelationshipTargets, roleReadableFields,
  secretFieldPermissions, whereFieldNames,
} from './field-access.js'

interface ManagementCapabilities {
  readonly ordering: Pick<NonNullable<import('aonida/database').DatabaseAdapter['ordering']>, 'sources'>
  readonly schema: Pick<CompiledSchema, 'models'>
  readonly project: Pick<ProjectAPI, 'get'>
  readonly translation: Pick<TranslationAPI, 'eligibleFields'>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const canonicalLocale = (value: unknown): string | undefined => { try { return typeof value === 'string' ? Intl.getCanonicalLocales(value)[0] : undefined } catch { return undefined } }

function translationFieldPermissions(runtime: ManagementCapabilities, operation: string, modelId: string, body: Record<string, unknown>) {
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

function mediaSelection(url: URL) {
  const values = url.searchParams.getAll('model')
  if (values.length !== 1 || url.searchParams.has('models')) return []
  return [...new Set(values[0]!.split(','))]
}

const retirementOperations = new Set(['previewMediaRetirement', 'revalidateMediaRetirement', 'confirmMediaRetirement'])

export function authorizeMediaAccess(models: CompiledSchema['models'], actor: HumanActor, operationId: string,
  modelId?: string, selected: readonly string[] = []): AccessDecision {
  const retirementReview = retirementOperations.has(operationId)
  const needs: 'media:read' | 'media:write' | 'media:delete' = operationId === 'uploadMediaFile' || operationId === 'createMediaRendition' || operationId === 'updateMediaMetadata'
    ? 'media:write' : operationId === 'deleteMedia' || retirementReview ? 'media:delete' : 'media:read'
  const mediaGrant = authorizeHumanPermissions(actor, [needs])
  if (!mediaGrant.allowed) return mediaGrant
  const readable = (model: CompiledSchema['models'][number]) =>
    model.access?.read === undefined && authorizeHumanPermissions(actor, ['media:read', `model.${permissionSegment(model.id)}:read`]).allowed &&
    roleHasEveryFieldGrant(model.id, model.fields, roleFieldScope(model, models, actor.permissions), 'read')
  if (operationId === 'listMedia') {
    if (!selected.length || new Set(selected).size !== selected.length) return { allowed: false, reason: 'Role-authorized Media queries must name unique upload models.' }
    for (const id of selected) {
      const model = models.find(candidate => candidate.id === id)
      if (!model?.upload || !readable(model))
        return { allowed: false, reason: 'Media catalogs require read access to each selected model and its metadata.' }
    }
    return { allowed: true }
  }
  const model = models.find(candidate => candidate.id === modelId)
  if (!model?.upload) return { allowed: false, reason: 'Media access requires an upload model.' }
  const action = operationId === 'uploadMediaFile' ? 'create' : operationId === 'deleteMedia' || retirementReview ? 'delete' : operationId === 'updateMediaMetadata' || operationId === 'createMediaRendition' ? 'update' : 'read'
  const modelGrant = authorizeHumanPermissions(actor, [`model.${permissionSegment(model.id)}:${action}`])
  if (!modelGrant.allowed) return modelGrant
  if (!readable(model) || (action === 'create' && !roleHasEveryFieldGrant(model.id, model.fields, actor.permissions, 'write'))) {
    return { allowed: false, reason: 'Media requires readable metadata and upload requires write access to every asset field.' }
  }
  if (operationId === 'getMediaUsage') {
    if (!authorizeHumanPermissions(actor, ['references:read']).allowed ||
      models.some(candidate => candidate.access?.read !== undefined || candidate.upload && !authorizeHumanPermissions(actor, ['media:read']).allowed ||
        !authorizeHumanPermissions(actor, [`model.${permissionSegment(candidate.id)}:read`]).allowed ||
        !roleHasEveryFieldGrant(candidate.id, candidate.fields, actor.permissions, 'read'))) {
      return { allowed: false, reason: 'Media usage spans models and requires read access to every model and references.' }
    }
  }
  return { allowed: true }
}

/** Applies the classified Management permissions to the server-verified actor and request targets. */
export function createManagementPolicy(runtime: ManagementCapabilities,
  readBody: (request: Request, maxBytes: number) => Promise<unknown>,
  readWhere: (value: string) => Where,
  scheduleModel: (id: string) => Promise<string | undefined>,
) {
  function releaseScope(actor: HumanActor) {
    return runtime.schema.models.flatMap(model => {
      if (!model.publishing || model.access !== undefined ||
          !canManagePublication(model, runtime.schema.models, actor.permissions)) return []
      return (['publish', 'unpublish'] as const).flatMap(operation =>
        actor.permissions.includes('publication:' + operation) &&
        actor.permissions.includes(`model.${permissionSegment(model.id)}:${operation}`)
          ? [{ model: model.id, operation, revisions: Boolean(model.lifecycle.revisions) && actor.permissions.includes('revisions:restore') }]
          : [])
    })
  }

  // These hints can only narrow record access. Each actual request still runs authorizeRestricted.
  function restrictedRecordCapabilities(actor: RestrictedActor, model: CompiledModel, locale?: string) {
    const grants = actorFieldPermissions(actor, model.id, model, runtime.schema.models)
    const allowed = (id: string) => {
      const rule = managementOperations.find(operation => operation.id === id)?.access
      return !!rule && authorizeAccess(actor, rule, {
        model: model.id, ...(locale ? { locale } : {}),
        ...(id === 'updateDocument' ? { scope: 'localized' } : {}),
      }).allowed
    }
    const writable = !grants || roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')
    return {
      update: allowed('updateDocument') && (!grants || model.fields.some(field =>
        (actor.access.locales === '*' || field.localized) && authorizeRoleFieldWrite(model.id, field, undefined, grants))),
      delete: writable && allowed('trashDocument'),
      restore: writable && allowed('restoreTrashedDocument'),
      publish: model.publishing && writable && allowed('publishDocument') &&
        (!grants || roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')),
      unpublish: model.publishing && allowed('unpublishDocument'),
    }
  }

  /** Machine credentials may only call classified Management operations, and only within their permissions, models and locales. */
  async function authorizeRestricted(request: Request, method: string, actor: RestrictedActor): Promise<AccessDecision> {
    const url = new URL(request.url)
    const matched = matchManagementOperation(method, url.pathname)
    // Dashboard routes, setup and anything unclassified stay with signed-in administrators.
    if (!matched) return { allowed: false, reason: 'This route is available to signed-in administrators only.' }
    const rule = matched.operation.access
    if (rule.humanOnly) return { allowed: false, reason: 'This operation requires a signed-in user.' }
    let body: Record<string, unknown> = {}
    if (!matched.operation.multipartBody && (rule.locale === 'body' || rule.locales || rule.shared || rule.fieldAccess || actor.type === 'machine' && actor.kind === 'secret' && actor.access.fields !== undefined && ['POST', 'PUT', 'PATCH'].includes(method))) {
      const length = Number(request.headers.get('content-length') ?? 0)
      if (length <= 1_048_576) {
        try { const parsed = await readBody(request.clone(), 1_048_576); if (isRecord(parsed)) body = parsed } catch { /* the handler answers invalid JSON */ }
      }
    }
    const locale = rule.locale === 'query' ? canonicalLocale(url.searchParams.get('locale')) : rule.locale === 'path' ? canonicalLocale(matched.params.locale) : rule.locale === 'body' ? canonicalLocale(body.locale) : undefined
    const locales = rule.locales ? [canonicalLocale(body.sourceLocale), canonicalLocale(body.targetLocale)].filter((value): value is string => value !== undefined) : undefined
    const fieldPermissions = rule.fieldAccess && matched.params.model
      ? translationFieldPermissions(runtime, matched.operation.id, matched.params.model, body)
      : undefined
    const grantedFieldPermissions = rule.fieldAccess && actor.type === 'machine' && actor.kind === 'secret' && actor.access.fields !== undefined && matched.params.model
      ? secretFieldPermissions(matched.params.model, runtime.schema.models.find(model => model.id === matched.params.model)?.fields ?? [], actor.access.fields.find(grant => grant.model === matched.params.model)?.fields ?? [], runtime.schema.models, actor.access.fields, actor.access.models)
      : undefined
    const decision = authorizeAccess(actor, rule, {
      ...(matched.params.model ? { model: matched.params.model } : {}),
      ...(locale ? { locale } : {}), ...(locales ? { locales } : {}),
      ...(fieldPermissions ? { fieldPermissions } : {}),
      ...(grantedFieldPermissions ? { grantedFieldPermissions } : {}),
      ...(url.searchParams.get('stage') ? { stage: url.searchParams.get('stage')! } : {}),
      ...(rule.mediaModels ? { models: mediaSelection(url) } : {}),
      ...(typeof body.scope === 'string' ? { scope: body.scope } : {}), includeShared: body.includeShared === true,
    })
    if (!decision.allowed || actor.type !== 'machine' || actor.kind !== 'secret' || actor.access.fields === undefined) return decision
    if (rule.permission === 'transfer:import' || rule.permission === 'transfer:export') return decision
    const fieldGrants = actor.access.fields
    const operation = matched.operation.id
    if (operation === 'listTrash') {
      const modelId = url.searchParams.get('model')
      const model = modelId && runtime.schema.models.find(candidate => candidate.id === modelId)
      if (!model || model.upload || model.singleton || !roleHasEveryFieldGrant(model.id, model.fields,
        secretFieldPermissions(model.id, model.fields, actor.access.fields.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, actor.access.fields, actor.access.models), 'read')) {
        return { allowed: false, reason: 'Secret Key Trash reads require one model and read grants for every field.' }
      }
      return { allowed: true }
    }
    if (operation === 'listMedia') {
      const modelIds = mediaSelection(url)
      if (!modelIds.length || modelIds.some(id => {
        const model = runtime.schema.models.find(candidate => candidate.id === id)
        return !model?.upload || !roleHasEveryFieldGrant(model.id, model.fields,
          secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, actor.access.models), 'read')
      })) return { allowed: false, reason: 'Secret Key Media reads require explicit upload models and read grants for every asset field.' }
      return { allowed: true }
    }
    // These routes identify a source model but can reveal records from other models.
    if (operation === 'getMediaUsage' || operation === 'listDocumentDependencies' || operation === 'previewDocumentImpact') {
      const allReadable = runtime.schema.models.every(model => roleHasEveryFieldGrant(model.id, model.fields,
        secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, actor.access.models), 'read'))
      if (!allReadable) return { allowed: false, reason: operation === 'getMediaUsage'
        ? 'Media usage reads require read grants for every field in every model.'
        : 'This cross-model operation requires read grants for every field.' }
      if (operation === 'getMediaUsage') return { allowed: true }
    }
    if (!matched.params.model) return decision
    const model = runtime.schema.models.find(candidate => candidate.id === matched.params.model)
    if (!model) return { allowed: false, reason: 'The credential model no longer exists.' }
    const grants = secretFieldPermissions(model.id, model.fields, fieldGrants.find(grant => grant.model === model.id)?.fields ?? [], runtime.schema.models, fieldGrants, actor.access.models)
    if (operation === 'listDocuments') {
      const readable = new Set(roleReadableFields(model.id, model.fields, grants))
      const requested = url.searchParams.get('fields')?.split(',') ?? [...readable]
      if (requested.some(field => !readable.has(field))) return { allowed: false, reason: 'The Secret Key cannot read one or more requested fields.' }
      let where: Where | undefined
      try { where = url.searchParams.has('where') ? readWhere(url.searchParams.get('where')!) : undefined }
      catch { return { allowed: false, reason: 'The Secret Key query filter is invalid.' } }
      if (where && [...whereFieldNames(where, model.fields)].some(path => !isRoleQueryablePath(model.id, model.fields, path, grants, true))) return { allowed: false, reason: 'The Secret Key cannot filter by one or more fields.' }
      const sort = url.searchParams.get('sort')?.split(',') ?? []
      if (sort.some(value => !isDocumentSortAllowed(model, value, grants))) {
        return { allowed: false, reason: 'The Secret Key cannot sort by one or more fields.' }
      }
      if (containsReadableRelationship(model.id, model.fields, grants) && !roleCanReadRelationshipTargets(model.fields, runtime.schema.models, allSecretFieldPermissions(runtime.schema.models, actor))) {
        return { allowed: false, reason: 'Relationship projections require read grants on every target model and field.' }
      }
      return { allowed: true }
    }
    if (operation === 'getDocument' || operation === 'getSingleton') {
      if (containsReadableRelationship(model.id, model.fields, grants) && !roleCanReadRelationshipTargets(model.fields, runtime.schema.models, allSecretFieldPermissions(runtime.schema.models, actor))) {
        return { allowed: false, reason: 'Relationship projections require read grants on every target model and field.' }
      }
      return { allowed: true }
    }
    if (operation === 'createDocument' || operation === 'updateDocument' || operation === 'saveSingleton') {
      if (!isRecord(body.data)) return { allowed: false, reason: 'A Secret Key content write requires a data object.' }
      const localizedScope = body.scope === 'localized' ? true : body.scope === 'shared' ? false : undefined
      const denied = forbiddenDocumentWriteField(model, body.data, grants, localizedScope)
      if (denied !== undefined) return { allowed: false, reason: `The Secret Key cannot write the ${denied} field or one of its nested fields.` }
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
    if (operation === 'uploadMediaFile' || operation === 'createMediaRendition' || operation === 'downloadMediaFile' || operation === 'deleteMedia' ||
      retirementOperations.has(operation)) return { allowed: true }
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
  async function authorizeRoleManagement(request: Request, method: string, actor: HumanActor): Promise<AccessDecision> {
    const url = new URL(request.url)
    // Taxonomy scopes placements transactionally. Ordering requires full visibility of its selected context.
    const organizer = /^\/api\/admin\/management\/v1\/models\/([^/]+)\/(hierarchy|ordering)(?:\/(sources|contexts))?$/.exec(url.pathname)
    if (organizer && (method === 'GET' || method === 'PUT' && !organizer[3])) {
      const model = runtime.schema.models.find(item => item.id === organizer[1])
      const write = method === 'PUT'
      const grants = actor.permissions
      if (!model || !canOrganize(model, runtime.schema.models, grants, write, organizer[2] === 'hierarchy' ? 'hierarchy' : 'ordering'))
        return { allowed: false, reason: 'Organizer access requires the entire affected scope.' }
      if (organizer[2] === 'ordering') {
        const body = write ? await readBody(request, 1_048_576) : undefined
        const source = isRecord(body) ? body.source : url.searchParams.get('source')
        if (organizer[3] === 'contexts' || source !== undefined && source !== null && source !== 'global') {
          const settings = await runtime.ordering.sources({ model: model.id })
          const selected = settings.sources.find(item => item.enabled && item.key === source)
          const target = runtime.schema.models.find(item => item.id === selected?.contextModel)
          if (!target || !canReadOrganizerScope(target, runtime.schema.models, grants))
            return { allowed: false, reason: 'Ordering requires access to the selected context.' }
        }
      }
      return url.searchParams.get('stage') === 'published'
        ? authorizeHumanPermissions(actor, ['publication:publish', `model.${permissionSegment(model.id)}:publish`])
        : { allowed: true }
    }
    if (method === 'POST' && url.pathname === '/api/admin/media/delete') {
      const body = await readBody(request, 1_048_576)
      if (!isRecord(body) || !Array.isArray(body.assets) || body.assets.length < 1 || body.assets.length > 100) {
        return { allowed: false, reason: 'Media deletion requires 1 to 100 explicit asset identities.' }
      }
      const grant = authorizeHumanPermissions(actor, ['media:delete'])
      if (!grant.allowed) return grant
      for (const asset of body.assets) {
        if (!isRecord(asset) || typeof asset.model !== 'string' || typeof asset.id !== 'string') {
          return { allowed: false, reason: 'Every media deletion item must name a model and asset id.' }
        }
        const model = runtime.schema.models.find(candidate => candidate.id === asset.model)
        if (!model?.upload || !authorizeHumanPermissions(actor, [`model.${permissionSegment(model.id)}:delete`]).allowed) {
          return { allowed: false, reason: 'The user cannot delete one or more selected assets.' }
        }
      }
      return { allowed: true }
    }
    const matched = matchManagementOperation(method, url.pathname)
    if (!matched) return { allowed: false, reason: 'This route remains available to the protected Super Admin only.' }
    const rule = matched.operation.access
    const operation = matched.operation.id
    if (operation === 'tags') return authorizeHumanPermissions(actor, ['tags:read'])
    const schedule = ['listPublicationSchedules', 'getPublicationSchedule', 'createPublicationSchedule',
      'updatePublicationSchedule', 'cancelPublicationSchedule', 'retryPublicationSchedule'].includes(operation)
    const release = ['listContentReleases', 'getContentRelease', 'createContentRelease', 'updateContentRelease',
      'reviewContentRelease', 'publishContentRelease', 'retryContentRelease', 'scheduleContentRelease',
      'rescheduleContentRelease', 'cancelContentRelease', 'archiveContentRelease'].includes(operation)
    // Private authoring is checked again against the actual member and its source.
    if (operation === 'editContentReleaseCampaign')
      return authorizeHumanPermissions(actor, ['documents:read', 'documents:write'])
    if (operation === 'createContentRelease' && !releaseScope(actor).length) {
      const body = await readBody(request.clone(), 1_048_576)
      if (isRecord(body) && Array.isArray(body.entries) && body.entries.length === 0)
        return authorizeHumanPermissions(actor, ['documents:read', 'documents:write'])
    }
    if (release) {
      // The handlers bind this scope to the stored version and any replacement entries.
      if (!releaseScope(actor).length) return { allowed: false, reason: 'No eligible publication scope.' }
      return authorizeHumanPermissions(actor, ['documents:write'])
    }
    if (schedule) {
      // Schedule model identity is immutable. Never take it from a query override on an ID route.
      let id: string | null = null
      if (operation === 'createPublicationSchedule') id = matched.params.model ?? ''
      else if (operation === 'listPublicationSchedules') id = url.searchParams.get('model')
      else if (schedule) {
        const grant = authorizeHumanPermissions(actor, [
          operation === 'retryPublicationSchedule' ? 'publication:schedule-retry' : 'publication:schedule-manage',
        ])
        if (!grant.allowed) return grant
        const stored = matched.params.id && await scheduleModel(matched.params.id)
        if (!stored) return { allowed: false, reason: 'Publication schedule unavailable.' }
        id = stored
      }
      const scope = runtime.schema.models.filter(model => model.publishing && (id == null || model.id === id))
      if (!scope.length || scope.some(model => model.access !== undefined ||
          !canManagePublication(model, runtime.schema.models, actor.permissions)))
        return { allowed: false, reason: 'Publication requires access to the affected collections.' }
      if (operation === 'listPublicationSchedules') return authorizeHumanPermissions(actor, ['publication:schedule-manage'])
      // Scheduling also enforces the owner, action and expected version.
      return { allowed: true }
    }
    if (matched.operation.id === 'listEditorialCalendar') {
      const required = ['publication:schedule-manage', 'documents:read']
      const modelId = url.searchParams.get('model')
      if (modelId) required.push(`model.${permissionSegment(modelId)}:read`)
      return authorizeHumanPermissions(actor, required)
    }
    if (matched.operation.id === 'lookupActiveIdentities') {
      if (actor.type !== 'user') return { allowed: false, reason: 'Identity directory lookup requires a signed-in human user.' }
      const modelId = url.searchParams.get('model')
      const path = url.searchParams.get('field')
      const model = runtime.schema.models.find(candidate => candidate.id === modelId)
      const field = model && path ? nativeUserReferencePermission(model.fields, path) : undefined
      if (!model || !field) return { allowed: false, reason: 'Identity lookup requires a registered native user-reference field.' }
      const modelWrite = authorizeHumanPermissions(actor,
        [`model.${permissionSegment(model.id)}:create`, `model.${permissionSegment(model.id)}:update`], true)
      if (!modelWrite.allowed) return modelWrite
      return authorizeHumanPermissions(actor, [fieldPermissionId(model.id, field.path, 'write', field.block)])
    }
    if (matched.operation.id === 'getOwnProfile' || matched.operation.id === 'updateOwnProfile') return { allowed: true }
    if (['getContentTransferJob', 'cancelContentTransferJob', 'downloadContentTransferJob'].includes(matched.operation.id)) {
      return authorizeHumanPermissions(actor, ['transfer:import', 'transfer:export'], true)
    }
    if (rule.permission === 'human') return { allowed: false, reason: 'This operation is available to the protected Super Admin only.' }
    if (rule.humanOnly) return authorizeHumanPermissions(actor, [rule.permission])
    if (matched.operation.id.startsWith('listAccessTeam') || matched.operation.id === 'listAssignableTeamRoles' || matched.operation.id === 'listAccessRoleTeams' || matched.operation.id === 'listAccessUserTeams' ||
      matched.operation.id === 'createAccessTeam' || matched.operation.id === 'updateAccessTeam' || matched.operation.id === 'deleteAccessTeam' ||
      matched.operation.id === 'changeAccessTeamMembers' || matched.operation.id === 'changeAccessTeamRoles' || matched.operation.id === 'changeAccessUserTeams') {
      return authorizeHumanPermissions(actor, [rule.permission])
    }
    if (matched.operation.id === 'listModels' || matched.operation.id === 'getModel' ||
      matched.operation.id === 'getProject' || matched.operation.id === 'listAccessPermissions' || matched.operation.id === 'getOpenApi') {
      return authorizeHumanPermissions(actor, [rule.permission])
    }
    if (rule.permission === 'transfer:import' || rule.permission === 'transfer:export') {
      return authorizeHumanPermissions(actor, [rule.permission])
    }
    const operationId = matched.operation.id
    if (operationId === 'translateField' || operationId === 'translateDocument' || operationId === 'translateMissing') {
      const modelId = matched.params.model
      const model = modelId ? runtime.schema.models.find(candidate => candidate.id === modelId) : undefined
      if (!model) return { allowed: false, reason: 'The translation model is unavailable.' }
      const body = await readBody(request, 1_048_576)
      if (!isRecord(body)) return { allowed: false, reason: 'A translation request body is required.' }
      const fields = translationFieldPermissions(runtime, operationId, model.id, body)
      const required = ['translation:generate', 'documents:read', 'documents:write',
        `model.${permissionSegment(model.id)}:read`, `model.${permissionSegment(model.id)}:update`,
        ...fields.flatMap(field => [field.read, field.write])]
      return authorizeHumanPermissions(actor, required)
    }
    const mediaOperations = new Set(['listMedia', 'getMediaMetadata', 'getMediaUsage', 'listMediaRenditions', 'createMediaRendition',
      'downloadMediaFile', 'uploadMediaFile', 'updateMediaMetadata', 'deleteMedia', ...retirementOperations])
    if (mediaOperations.has(operationId)) {
      const decision = authorizeMediaAccess(runtime.schema.models, actor, operationId, matched.params.model,
        mediaSelection(url))
      if (!decision.allowed) return decision
      if (operationId === 'updateMediaMetadata') {
        const model = runtime.schema.models.find(candidate => candidate.id === matched.params.model)!
        const body = await readBody(request, 1_048_576)
        if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'A role-authorized metadata update requires a data object.' }
        for (const [key, value] of Object.entries(body.data)) {
          const field = model.fields.find(candidate => candidate.name === key)
          if (!field || !authorizeRoleFieldWrite(model.id, field, value, actor.permissions)) {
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
      if (!model || model.upload || model.singleton || (model.hierarchy && model.access !== undefined) || model.fields.some(field => !isRoleSupportedField(field))) {
        return { allowed: false, reason: 'This model does not have a supported role-authorized Trash policy.' }
      }
      const trashRead = authorizeHumanPermissions(actor, [rule.permission])
      if (!trashRead.allowed) return trashRead
      const modelRead = authorizeHumanPermissions(actor, [`model.${permissionSegment(model.id)}:read`])
      if (!modelRead.allowed) return modelRead
      if (!roleHasEveryFieldGrant(model.id, model.fields, actor.permissions, 'read')) {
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
    if (!model || model.hierarchy && model.access !== undefined && !['listDocuments', 'getDocument'].includes(operationId))
      return { allowed: false, reason: 'Unsupported document scope.' }
    const fieldScope = roleFieldScope(model, runtime.schema.models, actor.permissions)
    if (fieldScope !== actor.permissions && (model.upload || model.singleton ||
        !['listDocuments', 'getDocument', 'createDocument', 'updateDocument'].includes(operationId)))
      return { allowed: false, reason: 'This operation requires access to all related resources.' }
    const hasModelGrant = (action: string, corePermission: string) => authorizeHumanPermissions(actor, [corePermission, `model.${permissionSegment(model.id)}:${action}`], true)
    const requireAllFields = (action: 'read' | 'write') => roleHasEveryFieldGrant(model.id, model.fields, fieldScope, action)
    if (model.upload && (operationId === 'getDocument' || operationId === 'updateDocument')) {
      const mediaGrant = authorizeHumanPermissions(actor, [operationId === 'getDocument' ? 'media:read' : 'media:write'])
      if (!mediaGrant.allowed) return mediaGrant
      const actionGrant = authorizeHumanPermissions(actor, [`model.${permissionSegment(model.id)}:${operationId === 'getDocument' ? 'read' : 'update'}`])
      if (!actionGrant.allowed) return actionGrant
      if (operationId === 'getDocument') {
        if (!requireAllFields('read')) return { allowed: false, reason: 'Reading asset records requires read grants for every asset field.' }
        return { allowed: true }
      }
      const body = await readBody(request, 1_048_576)
      if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'Asset metadata writes require a data object.' }
      for (const [key, value] of Object.entries(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        if (!field || !authorizeRoleFieldWrite(model.id, field, value, fieldScope)) {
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
        !authorizeHumanPermissions(actor, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed)) {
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
      if (!requireAllFields('read')) return { allowed: false, reason: 'The singleton result requires full read access.' }
      if (!model.singleton) return { allowed: false, reason: 'Singleton writes require a singleton model.' }
      const body = await readBody(request, 1_048_576)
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
        if (!field ||
          !authorizeRoleFieldWrite(model.id, field, value, fieldScope, field.name, undefined, localizedScope)) {
          return { allowed: false, reason: `The user cannot write the ${key} singleton field or one of its nested fields.` }
        }
      }
      return { allowed: true }
    }
    if (operationId === 'getDocumentLocalization' && model.localization !== 'none' &&
        !requireAllFields('read') && url.pathname.endsWith('/localization')) {
      if (!roleReadableFields(model.id, model.fields, fieldScope).length ||
          url.searchParams.get('stage') === 'published' && (!model.publishing ||
            !authorizeHumanPermissions(actor, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed))
        return { allowed: false, reason: 'This localization workspace is unavailable.' }
      return hasModelGrant('read', rule.permission)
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
        grant = authorizeHumanPermissions(actor, [permission])
        if (grant.allowed) grant = authorizeHumanPermissions(actor, [`model.${permissionSegment(model.id)}:${action}`])
      }
      if (grant.allowed && operationId === 'previewDocumentImpact') {
        const impactPermission = impact === 'publish' || impact === 'publish-all' ? 'publication:publish'
          : impact === 'unpublish' ? 'publication:unpublish' : 'trash:write'
        grant = authorizeHumanPermissions(actor, [impactPermission])
      }
      if (!grant.allowed) return grant
      if ((operationId.includes('Revision') || operationId === 'restoreDocumentRevision') && !model.lifecycle.revisions) {
        return { allowed: false, reason: 'Revision operations require revision history.' }
      }
      if ((operationId.startsWith('publish') || operationId === 'unpublishDocument' || operationId === 'getDocumentLifecycle') && !model.publishing) {
        return { allowed: false, reason: 'Publication operations require a publishing model.' }
      }
      if ((operationId === 'getDocumentLocalization' || operationId === 'publishAllDocumentLocales') && model.localization === 'none') {
        return { allowed: false, reason: 'This model has no locale variants.' }
      }
      if (!requireAllFields('read') ||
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
        if (stage === 'published' && !authorizeHumanPermissions(actor, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed) {
          return { allowed: false, reason: 'Reading every locale at the published stage requires publication access for this model.' }
        }
      }
      if ((operationId === 'createDocumentLocale' || operationId === 'deleteDocumentLocale') && model.localization === 'none') {
        return { allowed: false, reason: 'Locale variants require a localized model.' }
      }
      if (operationId === 'createDocumentLocale') {
        const body = await readBody(request, 1_048_576)
        if (!isRecord(body) || !isRecord(body.data) || !canonicalLocale(body.locale)) return { allowed: false, reason: 'Creating a locale variant requires one locale and a data object.' }
        for (const [key, value] of Object.entries(body.data)) {
          const field = model.fields.find(candidate => candidate.name === key)
          if (!field || !authorizeRoleFieldWrite(model.id, field, value, fieldScope, field.name, undefined, true)) {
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
      !authorizeHumanPermissions(actor, ['publication:publish', `model.${permissionSegment(model.id)}:publish`]).allowed)) {
      return { allowed: false, reason: 'Published content requires publication access for this model.' }
    }
    const documentWrite = operationId === 'createDocument' || operationId === 'updateDocument'
    if (!documentWrite && model.localization !== 'none') {
      const allLocales = url.searchParams.get('workspace') === 'all' || url.searchParams.get('allLocales') === 'true'
      const locale = canonicalLocale(url.searchParams.get('locale'))
      if (!locale && !allLocales) return { allowed: false, reason: 'Role-authorized reads of localized content require one explicit locale or the all-locales workspace.' }
      const project = await runtime.project.get()
      if (locale && !project.locales.some(entry => entry.code === locale)) return { allowed: false, reason: 'The requested locale is not registered.' }
      if (allLocales && operationId !== 'getDocument' && !roleHasEveryFieldGrant(model.id, model.fields, fieldScope, 'read')) {
        return { allowed: false, reason: 'The all-locales workspace requires read grants for every model field.' }
      }
    }
    if (documentWrite) {
      const body = await readBody(request, 1_048_576)
      if (!isRecord(body) || !isRecord(body.data)) return { allowed: false, reason: 'A role-authorized content write requires a data object.' }
      if (body.includeShared !== undefined) return { allowed: false, reason: 'Role-authorized writes cannot override shared-field inclusion.' }
      if (model.localization === 'none' && (body.locale !== undefined || body.scope !== undefined)) {
        return { allowed: false, reason: 'This model does not accept locale or scope overrides.' }
      }
      if (model.localization !== 'none') {
        // Dashboard mutations carry the locale in the body. Never authorize a different query locale.
        if (operationId === 'updateDocument' && body.scope !== 'shared' && body.scope !== 'localized') {
          return { allowed: false, reason: 'Updating localized content requires an explicit shared or localized scope.' }
        }
        if (operationId === 'updateDocument' && body.scope === 'shared') {
          if (body.locale !== undefined || url.searchParams.has('locale')) return { allowed: false, reason: 'Shared-field updates must omit locale.' }
        } else {
          const locale = canonicalLocale(body.locale)
          if (!locale || (url.searchParams.has('locale') && canonicalLocale(url.searchParams.get('locale')) !== locale)) {
            return { allowed: false, reason: 'A localized write requires one explicit locale.' }
          }
          if (!(await runtime.project.get()).locales.some(entry => entry.code === locale)) {
            return { allowed: false, reason: 'The requested locale is not registered.' }
          }
        }
      }
      if (!hasModelGrant('read', 'documents:read').allowed || !roleReadableFields(model.id, model.fields, fieldScope).length)
        return { allowed: false, reason: 'Document mutations require a readable result.' }
      const action = operationId === 'createDocument' ? 'create' : 'update'
      const actionGrant = authorizeHumanPermissions(actor, [rule.permission, `model.${permissionSegment(model.id)}:${action}`], true)
      if (!actionGrant.allowed) return actionGrant
      for (const key of Object.keys(body.data)) {
        const field = model.fields.find(candidate => candidate.name === key)
        const localizedScope = body.scope === 'localized' ? true : body.scope === 'shared' ? false : undefined
        if (!field ||
          !authorizeRoleFieldWrite(model.id, field, body.data[key], fieldScope, field.name, undefined, localizedScope)) {
          return { allowed: false, reason: `The user cannot write the ${key} field or one of its nested fields.` }
        }
      }
      return { allowed: true }
    }
    const modelPermission = `model.${permissionSegment(model.id)}:read`
    const modelGrant = authorizeHumanPermissions(actor, [rule.permission, modelPermission], true)
    if (!modelGrant.allowed) return modelGrant
    const readable = roleReadableFields(model.id, model.fields, fieldScope)
    if (!readable.length || !['listDocuments', 'getDocument'].includes(operationId) && !requireAllFields('read')) {
      return { allowed: false, reason: 'This operation returns full records and requires read access to every field in the model.' }
    }
    return { allowed: true }
  }
  return { authorizeRestricted, authorizeRoleManagement, restrictedRecordCapabilities, releaseScope }
}

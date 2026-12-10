import type { CompiledField, CompiledSchema } from '../../../runtime/src/schema.js'
import type { HumanPrincipal, RestrictedPrincipal } from '../../../runtime/src/principal.js'
import type { Where } from '../content/types.js'
import type { ProjectAPI } from '../localization/localization.js'
import type { TranslationAPI } from '../localization/translation.js'
import { matchManagementOperation } from '../../../runtime/src/management-operations.js'
import { authorizeAccess, authorizeHumanPermissions } from './authorization.js'
import type { AccessDecision } from './authorization.js'
import { authorizeRoleFieldWrite, fieldPermissionId, roleHasEveryFieldGrant } from './permissions.js'
import {
  allSecretFieldPermissions, containsReadableRelationship, isRoleQueryablePath, isRoleSupportedField,
  nativeUserReferencePermission, permissionSegment, roleCanReadRelationshipTargets, roleReadableFields,
  secretFieldPermissions, whereFieldNames,
} from './field-access.js'

interface ManagementCapabilities {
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

/** Applies the classified Management permissions to the server-verified principal and request targets. */
export function createManagementPolicy(runtime: ManagementCapabilities,
  readBody: (request: Request, maxBytes: number) => Promise<unknown>,
  readWhere: (value: string) => Where,
) {
  /** Machine credentials may only call classified Management operations, and only within their permissions, models and locales. */
  async function authorizeRestricted(request: Request, method: string, principal: RestrictedPrincipal): Promise<AccessDecision> {
    const url = new URL(request.url)
    const matched = matchManagementOperation(method, url.pathname)
    // Dashboard routes, setup and anything unclassified stay with signed-in administrators.
    if (!matched) return { allowed: false, reason: 'This route is available to signed-in administrators only.' }
    const rule = matched.operation.access
    if (rule.humanOnly) return { allowed: false, reason: 'This operation requires a signed-in user.' }
    let body: Record<string, unknown> = {}
    if (!matched.operation.multipartBody && (rule.locale === 'body' || rule.locales || rule.shared || rule.fieldAccess || principal.type === 'machine' && principal.kind === 'secret' && principal.access.fields !== undefined && ['POST', 'PUT', 'PATCH'].includes(method))) {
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
      try { where = url.searchParams.has('where') ? readWhere(url.searchParams.get('where')!) : undefined }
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
  async function authorizeRoleManagement(request: Request, method: string, principal: HumanPrincipal): Promise<AccessDecision> {
    const url = new URL(request.url)
    if (method === 'POST' && url.pathname === '/api/admin/media/delete') {
      const body = await readBody(request, 1_048_576)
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
    const matched = matchManagementOperation(method, url.pathname)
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
      const body = await readBody(request, 1_048_576)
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
        const body = await readBody(request, 1_048_576)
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
      const body = await readBody(request, 1_048_576)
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
        const body = await readBody(request, 1_048_576)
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
      const body = await readBody(request, 1_048_576)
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
  return { authorizeRestricted, authorizeRoleManagement }
}

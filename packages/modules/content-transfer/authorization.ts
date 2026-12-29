import { authorizeAccess, authorizeHumanPermissions } from '../auth/authorization.js'
import { authorizeRoleFieldWrite, fieldPermissionId, roleHasEveryFieldGrant } from '../auth/permissions.js'
import { OperationError } from 'aonida/errors'
import type { AccessManagementAPI } from '../auth/access-management.js'
import type { CompiledField, CompiledSchema } from 'aonida/models/schema'
import type { LocalAPI, OperationContext } from '../content/types.js'
import type { PermissionRegistry } from '../auth/permissions.js'
import type { ImportExportAuthorization, TransferGrant } from './contracts.js'
import type { TrustedActor } from 'aonida/contracts/actor'
import { allSecretFieldPermissions, containsReadableRelationship, permissionSegment, actorFieldPermissions, roleCanReadRelationshipTargets, roleReadPermission } from '../auth/field-access.js'

export async function currentImportExportAuthorization(
  access: Pick<AccessManagementAPI, 'operationContext'>,
  api: LocalAPI,
  schema: CompiledSchema,
  userId: string,
  modelId: string,
  locale: string | undefined,
  stage: 'draft' | 'published',
  operation: 'import' | 'export',
  grant: TransferGrant,
  queryFields: readonly string[] = [],
): Promise<ImportExportAuthorization> {
  const current = await access.operationContext(userId, 'content-transfer:' + operation).catch(error => {
    if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED')
      throw new OperationError('TRANSFER_ACCESS_DENIED', 'The initiating user is no longer active.')
    throw error
  })
  const active = current.authorization
  const allowed = new Set(grant.permissions)
  const user = {
    ...active,
    superAdmin: active.superAdmin && grant.superAdmin,
    permissions: grant.superAdmin ? active.permissions : active.superAdmin ? grant.permissions
      : active.permissions.filter(permission => allowed.has(permission)),
    roles: active.roles.filter(role => grant.roles.includes(role)),
  }
  const context = { ...current, authorization: user }
  const model = schema.models.find(candidate => candidate.id === modelId)
  if (!model) throw new OperationError('TRANSFER_ACCESS_DENIED', 'The transfer model is no longer available.')
  function deny(): never { throw new OperationError('TRANSFER_ACCESS_DENIED', 'Current permissions do not allow this content transfer.') }
  const has = (permission: string) => user.superAdmin || user.permissions.includes(permission)
  const modelSegment = (id: string) => {
    let segment = id.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    if (!/^[a-z]/.test(segment)) segment = 'x-' + segment
    return segment
  }
  const allFields = (definitions: readonly CompiledSchema['models'][number]['fields'][number][]): readonly CompiledSchema['models'][number]['fields'][number][] =>
    definitions.flatMap(field => [field, ...(field.fields ? allFields(field.fields) : []),
      ...(field.blocks?.flatMap(block => allFields(block.fields)) ?? [])])
  const action = operation === 'export' ? 'read' : 'write'
  const requireBase = (needed: 'read' | 'write') => {
    if (!has('transfer:' + operation) || !has(needed === 'read' ? 'documents:read' : 'documents:write')) deny()
  }
  const requireModel = (target: CompiledSchema['models'][number], action: 'read' | 'create' | 'update') => {
    if (!has('model.' + modelSegment(target.id) + ':' + action)) deny()
  }
  const requireModelWrite = (target: CompiledSchema['models'][number]) => {
    if (!has('model.' + modelSegment(target.id) + ':create') && !has('model.' + modelSegment(target.id) + ':update')) deny()
  }
  const requireField = (target: CompiledSchema['models'][number], path: string, action: 'read' | 'write', seen = new Set<string>()) => {
    if (user.superAdmin) return
    const field = allFields(target.fields).find(candidate => candidate.path === path)
    if (!field) deny()
    const blockId = path.match(/\{([^}]+)\}/)?.[1]
    const logicalPath = path.replace(/\{[^}]+\}/g, '').replace(/\[\]/g, '')
    const prefixes = logicalPath.split('.')
    const blockStart = path.indexOf('{')
    const splitAt = blockStart < 0 ? prefixes.length : path.slice(0, blockStart).replace(/\[\]/g, '').split('.').filter(Boolean).length
    for (let index = 0; index < prefixes.length; index++) {
      const currentPath = prefixes.slice(0, index + 1).join('.')
      const inBlock = blockId && index >= splitAt
      if (!user.superAdmin && !user.permissions.includes(fieldPermissionId(target.id, currentPath, action, inBlock ? blockId : undefined))) deny()
    }
    if (action !== 'read' || !field.relationTo) return
    const targetModel = schema.models.find(candidate => candidate.id === field.relationTo)
    if (!targetModel) deny()
    if (seen.has(targetModel.id)) return
    seen.add(targetModel.id)
    requireModel(targetModel, 'read')
    for (const related of allFields(targetModel.fields)) {
      if (related.type === 'generated' || related.type === 'computed' || related.readOnly) continue
      requireField(targetModel, related.path, 'read', seen)
    }
  }
  requireBase(action)
  if (action === 'read') requireModel(model, 'read')
  else requireModelWrite(model)
  if (operation === 'export') for (const path of queryFields) requireField(model, path, 'read')
  return {
    context,
    assertModel(input) {
      if (input.model !== modelId || input.locale && locale && input.locale !== locale) deny()
      requireBase(input.operation === 'read' ? 'read' : 'write')
      if (input.operation === 'read') requireModel(model, 'read')
      if (input.operation === 'create') requireModel(model, 'create')
      if (input.operation === 'update') requireModel(model, 'update')
    },
    async assertDocument(input) {
      if (input.model !== modelId) deny()
      requireBase(input.operation === 'read' ? 'read' : 'write')
      requireModel(model, input.operation === 'read' ? 'read' : 'update')
      await api.assertRecordAccess({ ...input, stage: input.stage ?? stage, context })
    },
    assertFields(input) {
      if (input.model !== modelId || input.locale && locale && input.locale !== locale && operation === 'import') deny()
      requireBase(input.operation === 'read' ? 'read' : 'write')
      for (const path of input.fields) {
        const field = model.fields.find(candidate => candidate.name === path) ?? allFields(model.fields).find(candidate => candidate.path === path)
        if (!field) deny()
        const blockId = path.match(/\{([^}]+)\}/)?.[1]
        if (input.operation === 'read') {
          requireField(model, path, 'read')
          if (!user.superAdmin && !roleHasEveryFieldGrant(model.id, [field], user.permissions, 'read', path.split('.').slice(0, -1).join('.'))) deny()
          for (const nested of allFields([field]).slice(1)) requireField(model, nested.path, 'read')
        }
        else if (!authorizeRoleFieldWrite(model.id, field, input.values?.[path], user.permissions, field.name, blockId)) deny()
      }
    },
  }
}

export function importExportAuthorization(runtime: {
  readonly schema: Pick<CompiledSchema, 'models'>
  readonly permissions: Pick<PermissionRegistry, 'ownerOf'>
  readonly api: Pick<LocalAPI, 'assertRecordAccess'>
}, context: OperationContext, actor: TrustedActor | undefined,
  modelId: string, defaultLocale: string | undefined, stage: 'draft' | 'published', mode: 'import' | 'export'): ImportExportAuthorization {
  const model = runtime.schema.models.find(candidate => candidate.id === modelId)
  if (!actor || !model || runtime.permissions.ownerOf(`transfer:${mode}`) !== 'content-transfer') {
    throw new OperationError('TRANSFER_ACCESS_DENIED', 'Content Transfer is unavailable to this actor.')
  }
  const transferPermission = `transfer:${mode}` as const
  const deny = () => { throw new OperationError('TRANSFER_ACCESS_DENIED', 'This operation would access content outside the current transfer grant.') }
  const fields = actorFieldPermissions(actor, modelId, model, runtime.schema.models)
  const check = (requestedModel: string, operation: 'read' | 'create' | 'update' | 'write', locale?: string) => {
    if (requestedModel !== modelId) deny()
    const permission = operation === 'read' ? 'documents:read' : 'documents:write'
    const selectedLocale = locale ?? defaultLocale
    if (!authorizeAccess(actor, { permission: transferPermission, model: true, locale: 'query' }, { model: modelId, ...(selectedLocale ? { locale: selectedLocale } : {}) }).allowed ||
        !authorizeAccess(actor, { permission, model: true, locale: 'query', ...(operation === 'read' ? { draft: true } : {}) }, { model: modelId, stage, ...(selectedLocale ? { locale: selectedLocale } : {}) }).allowed ||
        actor.type === 'user' && operation !== 'write' && !authorizeHumanPermissions(actor, [`model.${permissionSegment(modelId)}:${operation}`]).allowed) deny()
  }
  return {
    context,
    assertModel: input => check(input.model, input.operation, input.locale),
    async assertDocument(input) {
      check(input.model, input.operation, input.locale)
      await runtime.api.assertRecordAccess({ ...input, stage: input.stage ?? stage, context })
    },
    assertFields(input) {
      check(input.model, input.operation, input.locale)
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
          if (actor.type !== 'user' && actor.access.locales !== '*' && model.localization === 'field' &&
            (!field.localized || field.type === 'group')) deny()
          if (!input.values || !authorizeRoleFieldWrite(modelId, field, input.values[path], fields)) deny()
        } else if (!roleHasEveryFieldGrant(modelId, [field], fields, 'read', segments.slice(0, -1).join('.'))) deny()
        if (containsReadableRelationship(modelId, [field], fields) &&
          (actor.type !== 'user' && actor.access.locales !== '*' ||
            !roleCanReadRelationshipTargets([field], runtime.schema.models, actor.type === 'machine' ? allSecretFieldPermissions(runtime.schema.models, actor) : fields))) deny()
      }
    },
  }
}

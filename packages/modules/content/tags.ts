import { normalizePagination } from 'aonida/models/pagination'
import type { TagResponse } from 'aonida/contracts/dashboard'
import { safeOperation } from 'aonida/database/postgres/result'
import { z } from 'zod'
import type { TagCommand, TagResult } from 'aonida/contracts/dashboard'
import type { TrustedActor } from 'aonida/contracts/actor'
import type { CompiledModel } from 'aonida/models/schema'
import { createOperationId, createOperationRecordId, isDocumentId } from 'aonida/models/identity'
import { OperationError } from 'aonida/errors'
import type { AccessManagementAPI } from '../auth/access-management.js'
import { authorizeAccess } from '../auth/authorization.js'
import { actorFieldPermissions, permissionSegment, roleReadableFields } from '../auth/field-access.js'
import { roleHasEveryFieldGrant } from '../auth/permissions.js'
import { actorOperationContext } from '../auth/operation-context.js'
import type { LocalAPI } from './types.js'

const id = z.string().regex(/^tag_[0-7][0-9a-hjkmnp-tv-z]{25}$/)
const ids = z.array(id).max(50)
const text = (limit: number) => z.string().trim().max(limit).regex(/^[^<>\u0000]*$/u)
const metadata = {
  name: text(100).refine(value => value.length > 0),
  description: text(1000).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
}
const documentId = z.string().max(90).refine(isDocumentId)
const scope = { model: z.string().min(1).max(128), locale: z.string().min(1).max(64).optional() }
const resources = { ...scope, documentIds: z.array(documentId).min(1).max(100) }
export const tagCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), search: text(100).optional(), pagination: z.unknown().optional() }),
  z.strictObject({ action: z.literal('read'), id }),
  z.strictObject({ action: z.literal('create'), ...metadata, parentId: id.nullable().optional() }),
  z.strictObject({ action: z.literal('update'), ...metadata, id }),
  z.strictObject({ action: z.literal('move'), id, parentId: id.nullable(), expectedParentId: id.nullable().optional() }),
  z.strictObject({ action: z.literal('merge'), ids: ids.min(1), targetId: id }),
  z.strictObject({ action: z.literal('delete'), id, mode: z.enum(['branch','promote']).optional() }),
  z.strictObject({ action: z.literal('assigned'), ...resources }),
  z.strictObject({ action: z.literal('assign'), ...resources, ids: ids.min(1),
    requestId:z.string().regex(/^[0-9]{13}:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).optional() }),
  z.strictObject({ action: z.literal('remove'), ...resources, ids: ids.min(1) }),
  z.strictObject({ action: z.literal('undo'), receipt:z.string().uuid() }),
  z.strictObject({ action: z.literal('replace'), ...scope, documentId, ids, expectedIds: ids }),
])

function denied(): never {
  throw new OperationError('RECORD_ACCESS_DENIED', 'Tag operation or resource unavailable.')
}

export function createTags(api: LocalAPI, models: readonly CompiledModel[], access: AccessManagementAPI,
  options?: { pagination?: import('@aonida/sdk/contracts').PaginationConfig; cursorSecret?: string }) {
  async function execute(input: TagCommand, identity: TrustedActor, source: 'studio' | 'local-api' = 'local-api', run: LocalAPI['transaction'] = api.transaction) {
    const parsed = tagCommandSchema.safeParse(input)
    if (!parsed.success) throw new OperationError('INVALID_OPERATION', 'Invalid tag command, identifier or metadata.')
    const submitted = parsed.data as TagCommand
    return run(async (tx, connection) => {
      const store = connection.tags
      if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Tag storage unavailable.')
      let actor = identity
      if (identity.type === 'user') {
        const reader = connection.accessControl
        if (!reader) denied()
        const current = await access.resolveUser(identity.id.replace(/^user:/, ''), {
          getUserAuthorization: user => reader.getUserAuthorization(user, 'share'),
        })
        if (current?.status !== 'active') denied()
        actor = { ...identity, superAdmin: current.superAdmin, roles: current.roles.map(role => role.id), permissions: current.permissions }
      } else if (identity.type === 'machine' && identity.kind === 'publishable') denied()
      const requireGrant = (permission: `tags:${string}`, global = false) => {
        if (!authorizeAccess(actor, { permission, ...(global ? { allModels: true, allLocales: true } : {}) }, {}).allowed) denied()
      }
      requireGrant('tags:read')
      const principal = JSON.stringify([actor.type, actor.id])
      const operation = submitted.action === 'undo' ? await store.operation(principal, submitted.receipt) : undefined
      const command = submitted.action === 'undo'
        ? { action:'remove' as const, model:operation!.payload.model, ...(operation!.payload.locale && { locale:operation!.payload.locale }),
            documentIds:Object.keys(operation!.instances), ids:[operation!.payload.tag] }
        : submitted
      async function record(result: TagResult) {
        if (!result.changed) return result
        const operationId = createOperationId()
        const resourceId = 'id' in command ? command.id : 'targetId' in command ? command.targetId : result.tags[0]?.id ?? operationId
        await connection.insertOperationRecord({
          id:createOperationRecordId(), operationId, source, action:'tags.' + submitted.action,
          actorType: actor.type === 'user' ? 'user' : 'integration', actorId:actor.id,
          resourceType:'model' in command ? 'tag-assignments' : 'tag', resourceId,
          ...('model' in command ? { resourceModel:command.model } : {}),
          changedFields:[], changes:[{ changed:result.changed }], revisionReferences:[], createdAt:new Date().toISOString(),
        })
        return result
      }
      if (command.action === 'list') {
        const plan = normalizePagination(command.pagination, options?.pagination, 500)
        if (plan.page > 100000) throw new OperationError('INVALID_PAGINATION', 'Tag page exceeds the allowed range.')
        const window = { plan, secret: options?.cursorSecret, binding: { operation: 'tags', actor, search: command.search } }
        return store.list(window, command.search)
      }
      if (!('model' in command)) {
        if (command.action !== 'read') requireGrant(`tags:${command.action}`, true)
        return record(await safeOperation('manage organizational tags', () => store.manage(command)))
      }
      requireGrant('tags:assignments-read')
      const model = models.find(item => item.id === command.model)
      if (!model || !authorizeAccess(actor, { permission: 'documents:read', model: true, draft: true, allLocales: true }, { model: model.id }).allowed ||
        actor.type === 'user' && !actor.superAdmin && !actor.permissions.includes(`model.${permissionSegment(model.id)}:read`) ||
        model.upload && !authorizeAccess(actor, { permission: 'media:read' }, {}).allowed) denied()
      const scope = actorFieldPermissions(actor,model.id,model,models)
      if (scope) {
        if (model.upload || model.singleton) {
          if (actor.type === 'user' && scope !== actor.permissions || !roleHasEveryFieldGrant(model.id, model.fields, scope, 'read')) denied()
        } else if (!roleReadableFields(model.id, model.fields, scope).length) denied()
      }
      const documents = command.action === 'replace' ? [command.documentId] : [...new Set(command.documentIds)].sort()
      if (command.action !== 'assigned') {
        if ((operation?.payload.documentIds.length ?? documents.length) > 1) requireGrant('tags:bulk')
        if (command.action !== 'remove') requireGrant('tags:assign')
        if (command.action !== 'assign') requireGrant('tags:remove')
      }
      await store.lock(model.id, documents, command.action !== 'assigned')
      const count = await tx.count({ model: model.id, where: { id: { in: documents } },
        ...(model.localization !== 'none' && model.access?.read === undefined ? { allLocales:true } : {}), ...(command.locale ? { locale: command.locale } : {}),
        context: actorOperationContext(actor, source) })
      if (count !== documents.length) denied()
      if (operation) return record(await store.undo(operation))
      if (command.action === 'assign' && command.requestId) {
        const targets = [...new Set(command.ids)]
        if (targets.length !== 1) throw new OperationError('INVALID_OPERATION', 'Choose one tag for a tracked assignment.')
        const request = {
          actor:principal, requestId:command.requestId,
          selection:{ model:model.id, ...(command.locale && { locale:command.locale }), documentIds:documents, tag:targets[0]! },
          canRemove:authorizeAccess(actor, { permission:'tags:remove' }, {}).allowed,
        }
        const previous = await store.replay(request)
        if (previous) return previous
        return record(await store.assignments(command, documents, request))
      }
      return record(await store.assignments(command, documents))
    }).catch(error => {
      if (submitted.action === 'undo' && error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED')
        throw new OperationError('CONCURRENCY_CONFLICT', 'Tag operation unavailable. Refresh assignments.')
      throw error
    })
  }
  return <const C extends TagCommand>(input: C, identity: TrustedActor, source?: 'studio' | 'local-api', run?: LocalAPI['transaction']) =>
    execute(input, identity, source, run) as Promise<TagResponse<C>>
}

const filterSchema = z.strictObject({
  ids: ids.min(1).optional(), match: z.enum(['any','all']).optional(),
  includeDescendants: z.boolean().optional(), untagged: z.boolean().optional(),
})
export function validateTagFilter(filter: unknown, context?: import('./types.js').OperationContext) {
  if (filter === undefined) return
  const access = context?.authorization
  if (!access || !access.superAdmin && (!access.permissions.includes('tags:read') || !access.permissions.includes('tags:assignments-read'))) denied()
  const parsed = filterSchema.safeParse(filter)
  if (!parsed.success || (parsed.data.untagged ? parsed.data.ids || parsed.data.match || parsed.data.includeDescendants : !parsed.data.ids))
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Select tags or request untagged resources.')
}

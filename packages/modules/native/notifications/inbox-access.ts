import { OperationError } from '../../../runtime/src/errors.js'
import { isDocumentId } from '../../../runtime/src/identity.js'
import type { CompiledModel } from '../../../runtime/src/schema.js'
import type { HumanPrincipal } from '../../../runtime/src/principal.js'
import type { DatabaseTransaction, ProjectLocalizationState } from '../../../runtime/src/database/types.js'
import { authorizeHumanPermissions } from '../iam/authorization.js'
import { effectiveModelLocales } from '../localization/localization.js'
import type { LocalAPI, LocalTransactionAPI, OperationContext } from '../content/types.js'
import { canReadCommentAnchor, documentAnchor } from './comments/discussion.js'
import type { CommentAccess } from './comments/discussion.js'
import { commentAnchorKey } from './comments/types.js'
import type { NotificationResource } from './types.js'

const resourceBatchSize = 100
const commentId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function canReadNotificationModel(principal: HumanPrincipal, model: CompiledModel, stage: 'draft' | 'published'): boolean {
  const modelName = model.id.toLowerCase()
  return authorizeHumanPermissions(principal, [
    'documents:read', `model.${modelName}:read`,
    ...(stage === 'published' ? ['publication:publish', `model.${modelName}:publish`] : []),
  ]).allowed
}

async function visibleNotificationResources(options: {
  readonly database: DatabaseTransaction
  readonly api: LocalTransactionAPI
  readonly principal: HumanPrincipal
  readonly context: OperationContext
  readonly recipientId: string
  readonly models: ReadonlyMap<string, CompiledModel>
  readonly project?: ProjectLocalizationState | undefined
  readonly comments?: CommentAccess | undefined
  readonly ids?: readonly string[]
  readonly unread?: boolean
}): Promise<readonly NotificationResource[]> {
  const { database, api, principal, context, recipientId, models, project, comments, ids, unread } = options
  const store = database.notifications
  if (!store) return []
  const visible: NotificationResource[] = []
  let after: NotificationResource | undefined
  for (;;) {
    const batch = await store.linkedResources({ recipientId, limit: resourceBatchSize,
      ...(after ? { after } : {}), ...(ids ? { ids } : {}), ...(unread ? { unread } : {}) })
    const groups = new Map<string, { model: CompiledModel; stage: 'draft' | 'published'; locale?: string; ids: Set<string> }>()
    const candidates = batch.flatMap(resource => {
      if (!resource || (resource.kind !== 'document' && resource.kind !== 'document.comment') || !resource.model || !isDocumentId(resource.id)) return []
      const { stage } = resource
      const model = models.get(resource.model)
      if (!model || (stage !== 'draft' && stage !== 'published') || stage === 'published' && !model.publishing ||
          !canReadNotificationModel(principal, model, stage)) return []
      if (resource.kind === 'document.comment' && (!comments || comments.actor.id !== principal.id ||
          !resource.threadId || !commentId.test(resource.threadId) || !resource.commentId || !commentId.test(resource.commentId))) return []
      const locale = resource.locale ?? project?.defaultLocale ?? undefined
      if (model.localization === 'none' ? resource.locale !== undefined : !locale || !project || !effectiveModelLocales(model, project).includes(locale)) return []
      const key = JSON.stringify([model.id, stage, model.localization === 'none' ? null : locale])
      let group = groups.get(key)
      if (!group) {
        group = { model, stage, ...(model.localization !== 'none' && locale ? { locale } : {}), ids: new Set() }
        groups.set(key, group)
      }
      group.ids.add(resource.id!)
      return [{ key, resource, group }]
    })
    const readable = new Map<string, Set<string>>()
    for (const [key, group] of groups) {
      const ids = [...group.ids]
      const found = await api.find({ model: group.model.id, stage: group.stage, ...(group.locale ? { locale: group.locale } : {}),
        where: { id: { in: ids } }, limit: ids.length, context })
      readable.set(key, new Set(found.docs.map(doc => doc.id)))
    }
    const targets = await database.comments?.findTargets(candidates.flatMap(({ resource, key }) =>
      resource.kind === 'document.comment' && readable.get(key)?.has(resource.id!)
        ? [{ threadId: resource.threadId!, commentId: resource.commentId! }] : []))
    const targetMap = new Map(targets?.map(target => [`${target.threadId}:${target.commentId}`, target]))
    for (const { resource, group, key } of candidates) {
      if (!readable.get(key)?.has(resource.id!)) continue
      if (resource.kind === 'document.comment') {
        const target = targetMap.get(`${resource.threadId}:${resource.commentId}`)
        if (!target || target.model !== group.model.id || target.id !== resource.id ||
            !resource.anchor || commentAnchorKey(resource.anchor) !== commentAnchorKey(target.anchor) ||
            (target.anchor.scope === 'localized' && target.anchor.locale !== resource.locale) ||
            !canReadCommentAnchor(principal, group.model, target.anchor)) continue
        const subject = { model: group.model.id, id: target.id, stage: group.stage }
        if (!await comments!.allows(subject, 'read', documentAnchor) || !await comments!.allows(subject, 'read', target.anchor)) continue
      }
      visible.push(resource)
    }
    if (batch.length < resourceBatchSize) return visible
    after = batch.at(-1)!
  }
}

/** Keep resource visibility and the Inbox operation on the same connection. */
export function withInboxAccess<T>(api: Pick<LocalAPI, 'transaction'>,
  scope: { readonly principal: HumanPrincipal; readonly context: OperationContext; readonly comments: CommentAccess | undefined },
  models: readonly CompiledModel[], selection: { readonly ids?: readonly string[]; readonly unread?: boolean },
  run: (store: NonNullable<DatabaseTransaction['notifications']>, resources: readonly NotificationResource[]) => Promise<T>,
): Promise<T> {
  const recipientId = scope.principal.id.replace(/^user:/, '')
  return api.transaction(async (documents, database) => {
    const store = database.notifications
    if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Notifications are not supported by this database adapter.')
    const project = await database.localization?.read()
    const resources = await visibleNotificationResources({ ...selection, ...scope, database, api: documents, recipientId,
      models: new Map(models.map(model => [model.id, model])), project })
    return run(store, resources)
  })
}

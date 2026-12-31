import { OperationError } from "aonida/errors"
import { managementOperations } from "aonida/contracts/management"
import type { TrustedActor } from 'aonida/contracts/actor'
import type { CompiledModel } from "aonida/models/schema"
import type { LocalizationWorkspace, FindResult, LocalDocument, LocalTransactionAPI, Where } from '../content/types.js'
import { authorizeAccess } from './authorization.js'
import {
  allSecretFieldPermissions, permissionSegment, roleFieldScope, containsReadableRelationship, forbiddenDocumentWriteField, isDocumentSortAllowed, isRoleQueryablePath, actorFieldPermissions,
  projectRoleWorkspace, projectRoleDocument, roleCanReadRelationshipTargets, roleReadableFields, whereFieldNames,
} from './field-access.js'
import { canonicalLocale } from './management-policy.js'
import { roleHasEveryFieldGrant } from './permissions.js'

type DocumentMethod = keyof Omit<LocalTransactionAPI, 'participate' | 'hasRecordAccess'>

const operations: Partial<Record<DocumentMethod, string>> = {
  find: 'listDocuments',
  findOne: 'listDocuments',
  count: 'listDocuments',
  aggregate: 'listDocuments',
  findById: 'getDocument',
  get: 'getSingleton',
  getSingletonIdentity: 'getSingleton',
  create: 'createDocument',
  createLocale: 'createDocumentLocale',
  update: 'updateDocument',
  publish: 'publishDocument',
  publishAll: 'publishAllDocumentLocales',
  unpublish: 'unpublishDocument',
  discardDraft: 'discardDocumentDraft',
  delete: 'trashDocument',
  deleteLocale: 'deleteDocumentLocale',
  restoreTrash: 'restoreTrashedDocument',
  getTranslationCounts: 'getDocumentLocalization',
  getTranslations: 'getDocumentLocalization',
  getLocalization: 'getDocumentLocalization',
  getLifecycleMetadata: 'getDocumentLifecycle',
  findRevisions: 'listDocumentRevisions',
  findRevision: 'getDocumentRevision',
  restoreRevision: 'restoreDocumentRevision',
}

const documentResults = new Set<DocumentMethod>([
  'findOne', 'findById', 'get', 'create', 'createLocale', 'update', 'publish', 'discardDraft', 'restoreRevision',
])
const rules = new Map(managementOperations.map(operation => [operation.id, operation.access]))

function deny(reason: string): never {
  throw new OperationError('RECORD_ACCESS_DENIED', reason)
}

/** Bind the credential-facing subset of the Local API to the native document grants. */
export function authorizeApplicationDocument(
  method: DocumentMethod,
  input: Readonly<Record<string, unknown>>,
  actor: TrustedActor,
  models: readonly CompiledModel[],
  operation?: string,
): ((result: unknown) => unknown) | undefined {
  if (actor.type === 'user' && actor.superAdmin) return
  if (method === 'previewRevisionRestore') {
    authorizeApplicationDocument('restoreRevision', input, actor, models, operation)
    return
  }
  if (actor.type === 'machine' && actor.kind === 'publishable') {
    deny('This actor cannot use the managed document service.')
  }
  const action = Object.hasOwn(operations, method) ? operations[method] : undefined
  const rule = action ? rules.get(action) : undefined
  const model = models.find(candidate => candidate.id === input.model)
  const locale = canonicalLocale(input.locale)
  if (input.locale !== undefined && locale === undefined) deny('Name a valid locale.')
  const spansLocales = Boolean(input.allLocales) || input.translation !== undefined || method === 'create' ||
    method === 'getSingletonIdentity' || method === 'publish' || method === 'discardDraft' ||
    method === 'findRevisions' || method === 'restoreRevision' || method === 'update' && model?.singleton
  // The model owner may substitute a named operation for ordinary human
  // write grants. Every submitted field must qualify and remain readable.
  const keys = input.data && typeof input.data === 'object' ? Object.keys(input.data) : []
  const controlled = actor.type === 'user' && operation && keys.length > 0 &&
    (method === 'update' || method === 'create' && model?.fields.every(field => field.writeOperations?.includes(operation))) &&
    keys.every(key => model?.fields.find(field => field.name === key)?.writeOperations?.includes(operation))
  const decision = authorizeAccess(actor, rule && {
    ...rule,
    ...(controlled ? { permission: 'documents:read' as const } : {}),
    ...(spansLocales ? { allLocales: true } : {}),
    ...(method === 'getLifecycleMetadata' || method === 'findRevisions' || method === 'findRevision' ? { draft: true } : {}),
  }, {
    ...(model ? { model: model.id } : {}),
    ...(locale ? { locale } : {}),
    ...(typeof input.scope === 'string' ? { scope: input.scope } : {}),
    ...(typeof input.stage === 'string' ? { stage: input.stage } : {}),
    includeShared: input.includeShared === true,
  })
  if (!decision.allowed) deny(decision.reason)
  if (!model || model.upload) deny('The managed document service requires a content model.')
  if (input.metadata !== undefined || input.parentId !== undefined || input.hierarchyLocale !== undefined ||
      (method === 'create' && input.id !== undefined) || (method === 'update' && input.stage !== undefined)) {
    deny('This operation includes server-managed document attributes.')
  }
  if (actor.type === 'user') {
    // Limit role admission to operations with an explicit input and output policy.
    if (!action || (model.hierarchy && model.access !== undefined) || model.singleton)
      deny('This document operation does not support role authorization.')
    const resource = 'model.' + permissionSegment(model.id)
    if (!actor.permissions.includes(resource + ':read') ||
        !actor.permissions.includes('documents:read') ||
        !roleReadableFields(model.id, model.fields, roleFieldScope(model, models, actor.permissions)).length)
      deny('Document results require model, field and relationship read grants.')
    const permissions = roleFieldScope(model, models, actor.permissions)
    const lifecycle = !['find', 'findOne', 'findById', 'count', 'aggregate', 'create', 'update'].includes(method)
    if (lifecycle) {
      const modelAction = method === 'publish' || method === 'publishAll' ? 'publish'
        : method === 'unpublish' ? 'unpublish'
          : ['delete', 'deleteLocale', 'discardDraft'].includes(method) ? 'delete'
            : ['restoreTrash', 'restoreRevision', 'createLocale'].includes(method) ? 'update' : 'read'
      if (!permissions.includes(resource + ':' + modelAction)) deny('The model action is not permitted.')
      if (method !== 'getLocalization' && !roleHasEveryFieldGrant(model.id, model.fields, permissions, 'read'))
        deny('This operation requires complete document visibility.')
      if (modelAction !== 'read' && !roleHasEveryFieldGrant(model.id, model.fields, permissions, 'write'))
        deny('This operation requires complete document write access.')
      if (['publish', 'publishAll', 'unpublish', 'discardDraft', 'getLifecycleMetadata'].includes(method) && !model.publishing)
        deny('This operation requires publication support.')
      if (['restoreRevision', 'findRevision', 'findRevisions'].includes(method) && !model.lifecycle.revisions) deny('This operation requires revision history.')
      if (['getTranslations', 'getTranslationCounts', 'getLocalization', 'createLocale', 'deleteLocale', 'publishAll'].includes(method) && model.localization === 'none')
        deny('This operation requires localization.')
    }
    if (method === 'create' && (!controlled && !actor.permissions.includes(resource + ':create') || input.includeShared !== undefined))
      deny('Creating a document requires model creation access.')
    const shared = method === 'update' && input.scope === 'shared'
    if (method === 'update') {
      if (!controlled && !actor.permissions.includes(resource + ':update') || input.includeShared !== undefined ||
          input.expectedUpdatedAt !== undefined || input.impactToken !== undefined)
        deny('A document update requires model update access and supported mutation options.')
      if (model.localization === 'none' ? input.scope !== undefined : !shared && input.scope !== 'localized')
        deny('Use the correct shared or localized update scope.')
    }
    const documentWide = ['getLocalization', 'getTranslations', 'getTranslationCounts', 'findRevision', 'publishAll', 'delete', 'restoreTrash'].includes(method)
    if (model.localization === 'none' || shared || documentWide ? input.locale !== undefined :
        !locale && !['findRevisions', 'getLifecycleMetadata'].includes(method))
      deny('Use a single explicit locale for localized documents only.')
    if (input.allLocales || input.translation || input.publication ||
        (input.stage === 'published' && (!model.publishing || !actor.permissions.includes('publication:publish') ||
          !actor.permissions.includes(resource + ':publish'))))
      deny('The requested document perspective is unavailable.')
  }
  const grants = actorFieldPermissions(actor, model.id, model, models)
  if (!grants) return

  // Projection grants deliberately omit references to restricted target
  // models. For relational predicates and buckets, the read planner checks
  // the field grant again and binds each target's authorized row scope.
  const canQueryPath = (path: string, reference: boolean) =>
    isRoleQueryablePath(model.id, model.fields, path, grants, reference) ||
    (reference && actor.type === 'user' && ['find', 'findOne', 'count', 'aggregate'].includes(method) &&
      model.fields.some(field => field.name === path && field.type === 'relationship') &&
      isRoleQueryablePath(model.id, model.fields, path, actor.permissions, true))

  if (input.where && [...whereFieldNames(input.where as Where, model.fields)].some(path => path !== 'id' && !canQueryPath(path, true))) {
    deny('The credential cannot filter by one or more fields.')
  }
  if (method === 'aggregate' && [input.field, input.dimension].some((path, index) =>
    path !== undefined && (typeof path !== 'string' || !canQueryPath(path, index === 1)))) {
    deny('The credential cannot aggregate one or more fields.')
  }
  const sorts = typeof input.sort === 'string' ? [input.sort] : input.sort
  if (Array.isArray(sorts) && sorts.some(value => typeof value !== 'string' || !isDocumentSortAllowed(model, value, grants))) {
    deny('The credential cannot sort by one or more fields.')
  }
  if ((action === 'listDocuments' || action === 'getDocument' || action === 'getSingleton') &&
      actor.type !== 'user' && containsReadableRelationship(model.id, model.fields, grants) &&
      !roleCanReadRelationshipTargets(model.fields, models, allSecretFieldPermissions(models, actor))) {
    deny('Relationship projections require read grants on every target model and field.')
  }
  if (action === 'createDocument' || action === 'createDocumentLocale' || action === 'updateDocument') {
    if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) deny('A content write requires a data object.')
    const localized = method === 'createLocale' || input.scope === 'localized' ? true : input.scope === 'shared' ? false : undefined
    if (controlled && !roleHasEveryFieldGrant(model.id, model.fields.filter(field => keys.includes(field.name)), grants, 'read'))
      deny('Controlled writes require read access to each changed field.')
    const denied = controlled ? undefined : forbiddenDocumentWriteField(model, input.data as Readonly<Record<string, unknown>>, grants, localized)
    if (denied !== undefined) deny(`The credential cannot write the ${denied} field or one of its nested fields.`)
  }
  const publishes = method === 'publish' || method === 'publishAll'
  if (publishes || rule?.permission === 'documents:delete' || rule?.permission === 'trash:write' || rule?.permission === 'revisions:restore') {
    if (!roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')) deny('This operation requires write grants for every model field.')
  }
  if (publishes || rule?.permission === 'revisions:read' || action === 'getDocumentLifecycle' || action === 'getDocumentLocalization') {
    if (!roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')) deny('This operation requires read grants for every model field.')
  }
  if (method === 'getLocalization' && actor.type === 'user' && !roleHasEveryFieldGrant(model.id, model.fields, grants, 'read'))
    return result => result === null ? null : projectRoleWorkspace(model, result as LocalizationWorkspace, grants)
  const project = (document: LocalDocument) => projectRoleDocument(model.id, document, model.fields, grants)
  if (method === 'find') return result => {
    const page = result as FindResult
    return { ...page, results: page.results.map(project) }
  }
  if (documentResults.has(method)) return result => result === null ? null : project(result as LocalDocument)
}

import { OperationError } from '../../../runtime/src/errors.js'
import { managementOperations } from '../../../runtime/src/management-operations.js'
import type { TrustedPrincipal } from '../../../runtime/src/principal.js'
import type { CompiledModel } from '../../../runtime/src/schema.js'
import type { FindResult, LocalDocument, LocalTransactionAPI, Where } from '../content/types.js'
import { authorizeAccess } from './authorization.js'
import {
  allSecretFieldPermissions, containsReadableRelationship, forbiddenDocumentWriteField, isDocumentSortAllowed, isRoleQueryablePath, principalFieldPermissions,
  projectRoleDocument, roleCanReadRelationshipTargets, whereFieldNames,
} from './field-access.js'
import { canonicalLocale } from './management-policy.js'
import { roleHasEveryFieldGrant } from './permissions.js'

type DocumentMethod = keyof Omit<LocalTransactionAPI, 'participate' | 'hasRecordAccess'>

const operations: Partial<Record<DocumentMethod, string>> = {
  find: 'listDocuments',
  findOne: 'listDocuments',
  count: 'listDocuments',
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
  principal: TrustedPrincipal,
  models: readonly CompiledModel[],
): ((result: unknown) => unknown) | undefined {
  if (principal.type === 'user' && principal.superAdmin) return
  if (principal.type === 'user' || principal.type === 'machine' && principal.kind === 'publishable') {
    deny('This principal cannot use the managed document service.')
  }
  const action = Object.hasOwn(operations, method) ? operations[method] : undefined
  const rule = action ? rules.get(action) : undefined
  const model = models.find(candidate => candidate.id === input.model)
  const locale = canonicalLocale(input.locale)
  if (input.locale !== undefined && locale === undefined) deny('Name a valid locale.')
  const spansLocales = Boolean(input.allLocales) || input.translation !== undefined || method === 'create' ||
    method === 'getSingletonIdentity' || method === 'publish' || method === 'discardDraft' ||
    method === 'findRevisions' || method === 'restoreRevision' || method === 'update' && model?.singleton
  const decision = authorizeAccess(principal, rule && {
    ...rule,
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
  const grants = principalFieldPermissions(principal, model.id, model, models)
  if (!grants) return

  if (input.where && [...whereFieldNames(input.where as Where)].some(path => !isRoleQueryablePath(model.id, model.fields, path, grants))) {
    deny('The credential cannot filter by one or more fields.')
  }
  if (Array.isArray(input.sort) && input.sort.some(value => typeof value !== 'string' || !isDocumentSortAllowed(model, value, grants))) {
    deny('The credential cannot sort by one or more fields.')
  }
  if ((action === 'listDocuments' || action === 'getDocument' || action === 'getSingleton') &&
      containsReadableRelationship(model.id, model.fields, grants) &&
      !roleCanReadRelationshipTargets(model.fields, models, allSecretFieldPermissions(models, principal))) {
    deny('Relationship projections require read grants on every target model and field.')
  }
  if (action === 'createDocument' || action === 'createDocumentLocale' || action === 'updateDocument') {
    if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) deny('A content write requires a data object.')
    const localized = method === 'createLocale' || input.scope === 'localized' ? true : input.scope === 'shared' ? false : undefined
    const denied = forbiddenDocumentWriteField(model, input.data as Readonly<Record<string, unknown>>, grants, localized)
    if (denied !== undefined) deny(`The credential cannot write the ${denied} field or one of its nested fields.`)
  }
  const publishes = method === 'publish' || method === 'publishAll'
  if (publishes || rule?.permission === 'documents:delete' || rule?.permission === 'trash:write' || rule?.permission === 'revisions:restore') {
    if (!roleHasEveryFieldGrant(model.id, model.fields, grants, 'write')) deny('This operation requires write grants for every model field.')
  }
  if (publishes || rule?.permission === 'revisions:read' || action === 'getDocumentLifecycle' || action === 'getDocumentLocalization') {
    if (!roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')) deny('This operation requires read grants for every model field.')
  }
  const project = (document: LocalDocument) => projectRoleDocument(model.id, document, model.fields, grants)
  if (method === 'find') return result => {
    const page = result as FindResult
    return { ...page, docs: page.docs.map(project) }
  }
  if (documentResults.has(method)) return result => result === null ? null : project(result as LocalDocument)
}

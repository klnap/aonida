import {
  applyLifecycleMetadata,
  assertExistingStructureIds,
  preserveRevisionFields,
  assertNoGeneratedInput,
  assertReadonlyFields,
  cloneData,
  composeDocument,
  composeWithData,
  containsComputation,
  contentData,
  editPaths,
  fieldAtPath,
  flattenFields,
  freezeJson,
  getPath,
  hasCompiledFieldPath,
  isLocalDocument,
  isPatchNoop,
  isRecord,
  mergeFieldData,
  mergeFieldInput,
  mergeGenerated,
  projectFieldScope,
  publicDocument,
  setPath,
} from './model-data.js'
import {
  activitySummary,
  readCheckpoint,
  recordRevision,
  redactOperationChanges,
  revisionDetail,
  summarizeRevisions,
} from './model-history.js'
import { previewPlan, previewAccess, expandPreview } from '../../../modules/content/publication/perspective.js'
import { coverageCondition, equalContent } from 'aonida/contracts/dashboard'
import { assertImmutable, initializeFields } from '../../../modules/content/field-policies.js'
import { normalizePatch } from '../../../modules/content/normalize-patch.js'
import { administrativeFields } from '../../../modules/content/search.js'
import { validateTagFilter } from '../../../modules/content/tags.js'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { runTransaction, settleTransactionWork, recordModelChange, acceptSavepoint } from 'aonida/execution/transaction'
import type { AfterCommit } from 'aonida/execution/transaction'
import { createHash } from 'node:crypto'
import { inspectReferences, hasOpaqueReferences, referenceKey } from '../../../modules/content/references.js'
import { documentTitle, indexedReferences, verifyReindexPage, inspectIncoming, integrityScanLimit, referenceIndexFingerprint, referenceIssues, referenceProjections, requireIntegrity } from '../../../modules/content/integrity.js'
import type { Dependency } from '../../../modules/content/integrity.js'
import type { ImpactInput, ImpactResult, IntegrityIssue, IntegrityTarget, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from '../../../modules/content/integrity-types.js'
import { ModelNotFoundError, OperationError, isOperationError, isValidOperationMessage } from "aonida/errors"
import { createDocumentId, createLocalizedDocumentId, createOperationId, createOperationRecordId, isDocumentId } from 'aonida/models/identity'
import type { CompiledField, CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { DatabaseAdapter, DatabaseOperations, DatabaseTransaction } from "aonida/database"
import type { DatabasePredicate, LifecycleDocumentSnapshot, StoredDocumentResult } from '../../../modules/content/persistence.js'
import type { JsonValue } from 'aonida/models'
import type { Module, OperationHook, OperationHookContext, OperationName, PublicContentChange } from 'aonida/models/types'
import type { FieldRegistry } from 'aonida/models/registry'
import type { RichTextFeatureRegistry } from '../../../modules/content/rich-text/features.js'
import { normalizePagination, pageMetadata } from '../models/pagination.js'
import { checkPredicateInput, predicateFields } from '../models/predicate-input.js'
import { measurementOutput, compileSort, compileReadWhere, compileWhere, includesMissingLocale, validateFindInput } from '../../../modules/content/query.js'
import { canQueryRecordField, matchesRecordCondition, mergeRecordPatch, recordAccessContext, resolveRecordAccessRule } from "../../../modules/auth/record-access.js"
import { mergePublication } from '../../../modules/content/snapshot.js'
import { bindReleaseGraphScope, releaseGraphAllows, validatedScope } from '../../../modules/content/publication/release-graph.js'
import { enforceControlledWrite, isBusinessActivity } from '../../../modules/content/controlled.js'
import { diffContent } from '../../../modules/content/diff.js'
import { translationCoverage, fieldRecord, fieldValue, stableFieldPath, hasLocalizedContent, localizationReadiness, localizedFields, meaningful, overlayFields, sourceBaseline } from '../../../modules/content/localization.js'
import { canonicalLocaleCode, effectiveModelLocales } from '../../../modules/localization/localization.js'
import type { EmailService } from 'aonida/email'
import { evaluateComputedFields, expressionFieldPaths } from '../../../modules/content/computation.js'
import { fieldPermissionId } from "../../../modules/auth/permissions.js"
import { assertInputScope, splitAndValidateDocument } from '../../../modules/content/validation.js'
import { validateCandidate, type ValidationRuntime } from 'aonida/models/validation'
import type { AggregateInput, AggregateResult, ActivityRecord, CreateInput, CreateLocaleInput, DeleteLocaleInput, FindByIdInput, FindInput, FindResult, LifecycleInput, LifecycleLocaleMetadata, LifecycleMetadata, LocalizationWorkspace, TranslationReviewInput, TranslationReviewState, LocalAPI, LocalDocument, LocalTransactionAPI, OperationContext, PublishAllInput, PublishAllResult, RecordActivityInput, RestoreRevisionInput, RevisionCheckpoint, RevisionReference, RevisionDocument, RevisionFindResult, RevisionQueryInput, TranslationCounts, TranslationDetails, SingletonUpdateInput, UpdateInput } from '../../../modules/content/types.js'

const purgeAction = 'content.purge'

const supportedAggregates = new Set(['count', 'countDistinct', 'sum', 'avg', 'min', 'max'])
const aggregateInputKeys = new Set(['model', 'context', 'locale', 'stage', 'where', 'search', 'tags', 'publication',
  'translation', 'perspective', 'aggregate', 'field', 'dimension'])

function compileMeasure(model: CompiledModel, input: AggregateInput): NonNullable<Parameters<DatabaseOperations['findDocuments']>[0]['measure']> {
  const { aggregate, field, dimension } = input
  if (!supportedAggregates.has(aggregate) || Object.keys(input).some(key => !aggregateInputKeys.has(key)) ||
      (input.stage !== undefined && input.stage !== 'published' && input.stage !== 'draft') ||
      input.perspective?.depth) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unsupported document aggregate scope.')
  if (aggregate === 'count' && field !== undefined)
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Count takes no field.')

  function column(name: string | undefined, numeric: boolean) {
    const candidate = model.fields.find(item => item.name === name)
    if (!candidate || candidate.sensitive || candidate.encrypted || candidate.measurement ||
        ['computed', 'relationship', 'upload', 'money'].includes(candidate.type) ||
        !['number', 'decimal', 'bigInteger', 'string', 'boolean'].includes(candidate.dataType) ||
        (numeric && !['number', 'decimal', 'bigInteger'].includes(candidate.dataType)))
      throw new OperationError('QUERY_VALIDATION_ERROR', 'The requested field is unavailable for this aggregate.')
    return { name: candidate.name, localized: candidate.localized,
      exact: candidate.dataType === 'decimal' || candidate.dataType === 'bigInteger' }
  }

  function dimensionColumn(name: string) {
    const candidate = model.fields.find(item => item.name === name)
    if (candidate?.type === 'relationship') {
      if (candidate.sensitive || candidate.encrypted || !candidate.relationTo || candidate.targets?.length)
        throw new OperationError('QUERY_VALIDATION_ERROR', 'The requested reference dimension is unavailable.')
      return { name: candidate.name, localized: candidate.localized, exact: false,
        reference: { target: candidate.relationTo, many: !!candidate.hasMany } }
    }
    return column(name, false)
  }

  return { aggregate, ...(aggregate !== 'count' && { field: column(field, aggregate !== 'countDistinct') }),
    ...(dimension !== undefined && { dimension: dimensionColumn(dimension) }) }
}

type PublishBatch = { readonly targets: ReadonlySet<string>; readonly publishedAt: string }
type RedirectPathTransition = { readonly locale?: string; readonly before?: Record<string, unknown>; readonly after?: Record<string, unknown> }

type RunLocalTransaction = LocalAPI['transaction']

type PublicSnapshot = ReadonlyMap<string | null, JsonValue>
interface ModelOperationServices {
  storedSourceVersion(provider: string, key: string): Promise<string | undefined>
  readonly trace?: import('../logging.js').Logger
  hookJobs(store: DatabaseTransaction['jobs'], after: AfterCommit[]): OperationHookContext['jobs']
  persistRedirects(db: DatabaseTransaction, model: string, transitions: readonly RedirectPathTransition[]): Promise<void>
  readonly options: import("../../../modules/content/public/types.js").ContentAPIOptions
  snapshot(db: DatabaseTransaction, model: CompiledModel, id?: string): Promise<PublicSnapshot>
  enqueue(db: DatabaseTransaction, model: string, id: string, before: PublicSnapshot, after: PublicSnapshot): Promise<void>
}

export function createModelOperations(schema: CompiledSchema, modules: readonly Module[], database: DatabaseAdapter | undefined, richText: RichTextFeatureRegistry | undefined, cleanupMedia: ((model: string, id: string) => Promise<void>) | undefined, fieldTypes: FieldRegistry, services?: ModelOperationServices, email?: EmailService, getApp?: (owner: string) => import('aonida/internal').App, execution?: () => ValidationRuntime | undefined, runOwned: <T>(owner: string, work: () => T) => T = (_, work) => work()): { api: LocalAPI; withTransaction: RunLocalTransaction; readDocuments: RunLocalTransaction } {
  if (!email) throw new OperationError('INVALID_CONFIG', 'The runtime Email Service is unavailable to module hooks.')
  const contentOptions = services?.options
  function publicChanges(): ModelOperationServices {
    if (!services) throw new OperationError('INVALID_CONFIG', 'Public content changes require a configured projection and outbox.')
    return services
  }
  async function enqueueChanges(db: DatabaseTransaction, model: CompiledModel, id: string, before: PublicSnapshot) {
    const changes = publicChanges()
    await changes.enqueue(db, model.id, id, before, await changes.snapshot(db, model, id))
  }
  const uploadModels = new Set(schema.models.filter(model => model.upload).map(model => model.id))
  const hasMedia = uploadModels.size > 0
  const referenceFree = new Set(['table', 'taskList', 'media', ...(richText?.definitions.filter(feature => feature.referenceFree).map(feature => feature.name) ?? [])])
  const analyze = (model: CompiledModel, data: unknown) => inspectReferences(model, data, uploadModels, referenceFree)
  function validationRuntime(context?: OperationContext): ValidationRuntime {
    const current = execution?.()
    return { actor: context?.actor ?? current?.actor, signal: current?.signal,
      ...(current?.runFor && { runFor: current.runFor }),
      ...(current?.modulesFor && (!context?.actor || context.actor.type === current.actor?.type && context.actor.id === current.actor?.id)
        && { modulesFor: current.modulesFor }) }
  }
  const modelMap = new Map(schema.models.map(model => [model.id, model]))
  const hooks = modules.flatMap(module => (module.hooks ?? []).map(hook => ({ ...hook, owner: module.name })))
  const validateCustomField = (field: import("aonida/models/schema").CompiledField, value: JsonValue, path: string) =>
    fieldTypes.validateValue(field.type, value, { field, path })
  for (const registration of hooks) if (registration.model !== '*' && !modelMap.has(registration.model)) {
    throw new OperationError('INVALID_CONFIG', `Module hook references unknown model "${registration.model}".`)
  }

  const requireDatabase = (): DatabaseAdapter => {
    if (!database) throw new OperationError('DATABASE_ADAPTER_ERROR', 'This operation requires a configured database adapter.')
    return database
  }

  const resolveModel = (id: string): CompiledModel => {
    const model = modelMap.get(id)
    if (!model) throw new ModelNotFoundError(id)
    return model
  }

  const compute = async (model: CompiledModel, source: Readonly<Record<string, JsonValue>>, locale: string | undefined,
    stage: 'draft' | 'published', connection: DatabaseOperations, include: 'virtual' | 'generated' | 'all' = 'all', onlyPaths?: readonly string[], context?: OperationContext): Promise<Record<string, JsonValue>> =>
    evaluateComputedFields({ model, models: modelMap, ...(locale ? { locale } : {}), stage, resolver: {
      visible: async ({ relation, reference, locale: targetLocale }): Promise<boolean> => {
        const target = relation.relationTo ? modelMap.get(relation.relationTo) : undefined
        if (!target || target.upload || typeof reference !== 'string' ||
          !canReadComputedDependency(model, relation, context) || !canReadComputedModel(target, context) ||
          !canReadComputedLocale(target, targetLocale, context)) return false
        const result = target.localization !== 'none'
          ? targetLocale ? await connection.getDocumentWithLocale({ model: target.id, id: reference, locale: targetLocale, stage }) : null
          : await connection.getDocument({ model: target.id, id: reference, stage }).then(document => document ? { document } : null)
        if (!result || target.localization !== 'none' && !('localeDocument' in result && result.localeDocument)) return false
        try {
          requireRecordAccess(target, 'read', context, composeDocument(target, result), undefined, targetLocale, stage)
          return true
        } catch (error) {
          if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED') return false
          throw error
        }
      },
      read: async ({ relation, reference, field, locale: targetLocale }): Promise<JsonValue | null> => {
        const target = relation.relationTo ? modelMap.get(relation.relationTo) : undefined
        const targetField = target && fieldAtPath(target.fields, field)
        // The public Content API has its own narrower, public-only computation plan.
        // Local API dependencies must still pass the caller's current model and field grants.
        if (!target || !targetField || target.upload || typeof reference !== 'string' ||
          !canReadComputedDependency(model, relation, context) || !canReadComputedDependency(target, targetField, context) ||
          !canReadComputedLocale(target, targetLocale, context)) return null
        const result: StoredDocumentResult | null = target.localization !== 'none'
          ? targetLocale ? await connection.getDocumentWithLocale({ model: target.id, id: reference, locale: targetLocale, stage }) : null
          : await connection.getDocument({ model: target.id, id: reference, stage }).then(document => document ? { document } : null)
        if (!result || target.localization !== 'none' && !result.localeDocument) return null
        const document = composeDocument(target, result)
        try { requireRecordAccess(target, 'read', context, document, undefined, targetLocale, stage) }
        catch (error) {
          if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED') return null
          throw error
        }
        const data = contentData(target, document)
        const computed: Record<string, JsonValue> = await compute(target, data, targetLocale, stage, connection, 'virtual', [field], context)
        return getPath(computed, field.split('.')) ?? null
    } } }, source, include, onlyPaths)

  const canReadComputedModel = (model: CompiledModel, context?: OperationContext): boolean => {
    const authorization = context?.authorization
    if (!authorization || authorization.superAdmin) return true
    return (authorization.models === undefined || authorization.models === '*' || authorization.models.includes(model.id)) &&
      authorization.permissions.includes(`model.${permissionSegment(model.id)}:read`)
  }

  const canReadComputedLocale = (model: CompiledModel, locale: string | undefined, context?: OperationContext): boolean => {
    if (model.localization === 'none') return true
    const locales = context?.authorization?.locales
    return locales === undefined || locales === '*' || locale !== undefined && locales.includes(locale)
  }

  const canReadComputedDependency = (model: CompiledModel, field: CompiledField, context?: OperationContext): boolean => {
    const authorization = context?.authorization
    if (!authorization || authorization.superAdmin) return true
    const permissions = new Set(authorization.permissions)
    const canReadPath = (owner: CompiledModel, path: string) => {
      const parts = path.replaceAll('[]', '').split('.')
      // Array item paths carry [] in the schema, while permissions use dotted field names.
      return parts.every((_part, index) => permissions.has(fieldPermissionId(owner.id, parts.slice(0, index + 1).join('.'), 'read')))
    }
    const visitField = (owner: CompiledModel, candidate: CompiledField, visiting: Set<string>): boolean => {
      const identity = `${owner.id}.${candidate.path}`
      if (visiting.has(identity)) return true
      if (!canReadComputedModel(owner, context) || !canReadPath(owner, candidate.path)) return false
      if (candidate.type !== 'computed' && candidate.type !== 'generated') return true
      if (!candidate.expression) return false
      visiting.add(identity)
      const result = visitExpression(owner, candidate.expression as unknown as Record<string, unknown>, visiting)
      visiting.delete(identity)
      return result
    }
    const visitExpression = (owner: CompiledModel, expression: Record<string, unknown>, visiting: Set<string>): boolean => {
      if (expression.op === 'literal') return true
      if (expression.op === 'field') {
        const dependency = typeof expression.path === 'string' ? fieldAtPath(owner.fields, expression.path) : undefined
        return Boolean(dependency && visitField(owner, dependency, visiting))
      }
      if (expression.op === 'lookup' || expression.op === 'aggregate') {
        const relation = typeof expression.relation === 'string' ? fieldAtPath(owner.fields, expression.relation) : undefined
        if (!relation || !canReadPath(owner, relation.path)) return false
        if (expression.op === 'aggregate' && (relation.type === 'array' || relation.type === 'primitiveList')) {
          if (expression.field === undefined) return true
          const item = typeof expression.field === 'string' ? fieldAtPath(relation.fields ?? [], expression.field) : undefined
          return Boolean(item && visitField(owner, item, visiting))
        }
        if (relation.type !== 'relationship') return false
        const target = relation.relationTo ? modelMap.get(relation.relationTo) : undefined
        if (!target || !canReadComputedModel(target, context)) return false
        if (expression.op === 'lookup' || expression.field !== undefined) {
          const targetField = typeof expression.field === 'string' ? fieldAtPath(target.fields, expression.field) : undefined
          if (!targetField || !visitField(target, targetField, visiting)) return false
        }
        return true
      }
      const children = Object.values(expression).flatMap(value =>
        Array.isArray(value) ? value.filter(isRecord) : isRecord(value) && typeof value.op === 'string' ? [value] : [])
      return children.every(child => visitExpression(owner, child, visiting))
    }
    return visitField(model, field, new Set())
  }

  const decorateComputed = async (model: CompiledModel, document: LocalDocument, connection: DatabaseOperations, stage: 'draft' | 'published' = 'draft', context?: OperationContext): Promise<LocalDocument> => {
    if (!model.fields.some(containsComputation)) return document
    const values = await compute(model, contentData(model, document), document.locale, stage, connection, 'virtual', undefined, context)
    const output: Record<string, JsonValue> = { ...document }
    for (const field of model.fields) if (containsComputation(field)) output[field.name] = values[field.name] ?? null
    return output as LocalDocument
  }

  const computedScope = async (model: CompiledModel, source: Readonly<Record<string, JsonValue>>, locale: string | undefined,
    stage: 'draft' | 'published', connection: DatabaseOperations, scope: 'document' | 'localized'): Promise<Record<string, JsonValue>> => {
    const paths = flattenFields(model.fields).filter(field => field.type === 'computed' && field.localized === (scope === 'localized')).map(field => field.path)
    const values = await compute(model, source, locale, stage, connection, 'virtual', paths)
    const output: Record<string, JsonValue> = { ...source }
    for (const field of flattenFields(model.fields)) if (field.type === 'computed' && field.localized === (scope === 'localized')) {
      const value = getPath(values, field.path.split('.'))
      if (value !== undefined) setPath(output, field.path.split('.'), value)
    }
    return output
  }

  const withGenerated = async (model: CompiledModel, source: Readonly<Record<string, JsonValue>>, locale: string | undefined,
    connection: DatabaseOperations, scope?: 'document' | 'localized', context?: OperationContext) => {
    const generatedFields = flattenFields(model.fields).filter(field => field.type === 'generated' && (scope === undefined || field.localized === (scope === 'localized')))
    if (!generatedFields.length) return { ...source }
    const needed = generatedFields.flatMap(field => expressionFieldPaths(field.expression!))
    const derived = await compute(model, source, locale, 'draft', connection, 'virtual', needed, context)
    const values = await compute(model, { ...source, ...derived }, locale, 'draft', connection, 'generated', generatedFields.map(field => field.path), context)
    const output: Record<string, JsonValue> = { ...source }
    mergeGenerated(model.fields, output, values, scope)
    return output
  }

  function requireHistory(id: string) {
    const model = resolveModel(id)
    if (!model.lifecycle.revisions) throw new OperationError('PUBLISHING_DISABLED', 'Historical revisions are disabled.')
    return model
  }

  async function editVersion(connection: DatabaseTransaction, model: CompiledModel, id: string, input: {
    readonly expectedVersion?: number; readonly atomic?: true; readonly expectedUpdatedAt?: string
  }) {
    if (input.atomic && input.expectedVersion !== undefined)
      throw new OperationError('INVALID_OPERATION', 'Choose either an atomic command or a versioned edit.')
    if (input.atomic === true || (model.upload && input.expectedUpdatedAt !== undefined && input.expectedVersion === undefined))
      return connection.lockLifecycleDocument({ model: model.id, id })
    return lockVersion(connection, model.id, id, input.expectedVersion)
  }

  const requirePublishing = (id: string): CompiledModel => {
    const model = resolveModel(id)
    if (!model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Publishing and revisions are not enabled for model "${id}".`)
    return model
  }

  const lockForRecordPolicy = async (connection: DatabaseTransaction, model: CompiledModel, id: string, operation: import("../../../modules/auth/record-access.js").RecordAccessOperation): Promise<void> => {
    if (model.access?.[operation] === undefined || model.publishing) return
    if (!connection.lockDocument) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot lock records for conditional authorization.')
    await connection.lockDocument({ model: model.id, id })
  }

  const requireRecordAccess = (model: CompiledModel, operation: import("../../../modules/auth/record-access.js").RecordAccessOperation,
    context: OperationContext | undefined, document?: Readonly<Record<string, unknown>>, data?: Readonly<Record<string, unknown>>, locale?: string,
    stage: 'draft' | 'published' = 'draft', candidate = false): void => {
    const rule = model.access?.[operation]
    if (rule === undefined) return
    const accessContext = recordAccessContext({ operation, model: model.id, context, locale, stage, document, data })
    const result = resolveRecordAccessRule(rule, accessContext)
    if (result === false) throw new OperationError('RECORD_ACCESS_DENIED', `Record ${operation} is not permitted for this model.`)
    if (typeof result === 'object') compileWhere(model, result, stage)
    if (typeof result === 'object' && !matchesRecordCondition(candidate && data ? data : document ?? data ?? {}, result)) {
      throw new OperationError('RECORD_ACCESS_DENIED', `The record does not satisfy the ${operation} access condition.`)
    }
  }

  const requireUpdateRecordAccess = (model: CompiledModel, context: OperationContext | undefined, current: Readonly<Record<string, unknown>>,
    proposed: Readonly<Record<string, unknown>>, locale?: string): void => {
    const rule = model.access?.update
    if (rule === undefined) return
    const savedContext = recordAccessContext({ operation: 'update', model: model.id, context, locale, document: current, data: proposed })
    const savedResult = resolveRecordAccessRule(rule, savedContext)
    if (typeof savedResult === 'object') compileWhere(model, savedResult)
    if (savedResult === false || typeof savedResult === 'object' && !matchesRecordCondition(current, savedResult)) {
      throw new OperationError('RECORD_ACCESS_DENIED', 'The existing record does not satisfy the update access condition.')
    }
    const proposedContext = recordAccessContext({ operation: 'update', model: model.id, context, locale, document: proposed, data: proposed })
    const proposedResult = resolveRecordAccessRule(rule, proposedContext)
    if (typeof proposedResult === 'object') compileWhere(model, proposedResult)
    if (proposedResult === false || typeof proposedResult === 'object' && !matchesRecordCondition(proposed, proposedResult)) {
      throw new OperationError('RECORD_ACCESS_DENIED', 'The proposed record does not satisfy the update access condition.')
    }
  }

  const canReadRevisions = async (connection: DatabaseOperations, model: CompiledModel, id: string,
    context: OperationContext | undefined, requestedLocale?: string): Promise<boolean> => {
    if (model.access?.revision === undefined && model.access?.read === undefined) return true
    const locale = await resolveLocale(model, requestedLocale, connection)
    // Historical points have no current-side read. Apply both policies to the same working row.
    let where = compileWhere(model, { id: { eq: id } }, 'draft')
    for (const operation of ['read', 'revision'] as const) {
      const rule = model.access?.[operation]
      if (rule === undefined) continue
      const record = resolveRecordAccessRule(rule, recordAccessContext({
        operation, model: model.id, context, locale, ...(operation === 'read' ? { stage: 'draft' as const } : {}),
      }))
      if (record === false) return false
      if (typeof record !== 'boolean') where = combinePredicates(where, compileWhere(model, record, 'draft'))
    }
    const visible = await connection.findDocuments({ model: model.id, ...(locale ? { locale } : {}), where: where!, sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })
    return visible.records.length > 0
  }

  const requireRevisionRecordAccess = async (connection: DatabaseOperations, model: CompiledModel, id: string,
    context: OperationContext | undefined, requestedLocale?: string): Promise<void> => {
    if (!await canReadRevisions(connection, model, id, context, requestedLocale)) throw new OperationError('RECORD_ACCESS_DENIED', 'Revision access is not permitted for this record.')
  }

  async function authorizedRevision(connection: DatabaseOperations, model: CompiledModel, input: RevisionReference) {
    const revision = await connection.getRevision({ model: model.id, id: input.id, revisionId: input.revisionId })
    await requireRevisionRecordAccess(connection, model, input.id, input.context, revision?.locale)
    return revision
  }

  const readableLocaleCodes = async (connection: DatabaseOperations, model: CompiledModel, id: string,
    context: OperationContext | undefined, stage: 'draft' | 'published'): Promise<Set<string>> => {
    const locales = await modelLocales(model, connection)
    if (model.access?.read === undefined) return new Set(locales)
    const readable = new Set<string>()
    const byId = compileWhere(model, { id: { eq: id } }, stage)
    for (const code of locales) {
      const locale = await resolveLocale(model, code, connection)
      const rule = resolveRecordAccessRule(model.access.read, recordAccessContext({ operation: 'read', model: model.id, context, locale, stage }))
      if (rule === false) continue
      const condition = typeof rule === 'boolean' ? undefined : compileWhere(model, rule, stage)
      const where = combinePredicates(byId, condition)
      const match = await connection.findDocuments({ model: model.id, ...(locale ? { locale } : {}), stage,
        ...(where ? { where } : {}), sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })
      if (match.records.length) readable.add(code)
    }
    return readable
  }

  const assertRecordAccess = async (input: import('../../../modules/content/types.js').RecordAccessCheckInput, transaction?: DatabaseTransaction): Promise<void> => {
    const model = resolveModel(input.model)
    const rule = model.access?.[input.operation]
    if (rule === undefined) return
    const connection = transaction ?? requireDatabase().documents
    if (input.operation === 'restore' && input.id) {
      const snapshot = await connection.integrity?.readTrashed({ model: model.id, id: input.id })
      if (!snapshot?.working) throw new OperationError('RECORD_ACCESS_DENIED', 'Record restore is not permitted for this record.')
      requireTrashedRecordAccess(model, input.context, snapshot, 'restore')
      return
    }
    const locale = await resolveLocale(model, input.locale, connection)
    const stage = resolveStage(model, input.stage)
    if (!input.id) {
      requireRecordAccess(model, input.operation, input.context, undefined, input.data, locale, stage, true)
      return
    }
    assertTypeId(input.id, 'doc')
    const result = resolveRecordAccessRule(rule, recordAccessContext({ operation: input.operation, model: model.id, context: input.context, locale, stage, data: input.data }))
    if (result === false) throw new OperationError('RECORD_ACCESS_DENIED', `Record ${input.operation} is not permitted for this model.`)
    const byId = compileWhere(model, { id: { eq: input.id } }, stage)
    const condition = typeof result === 'boolean' ? undefined : compileWhere(model, result, stage)
    const where = combinePredicates(byId, condition)
    const matches = await connection.findDocuments({ model: model.id, ...(locale ? { locale } : {}), stage,
      ...(input.allowMissingLocale && locale && stage === 'draft' ? { allLocales: true } : {}),
      ...(where ? { where } : {}), sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })
    const current = matches.records[0]
    if (!current) throw new OperationError('RECORD_ACCESS_DENIED', `Record ${input.operation} is not permitted for this record.`)
    if (input.operation === 'update' && input.data) {
      const currentData = contentData(model, composeDocument(model, current))
      requireUpdateRecordAccess(model, input.context, currentData, mergeRecordPatch(currentData, input.data), locale)
    } else if (input.data) {
      requireRecordAccess(model, input.operation, input.context, current.document.data, input.data, locale, stage, true)
    }
  }

  const getAuthorizedLifecycleMetadata = async (input: Parameters<LocalAPI['getLifecycleMetadata']>[0], transaction?: DatabaseTransaction): Promise<readonly LifecycleMetadata[]> => {
    const model = resolveModel(input.model)
    if (model.access?.read === undefined) return getLifecycleMetadata(input, transaction)
    const connection = transaction ?? requireDatabase().documents
    const accessible = new Map<string, Set<string> | true | null>()
    for (const id of [...new Set(input.ids)]) {
      assertTypeId(id, 'doc')
      if (model.localization === 'none') {
        const rule = resolveRecordAccessRule(model.access.read, recordAccessContext({ operation: 'read', model: model.id, context: input.context, locale: input.locale }))
        if (rule === false) { accessible.set(id, null); continue }
        const byId = compileWhere(model, { id: { eq: id } })
        const condition = typeof rule === 'boolean' ? undefined : compileWhere(model, rule)
        const where = combinePredicates(byId, condition)
        const match = await connection.findDocuments({ model: model.id, ...(where ? { where } : {}), sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })
        accessible.set(id, match.records.length ? true : null)
      } else {
        const locales = await readableLocaleCodes(connection, model, id, input.context, 'draft')
        accessible.set(id, locales.size ? locales : null)
      }
    }
    const ids = [...accessible].filter(([, locales]) => locales !== null).map(([id]) => id)
    if (!ids.length) return []
    const rows = await getLifecycleMetadata({ ...input, ids }, transaction)
    return rows.map(row => {
      const locales = accessible.get(row.id)
      return locales && locales !== true ? { ...row, locales: row.locales.filter(locale => locales.has(locale.locale)) } : row
    })
  }

  const hierarchyFor = (model: CompiledModel, connection: DatabaseOperations) => {
    if (!model.hierarchy) return undefined
    if (!connection.hierarchy) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not support hierarchy.')
    return connection.hierarchy
  }

  async function hierarchyChanges(model: CompiledModel, connection: DatabaseOperations, ids: readonly string[], locales: readonly string[]) {
    const hierarchy = hierarchyFor(model, connection)
    if (!hierarchy) return new Map<string, Set<string>>()
    const scopes = locales.length ? locales : ['']
    return new Map(await Promise.all(scopes.map(async locale => [
      locale, new Set(await hierarchy.pending({ model: model.id, ids, ...(locale ? { locale } : {}) })),
    ] as const)))
  }

  const projectLocalization = async (connection?: Pick<DatabaseOperations, 'localization'>) => {
    const repository = connection?.localization ?? database?.localization
    if (!repository) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter does not provide the runtime locale registry.')
    const state = await repository.read()
    if (!state.initialized || !state.defaultLocale) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before using content operations.')
    return state
  }
  const modelLocales = async (model: CompiledModel, connection?: Pick<DatabaseOperations, 'localization'>): Promise<string[]> =>
    [...effectiveModelLocales(model, await projectLocalization(connection))]

  const resolveLocale = async (model: CompiledModel, locale?: string, connection?: Pick<DatabaseOperations, 'localization'>): Promise<string | undefined> => {
    if (model.localization === 'none') {
      if (locale !== undefined) throw new OperationError('INVALID_OPERATION', `Model "${model.id}" does not use localization; do not pass locale.`)
      return undefined
    }
    const repository = connection?.localization ?? database?.localization
    if (!repository) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter does not provide the runtime locale registry.')
    const state = await projectLocalization(connection)
    const resolved = locale === undefined ? state.defaultLocale : canonicalLocaleCode(locale)
    if (!resolved || !state.locales.some(item => item.code === resolved)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${resolved ?? '(missing)'}" is not registered.`, { errorReason: locale === undefined ? 'localeRequired' : 'localeNotSupported' })
    if (!effectiveModelLocales(model, state).includes(resolved)) {
      throw new OperationError('INVALID_LOCALIZATION', locale === undefined
        ? `The global default locale "${resolved}" is not available for model "${model.id}". Choose an explicit locale permitted by this model.`
        : `Locale "${resolved}" is registered but is not available for model "${model.id}".`,
      { errorReason: locale === undefined ? 'localeRequired' : 'localeNotSupported' })
    }
    return resolved
  }

  const runHooks = async (after: AfterCommit[], model: string, operation: OperationName, phase: 'before', context: Omit<OperationHookContext, 'email'>, transaction: DatabaseTransaction): Promise<Record<string, JsonValue>> => {
    let data: Record<string, JsonValue> = { ...context.data }
    for (const registration of hooks) {
      if (registration.model !== model && registration.model !== '*') continue
      const hook = registration[`${phase}${capitalize(operation)}` as keyof typeof registration] as OperationHook | undefined
      if (!hook) continue
      const transactionalJobs = services?.hookJobs(transaction.jobs, after)
      const replacement = await runOwned(registration.owner, () => hook({ ...context, data, transaction, email, ...(getApp ? { app: getApp(registration.owner) } : {}), ...(transactionalJobs ? { jobs: transactionalJobs } : {}) }))
      if (phase === 'before' && replacement !== undefined) data = validateHookData(replacement, model, phase)
    }
    return data
  }

  const runAfterHooks = async (after: AfterCommit[], transaction: DatabaseTransaction, model: string, operation: OperationName, context: Omit<OperationHookContext, 'email' | 'transaction' | 'jobs'>): Promise<void> => {
    for (const registration of hooks) {
      if (registration.model !== model && registration.model !== '*') continue
      const hook = registration[`after${capitalize(operation)}` as keyof typeof registration] as OperationHook | undefined
      if (hook) {
        const transactionalJobs = services?.hookJobs(transaction.jobs, after)
        await runOwned(registration.owner, () => hook({ ...context, email, transaction, ...(getApp ? { app: getApp(registration.owner) } : {}), ...(transactionalJobs ? { jobs: transactionalJobs } : {}) }))
      }
    }
  }

  const queuePublicChange = (queue: AfterCommit[], event: PublicContentChange): void => {
    for (const registration of hooks) if (registration.model === event.model && registration.onPublicContentChange) {
      queue.push(async () => { await runOwned(registration.owner, () => registration.onPublicContentChange!(event, { email, ...(getApp ? { app: getApp(registration.owner) } : {}) })) })
    }
  }

  const runMutation = async <T>(work: (connection: DatabaseTransaction, after: AfterCommit[]) => Promise<T>, connection?: DatabaseTransaction, queue?: AfterCommit[],
    rebind?: (parent: DatabaseTransaction, child: DatabaseTransaction) => void): Promise<T> => {
    if (connection) {
      if (!connection.savepoint) return work(connection, queue!)
      const localAfter: AfterCommit[] = []
      const result = await connection.savepoint(tx => { rebind?.(connection, tx); return work(tx, localAfter) })
      acceptSavepoint(queue!, localAfter)
      return result
    }
    return runTransaction(requireDatabase(), work, services?.trace)
  }

  const runTrackedMutation = async <T, I extends { readonly model: string; readonly id?: string; readonly locale?: string; readonly context?: import('../../../modules/content/types.js').OperationContext }>(action: string, input: I, work: (connection: DatabaseTransaction, after: AfterCommit[], trackedInput: I) => Promise<T>, connection?: DatabaseTransaction, queue?: AfterCommit[], emitOutbox = true): Promise<T> => runMutation(async (db, after) => {
    const model = resolveModel(input.model)
    // Use the framework operation, never the caller's custom activity label.
    switch (action) {
      case 'content.create':
        if ('duplicate' in input && input.duplicate === true) {
          if (!model.publishing || model.singleton || model.upload) throw new OperationError('INVALID_OPERATION', 'Duplicate draft is unsupported.')
          requireLifecycleAction(model, 'duplicate')
        } else requireLifecycleAction(model, 'create')
        break
      case 'content.update':
      case 'content.autosave':
        if (!model.singleton || input.id) requireLifecycleAction(model, 'update')
        break
      case 'content.createLocale': requireLifecycleAction(model, 'update'); break
      case 'content.deleteLocale':
        requireLifecycleAction(model, 'update')
        requireLifecycleAction(model, 'delete')
        break
      case 'content.delete': requireLifecycleAction(model, 'delete'); break
      case 'content.publish': requireLifecycleAction(model, 'publish'); break
      case 'content.unpublish': requireLifecycleAction(model, 'unpublish'); break
      case 'content.restoreRevision': requireLifecycleAction(model, 'restore'); break
      case 'content.discardDraft': requireLifecycleAction(model, 'discardDraft'); break
    }
    await projectLocalization(db)
    if (model.localization !== 'none') {
      const repository = db.localization
      if (!repository) throw new OperationError('DATABASE_ADAPTER_ERROR', 'The database adapter does not provide the runtime locale registry.')
      await repository.lockConfiguration(false)
      await repository.lockModelLocalePolicy(model.id, false)
    }
    // Validate the caller's scope before a missing locale can be replaced by the project default.
    const scope = 'scope' in input ? input.scope : undefined
    if ((action === 'content.update' || action === 'content.autosave') && scope &&
        (model.localization === 'none' || (scope === 'shared' && input.locale !== undefined) || (scope === 'localized' && input.locale === undefined))) {
      throw new OperationError('INVALID_LOCALIZATION', 'Pass a registered locale for localized writes and omit it for shared writes.')
    }
    const sharedScope = scope === 'shared'
    const wholeDocumentTrash = action === 'content.delete' && input.locale === undefined
    // Trash is document-scoped. Preserve the existing default-locale hook context when it
    // applies, but do not make a whole-document lifecycle operation depend on that default.
    let locale: string | undefined
    if (!sharedScope) {
      if (wholeDocumentTrash && model.localization !== 'none') {
        const state = await projectLocalization(db)
        locale = state.defaultLocale && effectiveModelLocales(model, state).includes(state.defaultLocale) ? state.defaultLocale : undefined
      } else locale = await resolveLocale(model, input.locale, db)
    }
    if (hasMedia) {
      if (!db.media) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not support transactional media references.')
      // Ordinary edits replace only their own usage rows under the source lock.
      // Keep asset lifecycle, deletion and rebuilds exclusive on the same key.
      const edit = !model.upload && (action === 'content.update' || action === 'content.autosave')
      await db.media.lockIndex(edit ? 'edit' : undefined)
    }
    const operationId = input.context?.operationId ?? createOperationId()
    const context = { ...input.context, operationId, correlationId: input.context?.correlationId ?? operationId }
    if (context.action !== undefined && (!/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(context.action) || context.action.length > 160)) throw new OperationError('INVALID_OPERATION', 'Operation context action must be a namespaced identifier of at most 160 characters.')
    if (context.action === purgeAction || context.action?.startsWith('business.')) throw new OperationError('INVALID_OPERATION', 'This operation action is reserved.')
    if (context.action && !['content.create', 'content.createLocale', 'content.update', 'content.autosave', 'content.delete', 'content.deleteLocale'].includes(action)) throw new OperationError('INVALID_OPERATION', 'Custom operation actions are supported only for create, update and delete operations.')
    if (model.upload && action === 'content.create') {
      const object = input.id ? await db.media?.findObject({ model: model.id, id: input.id }) : null
      if (object?.state !== 'ready') throw new OperationError('INVALID_OPERATION', 'Create upload collection assets with the media upload API.')
    }
    if (db.integrity) await db.integrity.lockModelReferences(model.id, false)
    const trackedInput = { ...input, ...(locale ? { locale } : {}), context } as I
    const identity = input.id ?? (model.singleton ? (await db.getSingleton({ model: model.id, ...(locale ? { locale } : {}) }))?.document.id : undefined)
    const read = async (id: string | undefined, stage: 'draft' | 'published' = 'draft'): Promise<LocalDocument | null> => {
      if (!id) return null
      if (locale) {
        const localized = await db.getDocumentWithLocale({ model: model.id, id, locale, stage })
        if (localized) return composeDocument(model, localized)
        if (stage === 'published') return null
      }
      const root = await db.getDocument({ model: model.id, id, stage })
      return root ? composeDocument(model, { document: root }) : null
    }
    if (identity) {
      const reducingAvailability = ['content.delete', 'content.deleteLocale', 'content.unpublish'].includes(action)
      // Serialize the source read, write and reference diff, including models without versioned drafts.
      if (db.integrity || reducingAvailability) await requireIntegrity(db).lock({ model: model.id, id: identity }, true)
    }
    if (identity && action !== 'content.update' && action !== 'content.autosave')
      await db.leases?.guard({ model: model.id, id: identity })
    const before = await read(identity)
    const beforePublished = action === 'content.publish' || action === 'content.unpublish' ? await read(identity, 'published') : null
    const trackPublic = emitOutbox && db.outbox && model.contentPublic && (model.publishing
      ? action === 'content.publish' || action === 'content.unpublish'
      : ['content.create', 'content.createLocale', 'content.update', 'content.restoreRevision', 'content.delete', 'content.deleteLocale'].includes(action))
    const publicBefore = trackPublic ? await publicChanges().snapshot(db, model, identity) : undefined
    const result = await work(db, after, trackedInput)
    if (result === false) return result
    const resultDocument = isLocalDocument(result) ? result : null
    const resourceId = resultDocument?.id ?? identity
    if (!resourceId) return result
    const deleting = action.endsWith('.delete') || action.endsWith('.deleteLocale')
    const afterDocument = action === 'content.delete' ? null : await read(resourceId)
    if (afterDocument) enforceControlledWrite(model, input, before, afterDocument, action === 'content.createLocale')
    if (afterDocument && ['content.create', 'content.createLocale', 'content.update', 'content.autosave', 'content.restoreRevision'].includes(action)) {
      await validateNativeUserReferences(model.fields,
        before ? contentData(model, before) : {}, contentData(model, afterDocument), db)
    }
    const afterPublished = action === 'content.publish' || action === 'content.unpublish' ? await read(resourceId, 'published') : null
    if (afterDocument && !['content.publish', 'content.unpublish'].includes(action)) {
      const old = new Set(analyze(model, before ? contentData(model, before) : {}).references.map(referenceKey))
      const next = analyze(model, contentData(model, afterDocument)).references.filter(ref => !old.has(referenceKey(ref)))
      if (next.length) {
        const check = async (database: DatabaseTransaction) => {
          if (context.actor?.type === 'user') await assertRelationshipTargetsVisible(database, next, context, locale)
          await enforceReferences(database, model, resourceId, { references: next, unsupported: [] }, 'draft', locale)
        }
        // New campaign targets can be created later in the same outer transaction.
        const checks = action === 'content.create' || action === 'content.createLocale'
          ? validatedScope(context, db, { model: model.id, id: resourceId, locale: locale ?? null, operation: 'publish' })?.creationChecks
          : undefined
        if (checks) checks.push(check)
        else await check(db)
      }
    }
    if (db.integrity) {
      const snapshot = (await db.getLifecycleSnapshots({ model: model.id, ids: [resourceId], includeTrash: true }))[0]
      await db.integrity.replaceReferences({ model: model.id, id: resourceId,
        references: snapshot ? indexedReferences(model, snapshot, analyze).records : [] })
    }
    await db.media?.syncDocument({ model: model.id, id: resourceId })
    if (publicBefore) await enqueueChanges(db, model, resourceId, publicBefore)
    const comparePublished = action === 'content.publish' || action === 'content.unpublish'
    const leftDocument = comparePublished ? beforePublished : before
    const rightDocument = comparePublished ? afterPublished : afterDocument
    const beforeData = leftDocument ? contentData(model, leftDocument) : {}
    const afterData = rightDocument ? contentData(model, rightDocument) : {}
    const changes = [] as JsonValue[]
    const changedFields = new Set<string>()
    const appendDiff = (shared: boolean): void => {
      const diff = diffContent(model, beforeData, afterData, { stage: comparePublished ? 'published' : 'draft', ...(locale ? { locale } : {}), shared })
      for (const change of diff.changes) {
        changes.push(change as unknown as JsonValue)
        const fieldPath = change.path.filter(segment => segment.type === 'field').map(segment => segment.name).join('.')
        if (fieldPath) changedFields.add(fieldPath)
      }
    }
    if (locale && model.localization !== 'none') { appendDiff(false); appendDiff(true) }
    else appendDiff(model.localization !== 'none')
    const beforeVersion = before?.version
    const afterVersion = resultDocument?.version ?? afterDocument?.version ??
      (action === 'content.delete' && !model.upload && beforeVersion !== undefined ? beforeVersion + 1 : undefined)
    const lifecycleChanged = beforeVersion !== afterVersion && ['content.publish', 'content.unpublish', 'content.discardDraft', 'content.restoreRevision'].includes(action)
    const didMutate = changes.length > 0 || lifecycleChanged || action.endsWith('.create') || action.endsWith('.createLocale') || deleting
    if (didMutate) {
      recordModelChange(after, model.id)
      const actor = context.actor ?? { type: 'unknown' as const, id: null }
      let recordedAction = action === 'content.update' && model.singleton && !before ? 'content.create' : context.action ?? action
      if (action === 'content.delete' && (model.upload || !context.action)) recordedAction = model.upload ? 'media.delete' : 'content.trash'
      if (model.upload && action === 'content.update' && !context.action) {
        if (changedFields.has('poster')) recordedAction = afterData.poster ? 'media.poster.assign' : 'media.poster.remove'
        else if (changedFields.has('framing') || changedFields.has('posterFraming')) recordedAction = 'media.framing.update'
      }
      if (hasMedia && !model.upload && (action === 'content.update' || action === 'content.autosave')) {
        const mediaUsages = (data: unknown) => analyze(model, data).references.filter(ref =>
          ref.kind === 'media' && !ref.weak && ref.mediaKind && !ref.path.endsWith('.poster'))
        const previous = new Map(mediaUsages(beforeData).map(ref => [ref.path, `${ref.model}/${ref.id}`]))
        if (mediaUsages(afterData).some(ref => previous.has(ref.path) && previous.get(ref.path) !== `${ref.model}/${ref.id}`)) {
          recordedAction = 'media.replace'
        }
      }
      const revisionReferences = model.lifecycle.revisions
        ? (await db.listRevisions({ model: model.id, id: resourceId, operationId, limit: 100, offset: 0 })).docs.map(revision => revision.id)
        : []
      await db.insertOperationRecord({
        id: createOperationRecordId(), operationId, correlationId: context.correlationId!, action: recordedAction,
        actorType: actor.type, actorId: actor.id ?? null,
        source: context.source ?? 'local-api', resourceType: 'document', resourceModel: model.id, resourceId,
        ...(locale ? { locale } : {}), scope: locale ? 'localized' : model.localization === 'none' ? 'document' : 'shared',
        ...(beforeVersion !== undefined ? { versionBefore: beforeVersion } : {}),
        ...(afterVersion !== undefined ? { versionAfter: afterVersion } : {}),
        changedFields: [...changedFields].sort(), changes: redactOperationChanges(changes, model.encryptedPaths ?? []),
        revisionReferences, createdAt: new Date().toISOString(),
      })
    }
    return result
  }, connection, queue, (parent, child) => {
    const operation = action === 'content.publish' || action === 'content.create' || action === 'content.createLocale' ? 'publish' : action === 'content.unpublish' ? 'unpublish' : undefined
    if (!operation || !input.id) return
    const scope = { model: input.model, id: input.id, locale: input.locale ?? null, operation } as const
    const rebound = bindReleaseGraphScope(input.context, parent, child, scope)
    if (rebound && rebound !== input.context) input = { ...input, context: rebound as I['context'] }
  })

  const createInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: CreateInput): Promise<LocalDocument> => {
    const model = resolveModel(input.model)
    if (input.mode !== undefined && (!model.lifecycle.drafts || (input.mode === 'autosave' && !model.lifecycle.drafts.autosave))) throw new OperationError('INVALID_OPERATION', 'The requested draft save mode is disabled.')
    const locale = await resolveLocale(model, input.locale, connection)
    const hierarchy = hierarchyFor(model, connection)
    if ((input.parentId !== undefined || input.hierarchyLocale !== undefined) && !hierarchy) throw new OperationError('INVALID_OPERATION', 'Parent selection requires a hierarchical collection.')
    if (input.parentId != null) assertTypeId(input.parentId, 'doc')
    const placementLocale = input.hierarchyLocale === undefined ? locale : canonicalLocaleCode(input.hierarchyLocale)
    if (input.hierarchyLocale !== undefined && !(await projectLocalization(connection)).locales.some(item => item.code === placementLocale)) {
      throw new OperationError('INVALID_LOCALIZATION', 'Choose a registered locale for the hierarchy.')
    }
    const id = input.id ?? createDocumentId(model.idPrefix)
    assertTypeId(id, 'doc')
    const integrity = connection.integrity
    if (integrity?.permanentDeletion && input.id !== undefined) {
      const identity = { model: model.id, id }
      await integrity.lock(identity, true)
      const reserved = validatedScope(input.context, connection, { model: model.id, id, locale: locale ?? null, operation: 'publish' })
      if (!reserved?.checkpoint?.snapshot.releaseOnly && await connection.contentReleases?.campaign?.reservesIdentity(model.id, id))
        throw new OperationError('RELATIONSHIP_CONFLICT', 'The document identity is unavailable.')
      if (await integrity.permanentDeletion.wasDeleted(identity)) {
        throw new OperationError('RELATIONSHIP_CONFLICT', 'A permanently deleted document identity cannot be reused.', { errorReason: 'mediaIdentityReserved' })
      }
    }
    return insertInitial(connection, after, model, input, locale, {
      id,
      place: () => hierarchy?.place({ model: model.id, id, parentId: input.parentId ?? null, ...(placementLocale ? { locale: placementLocale } : {}) }),
    })
  }

  // First singleton writes and collection creation share the same validation,
  // authorization, persistence, revision and hook boundaries.
  async function insertInitial(
    connection: DatabaseTransaction,
    after: AfterCommit[],
    model: CompiledModel,
    input: CreateInput | SingletonUpdateInput,
    locale: string | undefined,
    target: { id: string; place: () => Promise<unknown> | undefined } | { scope: UpdateInput['scope'] },
  ): Promise<LocalDocument> {
    const submitted = await runHooks(after, model.id, 'create', 'before', {
      operation: 'create', model: model.id, ...('id' in target && { id: target.id }),
      ...(locale && { locale }), ...(input.metadata && { metadata: input.metadata }), data: input.data,
    }, connection)
    const hooked = normalizePatch(model.fields, initializeFields(model.fields, submitted, {
      model: model.id, locale, actor: input.context?.actor, localizedOnly: false,
    }))
    if ('scope' in target && target.scope) assertInputScope(model.fields, hooked, target.scope === 'shared' ? 'document' : 'localized')
    assertNoGeneratedInput(model.fields, hooked)
    const defaults = splitAndValidateDocument(model.fields, hooked, { complete: !model.publishing, defaults: true, allowGenerated: true, generateIdentifiers: true, ...(model.publishing && locale ? { scopes: ['document'] as const } : {}), richText, validateCustomField })
    const materialized = await withGenerated(model, mergeFieldInput(model.fields, defaults.document, hooked), locale, connection, undefined, input.context)
    assertReadonlyFields(model.fields, materialized, {})
    const split = splitAndValidateDocument(model.fields, materialized, { complete: !model.publishing, defaults: true, allowGenerated: true, generateIdentifiers: true, ...(model.publishing && locale ? { scopes: ['document'] as const } : {}), richText, validateCustomField })
    const localized = model.publishing && locale ? splitAndValidateDocument(model.fields, materialized, { complete: false, defaults: false, allowGenerated: true, generateIdentifiers: true, scopes: ['localized'], richText, validateCustomField }).locale : split.locale
    const candidate = mergeFieldData(model.fields, split.document, localized)
    await validateCandidate(model, candidate, 'create', locale, undefined, validationRuntime(input.context))
    requireRecordAccess(model, 'create', input.context, undefined, candidate, locale, 'draft', true)
    const id = 'id' in target ? target.id : createDocumentId(model.idPrefix)
    if (model.publishing) await checkRevisionKeys(connection, model, id, locale, candidate, false, true)
    await connection.createDocument({ model: model.id, id, data: model.publishing ? {} : split.document })
    if (locale) await connection.createLocalizedDocument({ model: model.id, parentId: id, id: createLocalizedDocumentId(), locale, data: model.publishing ? {} : localized })
    if (model.publishing || model.lifecycle.revisions) await recordRevision(connection, model, id, locale, 'create', 1, candidate, input.context?.operationId)
    if ('id' in target) await target.place()
    const result: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id, locale })
      : await connection.getDocument({ model: model.id, id }).then(document => document ? { document } : null)
    if (!result) throw new OperationError('DATABASE_OPERATION_ERROR', `Created document "${id}" could not be read back.`)
    const document = composeDocument(model, result)
    await runAfterHooks(after, connection, model.id, 'create', { operation: 'create', model: model.id, id, ...(locale ? { locale } : {}), ...(input.metadata ? { metadata: input.metadata } : {}), data: contentData(model, document) })
    return document
  }

  const createLocaleInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: CreateLocaleInput): Promise<LocalDocument> => {
    const model = resolveModel(input.model)
    if (model.localization === 'none') throw new OperationError('INVALID_OPERATION', `Model "${model.id}" does not support locales.`, { errorReason: 'localeNotSupported' })
    const locale = (await resolveLocale(model, input.locale, connection))!
    assertTypeId(input.id, 'doc')
    await lockForRecordPolicy(connection, model, input.id, 'create')
    const version = await editVersion(connection, model, input.id, input)
    const parent = await connection.getDocument({ model: model.id, id: input.id })
    if (!parent) throw new OperationError('OPERATION_NOT_FOUND', `Document "${input.id}" does not exist in model "${model.id}".`)
    requireRecordAccess(model, 'read', input.context, parent.data)
    if (await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale })) {
      throw new OperationError('DUPLICATE_DOCUMENT_LOCALE', `Document "${input.id}" already has locale "${locale}".`)
    }
    const submitted = await runHooks(after, model.id, 'create', 'before', { operation: 'create', model: model.id, id: input.id, locale, ...(input.metadata ? { metadata: input.metadata } : {}), data: input.data }, connection)
    const hooked = normalizePatch(model.fields, input.explicitOnly ? submitted : initializeFields(model.fields, submitted, { model: model.id, locale, actor: input.context?.actor, localizedOnly: true }))
    assertNoGeneratedInput(model.fields, hooked)
    assertInputScope(model.fields, hooked, 'localized')
    const defaults = splitAndValidateDocument(model.fields, hooked, { complete: !model.publishing, defaults: !input.explicitOnly && !model.publishing, allowGenerated: true, generateIdentifiers: true, scopes: ['localized'], richText, validateCustomField })
    const materialized = await withGenerated(model, mergeFieldInput(model.fields, defaults.locale, hooked), locale, connection, 'localized', input.context)
    assertInputScope(model.fields, materialized, 'localized')
    assertReadonlyFields(model.fields, materialized, {})
    const split = splitAndValidateDocument(model.fields, materialized, { complete: !model.publishing, defaults: !input.explicitOnly && !model.publishing, allowGenerated: true, generateIdentifiers: true, scopes: ['localized'], richText, validateCustomField })
    const candidate = mergeFieldData(model.fields, parent.data, split.locale)
    await validateCandidate(model, candidate, 'create', locale, undefined, validationRuntime(input.context))
    if (input.explicitOnly && !hasLocalizedContent(model.fields, split.locale)) {
      throw new OperationError('INVALID_OPERATION', 'Enter localized content before starting a translation.', { errorReason: 'translationContentRequired' })
    }
    requireRecordAccess(model, 'create', input.context, undefined, candidate, locale, 'draft', true)
    if (model.publishing) await checkRevisionKeys(connection, model, input.id, locale, candidate, true, true)
    await connection.createLocalizedDocument({ model: model.id, parentId: input.id, id: createLocalizedDocumentId(), locale, data: model.publishing ? {} : split.locale })
    const nextVersion = version === undefined ? undefined : await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version })
    if (nextVersion !== undefined) await recordRevision(connection, model, input.id, locale, 'createLocale', nextVersion, candidate, input.context?.operationId)
    await hierarchyFor(model, connection)?.place({ model: model.id, id: input.id, parentId: null, locale })
    const result = await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale })
    if (!result) throw new OperationError('DATABASE_OPERATION_ERROR', `Created locale "${locale}" could not be read back.`)
    const document = composeDocument(model, result, nextVersion)
    await runAfterHooks(after, connection, model.id, 'create', { operation: 'create', model: model.id, id: input.id, locale, ...(input.metadata ? { metadata: input.metadata } : {}), data: contentData(model, document) })
    return document
  }

  const updateInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: UpdateInput | { readonly model: string; readonly locale?: string; readonly metadata?: Readonly<Record<string, JsonValue>>; readonly data: Readonly<Record<string, JsonValue>>; readonly context?: import('../../../modules/content/types.js').OperationContext }): Promise<LocalDocument> => {
    const model = resolveModel(input.model)
    if ('mode' in input && input.mode !== undefined && (!model.lifecycle.drafts ||
        (input.mode === 'autosave' && !model.lifecycle.drafts.autosave))) {
      throw new OperationError('INVALID_OPERATION', 'The requested draft save mode is disabled.')
    }
    if (!('id' in input) || !input.id) {
      if (!model.singleton) throw new OperationError('INVALID_OPERATION', `update for collection "${model.id}" requires a document id.`)
      return updateSingletonInternal(connection, after, input)
    }
    assertTypeId(input.id, 'doc')
    await lockForRecordPolicy(connection, model, input.id, 'update')
    const scope = input.scope
    const locale = scope === 'shared' ? undefined : await resolveLocale(model, input.locale, connection)
    const merge = input.mergeDisjoint === true
    if (merge && (input.atomic || model.upload || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion! < 1))
      throw new OperationError('INVALID_OPERATION', 'A disjoint edit requires a base version and a non-media document.')
    const version = merge ? await connection.lockLifecycleDocument({ model: model.id, id: input.id })
      : await editVersion(connection, model, input.id, input)
    const stale = merge && input.expectedVersion !== version
    const checkPaths = async (paths: readonly string[]) => {
      if (!paths.length || input.expectedVersion! >= version || !await connection.canMergeEdit?.({
        model: model.id, id: input.id, base: input.expectedVersion!, version, paths,
      })) throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the document to review overlapping or unverified changes.')
    }
    const requested = merge ? editPaths(model.fields, input.data, locale) : []
    if (stale) await checkPaths(requested)
    const current: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'draft' })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!current) throw new OperationError('OPERATION_NOT_FOUND', `Document "${input.id}"${locale ? ` in locale "${locale}"` : ''} does not exist in model "${model.id}".`)
    if ('expectedUpdatedAt' in input && input.expectedUpdatedAt !== undefined) {
      if (!model.upload) throw new OperationError('INVALID_OPERATION', 'The updated-at precondition is only supported for upload collections.')
      if (current.document.updatedAt !== input.expectedUpdatedAt) throw new OperationError('CONCURRENCY_CONFLICT', 'This asset changed after it was opened. Reload it before saving.', { errorReason: 'documentChanged' })
    }
    const hookActor = execution?.()?.actor
    const hooked = normalizePatch(model.fields, await runHooks(after, model.id, 'update', 'before', { operation: 'update', model: model.id, id: input.id, ...(locale ? { locale } : {}), ...(input.metadata ? { metadata: input.metadata } : {}), ...(hookActor ? { actor: hookActor } : {}), data: input.data }, connection))
    if (model.upload && typeof hooked.poster === 'string') {
      const currentAsset = await connection.media?.findObject({ model: model.id, id: input.id })
      if (currentAsset?.kind !== 'video') throw new OperationError('RELATIONSHIP_CONFLICT', 'Only a video asset can have a poster.', { errorReason: 'mediaPosterRequiresVideo' })
    }
    const currentData = contentData(model, composeDocument(model, current))
    assertNoGeneratedInput(model.fields, hooked)
    if (scope) assertInputScope(model.fields, hooked, scope === 'shared' ? 'document' : 'localized')
    assertReadonlyFields(model.fields, hooked, currentData)
    const generatedSource = await withGenerated(model, mergeFieldInput(model.fields, currentData, hooked), locale, connection, scope === 'shared' ? 'document' : scope === 'localized' ? 'localized' : undefined, input.context)
    const materialized: Record<string, JsonValue> = { ...hooked }
    mergeGenerated(model.fields, materialized, generatedSource, scope === 'shared' ? 'document' : scope === 'localized' ? 'localized' : undefined)
    const split = splitAndValidateDocument(model.fields, materialized, { complete: !model.publishing, partial: true, defaults: false, allowGenerated: true, richText, validateCustomField })
    const candidate = mergeFieldInput(model.fields, currentData, mergeFieldData(model.fields, split.document, split.locale))
    assertImmutable(model.fields, currentData, candidate)
    await validateCandidate(model, candidate, 'update', locale, currentData, { ...validationRuntime(input.context), patch: materialized })
    assertExistingStructureIds(model.fields, materialized, currentData, model.id)
    requireUpdateRecordAccess(model, input.context, currentData, mergeRecordPatch(currentData, materialized), locale)
    const paths = merge || connection.leases ? editPaths(model.fields, materialized, locale) : undefined
    if (input.editor && (!merge || !connection.leases || input.context?.actor?.id !== 'user:' + input.editor.userId))
      throw new OperationError('RECORD_ACCESS_DENIED', 'The editor session is unavailable.')
    if (input.editor) await connection.leases!.verify(input.editor)
    if (input.editor) {
      await connection.leases!.guard({ model: model.id, id: input.id }, requested, input.editor)
      const derived = paths?.filter(path => !requested.includes(path))
      if (derived?.length) await connection.leases!.guard({ model: model.id, id: input.id }, derived)
    } else if (!model.upload) await connection.leases?.guard({ model: model.id, id: input.id }, paths)
    if (stale && paths?.some(path => !requested.includes(path))) await checkPaths(paths)
    if (isPatchNoop(currentData, materialized)) return composeDocument(model, current, version)
    if (model.publishing) await checkRevisionKeys(connection, model, input.id, locale, candidate, scope === 'localized', true, currentData)
    if (Object.keys(split.locale).length && (!locale || !current.localeDocument)) throw new OperationError('OPERATION_NOT_FOUND', 'Create the translation before editing it.')
    const nextVersion = version === undefined ? undefined : await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version, ...(merge && paths && { paths }) })
    if ((model.publishing || model.lifecycle.revisions) && nextVersion !== undefined) {
      const save = async (code: string | undefined, source: StoredDocumentResult) => {
        const before = contentData(model, composeDocument(model, source))
        await recordRevision(connection, model, input.id, code, input.mode ?? 'save', nextVersion,
          mergeFieldInput(model.fields, before, mergeFieldData(model.fields, split.document, split.locale)), input.context?.operationId)
      }
      if (scope === 'shared' && model.localization !== 'none') {
        const translations = await connection.getTranslations({ model: model.id, id: input.id })
        if (!translations.locales.length) await save(undefined, current)
        for (const translation of translations.locales) {
          const localized = await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale: translation.locale })
          if (!localized?.localeDocument) throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing translation during shared update.')
          await save(translation.locale, localized)
        }
      } else await save(locale, current)
    }
    if (!model.publishing) {
      if (Object.keys(split.document).length) await connection.updateDocument({ model: model.id, id: input.id, data: split.document, ...(model.encryptedPaths && { current: current.document }) })
      if (locale && Object.keys(split.locale).length) await connection.updateLocalizedDocument({ model: model.id, id: current.localeDocument!.id, locale, data: split.locale, ...(model.encryptedPaths && { current: current.localeDocument! }) })
    }
    const updated: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!updated) throw new OperationError('DATABASE_OPERATION_ERROR', 'Updated document could not be read back.')
    const document = composeDocument(model, updated, nextVersion)
    const selectionMappingKeys = 'selectionMappingKeys' in input ? input.selectionMappingKeys ?? [] : []
    const selectionMappings = 'selectionMappings' in input ? input.selectionMappings ?? [] : []
    if (selectionMappingKeys.length || selectionMappings.length) {
      if (!connection.comments?.mapSelections || version === undefined || nextVersion === undefined)
        throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database cannot atomically map inline discussion selections.')
      const authorize = 'authorizeSelectionMapping' in input ? input.authorizeSelectionMapping : undefined
      await connection.comments.mapSelections({
        model: model.id, id: input.id, definition: model,
        before: currentData, after: contentData(model, document), changedFields: Object.keys(materialized),
        ...(locale ? { locale } : {}), ...(authorize ? { authorize } : {}),
        sourceVersion: version, targetVersion: nextVersion, targetUpdatedAt: document.updatedAt,
        keys: selectionMappingKeys, mapped: selectionMappings,
      })
    }
    await runAfterHooks(after, connection, model.id, 'update', { operation: 'update', model: model.id, id: input.id, ...(locale ? { locale } : {}), ...(input.metadata ? { metadata: input.metadata } : {}), data: contentData(model, document) })
    return document
  }

  const updateSingletonInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: SingletonUpdateInput & Pick<UpdateInput, 'scope'>): Promise<LocalDocument> => {
    const model = resolveModel(input.model)
    const scope = input.scope
    const locale = scope === 'shared' ? undefined : await resolveLocale(model, input.locale, connection)
    const current = await connection.getSingleton({ model: model.id, ...(locale ? { locale } : {}) })
    requireLifecycleAction(model, current ? 'update' : 'create')
    if (!current) {
      if (input.expectedVersion !== undefined) throw new OperationError('CONCURRENCY_CONFLICT', 'The expected singleton no longer exists.')
      return insertInitial(connection, after, model, input, locale, { scope })
    }
    if (scope !== 'shared' && locale && !current.localeDocument) throw new OperationError('OPERATION_NOT_FOUND', `Singleton "${model.id}" has no locale "${locale}"; use createLocale after the singleton exists.`)
    return updateInternal(connection, after, { ...input, id: current.document.id,
      ...(scope !== 'shared' && locale ? { locale } : {}) })
  }

  const deleteInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: FindByIdInput): Promise<boolean> => {
    const model = resolveModel(input.model)
    assertTypeId(input.id, 'doc')
    if (input.locale !== undefined) await resolveLocale(model, input.locale, connection)
    await lockForRecordPolicy(connection, model, input.id, 'delete')
    const version = await editVersion(connection, model, input.id, input)
    await requireIntegrity(connection).lock({ model: model.id, id: input.id }, true)
    const current = await connection.getDocument({ model: model.id, id: input.id })
    if (!current) return false
    requireRecordAccess(model, 'delete', input.context, current.data, undefined, input.locale, 'draft')
    if (model.singleton) throw new OperationError('INVALID_OPERATION', 'Singletons cannot be moved to Trash.', { errorReason: 'singletonTrashUnsupported' })
    const identity = { model: model.id, id: input.id }
    if (model.publishing && (await connection.listPublishedLocales(identity)).length) {
      throw new OperationError('RELATIONSHIP_CONFLICT', 'Unpublish every published locale before moving this document to Trash.', { errorReason: 'unpublishBeforeTrash' })
    }
    const locale = model.localization === 'none' || input.locale === undefined
      ? undefined
      : await resolveLocale(model, input.locale, connection)
    const localized = locale ? await connection.getDocumentWithLocale({ ...identity, locale }) : null
    const beforeData = localized ? contentData(model, composeDocument(model, localized)) : current.data
    const hook = { operation: 'delete' as const, ...identity, ...(locale ? { locale } : {}), ...(input.metadata ? { metadata: input.metadata } : {}), data: beforeData }
    await runHooks(after, model.id, 'delete', 'before', hook, connection)
    if (model.upload) {
      if (schema.models.some(source => hasOpaqueReferences(source.fields, referenceFree))) {
        throw new OperationError('RELATIONSHIP_CONFLICT', 'Asset deletion is unavailable while retained content may contain unsupported references.', { errorReason: 'mediaReferenceIndexUnavailable' })
      }
      const media = connection.media!
      await media.checkDeletion(identity)
      const existing = await media.lockObject(identity)
      await media.putObject({ ...identity, objectKey: existing?.objectKey ?? input.id, storage: existing?.storage ?? model.upload.storage, state: 'pending', createdAt: new Date().toISOString() })
      const deleted = await connection.deleteDocument(identity)
      if (deleted && cleanupMedia) after.push(() => cleanupMedia(model.id, input.id))
      if (deleted) await runAfterHooks(after, connection, model.id, 'delete', hook)
      return deleted
    }
    const impact = await previewImpact({ ...identity, operation: 'trash' }, connection)
    assertImpact(impact, input.impactToken)
    await hierarchyFor(model, connection)?.guardTrash(identity)
    if (version !== undefined) await connection.advanceLifecycleVersion({ ...identity, expectedVersion: version })
    const actorId = input.context?.actor?.id
    const entry = { ...identity, trashedAt: new Date().toISOString(), ...(actorId ? { actorId } : {}) }
    await requireIntegrity(connection).markTrash(entry)
    await runAfterHooks(after, connection, model.id, 'delete', hook)
    return true
  }

  const deleteLocaleInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: DeleteLocaleInput): Promise<boolean> => {
    const model = resolveModel(input.model)
    if (model.localization === 'none') throw new OperationError('INVALID_OPERATION', `Model "${model.id}" does not support locales.`)
    const locale = (await resolveLocale(model, input.locale, connection))!
    assertTypeId(input.id, 'doc')
    await lockForRecordPolicy(connection, model, input.id, 'delete')
    const version = await editVersion(connection, model, input.id, input)
    await requireIntegrity(connection).lock({ model: model.id, id: input.id }, true)
    const current = await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale })
    if (!current?.localeDocument) return false
    const data = contentData(model, composeDocument(model, current))
    requireRecordAccess(model, 'delete', input.context, data, undefined, locale)
    await runHooks(after, model.id, 'delete', 'before', { operation: 'delete', model: model.id, id: input.id, locale, ...(input.metadata ? { metadata: input.metadata } : {}), data }, connection)
    const wasPublished = model.publishing && (await connection.listPublishedLocales({ model: model.id, id: input.id })).includes(locale)
    if (wasPublished) throw new OperationError('RELATIONSHIP_CONFLICT', 'Unpublish this translation before deleting it.', { errorReason: 'translationUnpublishRequired' })
    await guardIncoming(connection, { model: model.id, id: input.id, locale })
    const deleted = await connection.deleteLocalizedDocument({ model: model.id, parentId: input.id, locale })
    if (deleted && version !== undefined) {
      const next = await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version })
      await recordRevision(connection, model, input.id, locale, 'deleteLocale', next, contentData(model, composeDocument(model, current)), input.context?.operationId)
    }
    if (deleted) await runAfterHooks(after, connection, model.id, 'delete', { operation: 'delete', model: model.id, id: input.id, locale, ...(input.metadata ? { metadata: input.metadata } : {}), data })
    return deleted
  }

  const publishInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: LifecycleInput, batch?: PublishBatch): Promise<LocalDocument> => {
    const model = requirePublishing(input.model)
    assertTypeId(input.id, 'doc')
    const locale = await resolveLocale(model, input.locale, connection)
    const version = await lockVersion(connection, model.id, input.id, input.expectedVersion)
    const working: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!working || (locale && !working.localeDocument)) {
      const field = localizedFields(model.fields)[0]
      if (locale && model.publicationCompleteness && field) throw new OperationError('PUBLICATION_VALIDATION_ERROR', 'Enter localized content before publishing this language.', {
        issues: [{ documentId: input.id, field: field.path, locale, scope: 'localized', code: 'REQUIRED_FIELD', message: 'Enter localized content before publishing this language.' }],
      })
      throw new OperationError('OPERATION_NOT_FOUND', `There is no working document "${input.id}"${locale ? ` for locale "${locale}"` : ''}.`)
    }
    const localesBefore = await connection.listPublishedLocales({ model: model.id, id: input.id })
    const includeShared = model.localization === 'none' || input.includeShared === true || localesBefore.length === 0
    let workingShared = cloneData(working.document.data)
    let localized = cloneData(working.localeDocument?.data ?? {})
    const previous: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'published' })
      : await connection.getDocument({ model: model.id, id: input.id, stage: 'published' }).then(document => document ? { document } : null)
    const existingLocale = localesBefore[0]
    const previousShared = previous?.document ?? (existingLocale
      ? (await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale: existingLocale, stage: 'published' }))?.document
      : undefined)
    if (localesBefore.length && !previousShared) throw new OperationError('DATABASE_OPERATION_ERROR', 'Published shared state is unavailable for an existing publication.')
    const reviewed = validatedScope(input.context, connection, {
      model: model.id, id: input.id, locale: locale ?? null, operation: 'publish',
    })
    const checkpoint = reviewed?.checkpoint
    const sharedOnly = batch?.targets.size === 0 || checkpoint?.scope === 'shared'
    if (checkpoint) {
      if (reviewed.sharedCheckpoint) workingShared = cloneData(reviewed.sharedCheckpoint.snapshot.values)
      if (locale && !sharedOnly) localized = cloneData(checkpoint.snapshot.values)
      else if (!locale) workingShared = cloneData(checkpoint.snapshot.values)
    } else if (previous && (!locale || previous.localeDocument)) {
      const active = await connection.publicationDraft({ model: model.id, id: input.id, ...(locale ? { locale } : {}) })
      if (active) {
        const current = contentData(model, composeDocument(model, previous))
        const proposal = mergeFieldData(model.fields,
          includeShared ? projectFieldScope(model.fields, active.draft, 'document') : previous.document.data,
          sharedOnly ? previous.localeDocument?.data ?? {} : projectFieldScope(model.fields, active.draft, 'localized'))
        const merged = mergePublication(model.fields, active.base, proposal, current)
        const generated = await withGenerated(model, merged, locale, connection, undefined, input.context)
        if (includeShared) workingShared = projectFieldScope(model.fields, generated, 'document')
        if (!sharedOnly) localized = projectFieldScope(model.fields, generated, 'localized')
      }
    }
    const publishedShared = includeShared ? workingShared : previousShared?.data ?? workingShared
    const effectiveLocalized = sharedOnly && locale
      ? previous?.localeDocument?.data ?? {}
      : localized
    const candidate = composeWithData(model, publishedShared, effectiveLocalized, input.id, locale ?? '')
    const candidateData = contentData(model, candidate)
    requireRecordAccess(model, 'publish', input.context, candidateData, undefined, locale, 'published')
    const policySnapshot = locale && model.publicationCompleteness
      ? (await connection.getLifecycleSnapshots({ model: model.id, ids: [input.id] }))[0] : undefined
    await validatePublicationCandidate(model, input.id, locale, candidateData, effectiveLocalized, publishedShared, policySnapshot,
      await modelLocales(model, connection), validationRuntime(input.context), reviewed?.translations)
    const selfPublished = new Set([locale ?? '', ...(batch?.targets ?? [])])
    const deferPublication = releaseGraphAllows(input.context, connection, { model: model.id, id: input.id, locale: locale ?? null, operation: 'publish' })
    await enforceReferences(connection, model, input.id, analyze(model, publishedShared), 'published', locale, selfPublished, 'shared', deferPublication)
    await enforceReferences(connection, model, input.id, analyze(model, effectiveLocalized), 'published', locale, selfPublished, 'localized', deferPublication)

    const sharedChanged = includeShared && (!previousShared || !equalContent(previousShared.data, workingShared))
    const publishedLocalizedBefore = new Map<string, Readonly<Record<string, JsonValue>>>()
    if (sharedChanged && model.localization !== 'none') {
      for (const otherLocale of localesBefore) {
        if (otherLocale === locale || !otherLocale || batch?.targets.has(otherLocale)) continue
        const publishedOther = await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale: otherLocale, stage: 'published' })
        if (!publishedOther?.localeDocument) throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing published translation during shared publication.')
        publishedLocalizedBefore.set(otherLocale, publishedOther.localeDocument.data)
        const combined = composeWithData(model, workingShared, publishedOther.localeDocument?.data ?? {}, input.id, otherLocale)
        requireRecordAccess(model, 'publish', input.context, contentData(model, combined), undefined, otherLocale, 'published')
        await validatePublication(model, contentData(model, combined), richText, validateCustomField, input.id, otherLocale, model.publicationCompleteness !== undefined, validationRuntime(input.context))
        const deferOtherPublication = releaseGraphAllows(input.context, connection, { model: model.id, id: input.id, locale: otherLocale, operation: 'publish' })
        await enforceReferences(connection, model, input.id, analyze(model, workingShared), 'published', otherLocale, selfPublished, 'shared', deferOtherPublication)
        await enforceReferences(connection, model, input.id, analyze(model, publishedOther.localeDocument?.data), 'published', otherLocale, selfPublished, 'localized', deferOtherPublication)
      }
    }
    if (input.impactToken) assertImpact(await previewImpact({ model: model.id, id: input.id, operation: 'publish',
      ...(locale ? { locale } : {}), includeShared: input.includeShared === true }, connection), input.impactToken)
    const localizedWrite = locale && !sharedOnly && (!previous?.localeDocument || !equalContent(previous.localeDocument.data, localized))
      ? { locale, localeId: working.localeDocument!.id, localized } : undefined
    const hierarchy = hierarchyFor(model, connection)
    const placementChanged = await hierarchy?.publish({ model: model.id, id: input.id, ...(locale ? { locale } : {}) }) ?? false
    if (!sharedChanged && !localizedWrite && !placementChanged) {
      if (!batch) await services?.persistRedirects(connection, model.id, [])
      return composeDocument(model, working, version)
    }
    const publishedAt = batch?.publishedAt ?? new Date().toISOString()
    if (sharedChanged || localizedWrite) await connection.writePublishedState({ model: model.id, id: input.id, shared: workingShared, ...localizedWrite, includeShared: sharedChanged, publishedAt })
    if (model.path && placementChanged) await hierarchy?.validatePaths({ model: model.id, stage: 'published' })
    const nextVersion = await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version })
    if (!batch) {
      const redirects: RedirectPathTransition[] = []
      if (locale) {
        if (previous?.localeDocument && previousShared) redirects.push({ locale,
          before: contentData(model, composeWithData(model, previousShared.data, previous.localeDocument.data, input.id, locale)) as Record<string, unknown>,
          after: candidateData as Record<string, unknown> })
      } else if (previousShared) {
        redirects.push({ before: contentData(model, composeWithData(model, previousShared.data, {}, input.id, '')) as Record<string, unknown>,
          after: candidateData as Record<string, unknown> })
      }
      if (sharedChanged && locale) {
        for (const [otherLocale, localizedData] of publishedLocalizedBefore) {
          redirects.push({ locale: otherLocale,
            before: contentData(model, composeWithData(model, previousShared!.data, localizedData, input.id, otherLocale)) as Record<string, unknown>,
            after: contentData(model, composeWithData(model, publishedShared, localizedData, input.id, otherLocale)) as Record<string, unknown> })
        }
      }
      await services?.persistRedirects(connection, model.id, redirects)
    }
    const reread: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!reread) throw new OperationError('DATABASE_OPERATION_ERROR', 'Published document could not be read after writing its projection.')
    const publishedSnapshot = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'published' })
      : await connection.getDocument({ model: model.id, id: input.id, stage: 'published' }).then(document => document ? { document } : null)
    if (!publishedSnapshot) throw new OperationError('DATABASE_OPERATION_ERROR', 'Published snapshot could not be read back.')
    await recordRevision(connection, model, input.id, locale, 'publish', nextVersion, contentData(model, composeDocument(model, publishedSnapshot, nextVersion)), input.context?.operationId)
    for (const [otherLocale, values] of publishedLocalizedBefore) {
      await recordRevision(connection, model, input.id, otherLocale, 'publish', nextVersion,
        mergeFieldData(model.fields, publishedShared, values), input.context?.operationId)
    }
    const affectedLocales = sharedChanged ? [...new Set([...localesBefore.filter(Boolean), ...(locale ? [locale] : [])])] : locale ? [locale] : []
    if (!batch) queuePublicChange(after, { model: model.id, id: input.id, operation: 'publish', locales: affectedLocales, sharedChanged, occurredAt: publishedAt })
    return composeDocument(model, reread, nextVersion)
  }

  const publishAllInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: PublishAllInput): Promise<PublishAllResult> => {
    const model = requirePublishing(input.model)
    requireLifecycleAction(model, 'publish')
    if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" does not support locale publication.`)
    assertTypeId(input.id, 'doc')
    if (hasMedia) {
      if (!connection.media) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not support transactional media references.')
      await connection.media.lockIndex()
    }
    if (connection.integrity) await connection.integrity.lock({ model: model.id, id: input.id }, true)
    let version = await lockVersion(connection, model.id, input.id, input.expectedVersion)
    const publicBefore = connection.outbox && model.contentPublic ? await publicChanges().snapshot(connection, model, input.id) : undefined
    const snapshot = (await connection.getLifecycleSnapshots({ model: model.id, ids: [input.id] }))[0]
    if (!snapshot?.working) throw new OperationError('OPERATION_NOT_FOUND', `Working document "${input.id}" does not exist.`)
    const localeCodes = await modelLocales(model, connection)

    if (input.impactToken) assertImpact(await previewImpact({ model: model.id, id: input.id, operation: 'publish-all',
      includeShared: input.confirmShared === true }, connection), input.impactToken)
    const variants = new Map(snapshot.locales.map(variant => [variant.locale, variant]))
    const structural = await hierarchyChanges(model, connection, [input.id], localeCodes)
    const targets = new Set(localeCodes.filter(locale => {
      const variant = variants.get(locale)
      return variant?.working && (!variant.published || !equalContent(variant.working.data, variant.published.data) || structural.get(locale)?.has(input.id))
    }))
    const publishedBefore = await connection.listPublishedLocales({ model: model.id, id: input.id })
    const sharedChanged = !snapshot.published || !equalContent(snapshot.working.data, snapshot.published.data)
    if (sharedChanged && publishedBefore.length && input.confirmShared !== true) {
      throw new OperationError('INVALID_OPERATION', 'Confirm shared field changes before publishing all locales.', { errorReason: 'publicationNeedsSharedConfirmation' })
    }
    // Shared-only publication can reuse an existing version without publishing another locale's draft.
    const sharedTarget = sharedChanged && !targets.size ? localeCodes.find(locale => variants.get(locale)?.working && variants.get(locale)?.published) : undefined
    const selected = sharedTarget ? [sharedTarget] : [...targets]
    const batch = { targets, publishedAt: new Date().toISOString() }
    const affected = new Set<string>()
    const correlationId = input.context?.correlationId ?? input.context?.operationId ?? createOperationId()
    let wroteShared = false
    for (const locale of selected) {
      const includeShared = sharedChanged && !wroteShared
      const operation = { model: model.id, id: input.id, locale, expectedVersion: version, includeShared,
        ...(sharedTarget ? { scope: 'shared' as const } : {}),
        context: { ...input.context, operationId: createOperationId(), correlationId } }
      const document = await runTrackedMutation('content.publish', operation,
        (db, queue, tracked) => publishInternal(db, queue, tracked, batch), connection, after, false)
      if (document.version === undefined || document.version === version) continue
      version = document.version
      affected.add(locale)
      if (includeShared) {
        wroteShared = true
        for (const other of publishedBefore) affected.add(other)
      }
    }
    const publishedLocales = [...affected]
    if (publishedLocales.length) {
      const afterSnapshot = (await connection.getLifecycleSnapshots({ model: model.id, ids: [input.id] }))[0]
      if (!afterSnapshot) throw new OperationError('DATABASE_OPERATION_ERROR', 'Published locale state could not be read after publishing all locales.')
      const beforeVariants = new Map(snapshot.locales.map(variant => [variant.locale, variant]))
      const afterVariants = new Map(afterSnapshot.locales.map(variant => [variant.locale, variant]))
      const transitions: RedirectPathTransition[] = []
      for (const locale of publishedLocales) {
        const beforeVariant = beforeVariants.get(locale)?.published
        const afterVariant = afterVariants.get(locale)?.published
        if (!snapshot.published || !beforeVariant || !afterSnapshot.published || !afterVariant) continue
        transitions.push({ locale,
          before: contentData(model, composeWithData(model, snapshot.published.data, beforeVariant.data, input.id, locale)) as Record<string, unknown>,
          after: contentData(model, composeWithData(model, afterSnapshot.published.data, afterVariant.data, input.id, locale)) as Record<string, unknown> })
      }
      await services?.persistRedirects(connection, model.id, transitions)
    }
    if (publicBefore?.size) await enqueueChanges(connection, model, input.id, publicBefore)
    if (publishedLocales.length) queuePublicChange(after, { model: model.id, id: input.id, operation: 'publish',
      locales: publishedLocales, sharedChanged: wroteShared, occurredAt: batch.publishedAt })
    return { version, publishedLocales, sharedChanged: wroteShared }
  }

  const unpublishInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: LifecycleInput): Promise<boolean> => {
    const model = requirePublishing(input.model)
    assertTypeId(input.id, 'doc')
    const locale = await resolveLocale(model, input.locale, connection)
    const version = await lockVersion(connection, model.id, input.id, input.expectedVersion)
    await requireIntegrity(connection).lock({ model: model.id, id: input.id }, true)
    const publishedLocales = await connection.listPublishedLocales({ model: model.id, id: input.id })
    const exists = locale ? publishedLocales.includes(locale) : publishedLocales.length > 0
    if (!exists) return false
    const publishedRecord: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'published' })
      : await connection.getDocument({ model: model.id, id: input.id, stage: 'published' }).then(document => document ? { document } : null)
    if (!publishedRecord || (locale && !publishedRecord.localeDocument)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing publication before unpublish.')
    const withdrawn = contentData(model, composeDocument(model, publishedRecord))
    requireRecordAccess(model, 'unpublish', input.context, withdrawn, undefined, locale, 'published')
    if (!Object.keys(withdrawn).length) throw new OperationError('DATABASE_OPERATION_ERROR', 'Cannot record an empty unpublish snapshot.')
    if (!releaseGraphAllows(input.context, connection, { model: model.id, id: input.id, locale: locale ?? null, operation: 'unpublish' }) || input.impactToken) {
      const impact = await previewImpact({ model: model.id, id: input.id, operation: 'unpublish', ...(locale ? { locale } : {}) }, connection)
      assertImpact(impact, input.impactToken)
    }
    await hierarchyFor(model, connection)?.unpublish({ model: model.id, id: input.id, ...(locale ? { locale } : {}) })
    const deleted = await connection.deletePublishedLocale({ model: model.id, id: input.id, ...(locale ? { locale } : {}) })
    if (!deleted) return false
    const nextVersion = await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version })
    await recordRevision(connection, model, input.id, locale, 'unpublish', nextVersion, withdrawn, input.context?.operationId)
    queuePublicChange(after, { model: model.id, id: input.id, operation: 'unpublish', locales: locale ? [locale] : publishedLocales.filter(Boolean), sharedChanged: !locale && model.localization !== 'none', occurredAt: new Date().toISOString() })
    return true
  }

  const discardInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: LifecycleInput): Promise<LocalDocument> => {
    const model = requirePublishing(input.model)
    assertTypeId(input.id, 'doc')
    const locale = await resolveLocale(model, input.locale, connection)
    const version = await lockVersion(connection, model.id, input.id, input.expectedVersion)
    const current: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'draft' })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!current || (locale && !current.localeDocument)) throw new OperationError('OPERATION_NOT_FOUND', `Working document "${input.id}" does not exist.`)
    const published: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'published' })
      : await connection.getDocument({ model: model.id, id: input.id, stage: 'published' }).then(document => document ? { document } : null)
    if (!published || (locale && !published.localeDocument)) throw new OperationError('DRAFT_NOT_DISCARDABLE', `No published state exists for "${model.id}/${input.id}"${locale ? ` locale "${locale}"` : ''}; discard would destroy the only working copy.`)
    const data = locale && !input.includeShared ? published.localeDocument!.data : contentData(model, composeDocument(model, published))
    const materialized = await withGenerated(model, data, locale, connection, locale && !input.includeShared ? 'localized' : undefined, input.context)
    const split = splitAndValidateDocument(model.fields, materialized, { complete: false, defaults: false, allowGenerated: true, richText, validateCustomField, ...(locale && !input.includeShared ? { scopes: ['localized'] } : {}) })
    const remaining = mergeFieldData(model.fields, locale && !input.includeShared ? current.document.data : split.document, split.locale)
    const prior = contentData(model, composeDocument(model, current))
    assertImmutable(model.fields, prior, remaining)
    await validateCandidate(model, remaining, 'discard', locale, prior, validationRuntime(input.context))
    await hierarchyFor(model, connection)?.discardDraft({ model: model.id, id: input.id, ...(locale ? { locale } : {}) })
    const nextVersion = await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version })
    const status = equalContent(remaining, contentData(model, composeDocument(model, published))) ? 'historical' : 'draft'
    await recordRevision(connection, model, input.id, locale, 'discard', nextVersion, remaining, input.context?.operationId, status)
    const reread: StoredDocumentResult | null = locale ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale,
      ...(!input.includeShared ? { stage: 'draft' as const } : {}) }) : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!reread) throw new OperationError('DATABASE_OPERATION_ERROR', 'Discarded draft could not be read back.')
    return composeDocument(model, reread, nextVersion)
  }

  const prepareRestore = async (connection: DatabaseTransaction, input: RestoreRevisionInput, after?: AfterCommit[], lock = Boolean(after)) => {
    const model = requireHistory(input.model)
    requireLifecycleAction(model, 'restore')
    assertTypeId(input.id, 'doc')
    assertRevisionId(input.revisionId)
    const locale = await resolveLocale(model, input.locale, connection)
    const locked = lock ? await lockVersion(connection, model.id, input.id, input.expectedVersion) : undefined
    const revision = await authorizedRevision(connection, model, input)
    if (!revision) throw new OperationError('REVISION_NOT_FOUND', `Revision "${input.revisionId}" does not belong to "${input.model}/${input.id}".`)
    if (revision.locale !== locale) throw new OperationError('INVALID_REVISION', 'Revision does not belong to the selected locale.', { errorReason: 'revisionLocaleMismatch' })
    const isLocale = model.localization !== 'none' && Boolean(locale)
    const current: StoredDocumentResult | null = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'draft' })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!current || (locale && !current.localeDocument)) throw new OperationError('OPERATION_NOT_FOUND', 'The selected working document does not exist.')
    const currentRecord = contentData(model, composeDocument(model, current))
    requireRecordAccess(model, 'restore', input.context, currentRecord, undefined, locale)
    requireUpdateRecordAccess(model, input.context, currentRecord, currentRecord, locale)
    const version = locked ?? current.document.version
    if (!version || version !== input.expectedVersion) throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the document before restoring.')
    if (revision.version > version) throw new OperationError('INVALID_REVISION', 'Revision is newer than the current document.')
    // A snapshot predating a field leaves that current value intact. An explicitly
    // stored null or empty list in the snapshot still replaces the current value.
    const localizedOnly = isLocale && !input.includeShared
    const validation = {
      defaults: false, allowGenerated: true, richText, validateCustomField, requireRowIds: true,
      normalizeRichTextIds: false, normalizeRichTextAnchors: true,
      ...(localizedOnly ? { scopes: ['localized'] as const } : {}),
    }
    const recordedFields = { ...structuredClone(revision.snapshot) }
    if (input.keepCurrent !== undefined && (!Array.isArray(input.keepCurrent) || input.keepCurrent.some(name => typeof name !== 'string')) ||
        input.replacements !== undefined && !isRecord(input.replacements))
      throw new OperationError('INVALID_REVISION', 'Invalid revision restore options.')
    for (const name of input.keepCurrent ?? []) {
      if (input.replacements && Object.hasOwn(input.replacements, name))
        throw new OperationError('INVALID_REVISION', 'A field cannot be kept and replaced in the same restore.')
      if (!Object.hasOwn(recordedFields, name)) throw new OperationError('INVALID_REVISION', 'Select a field from this revision.')
      delete recordedFields[name]
    }
    if (input.replacements) {
      assertNoGeneratedInput(model.fields, input.replacements)
      if (localizedOnly) assertInputScope(model.fields, input.replacements, 'localized')
      assertExistingStructureIds(model.fields, input.replacements, recordedFields, model.id)
    }
    const resolved = mergeFieldInput(model.fields, recordedFields, structuredClone(input.replacements ?? {}))
    preserveRevisionFields(model.fields, resolved, currentRecord)
    splitAndValidateDocument(model.fields, resolved, { ...validation, complete: false })
    const recorded = localizedOnly ? projectFieldScope(model.fields, resolved, 'localized') : resolved
    const hookActor = execution?.()?.actor
    const selected = !after ? recorded : await runHooks(after, model.id, 'update', 'before', {
      operation: 'update', model: model.id, id: input.id, ...(locale ? { locale } : {}), ...(hookActor ? { actor: hookActor } : {}), data: recorded,
    }, connection)
    if (localizedOnly) assertInputScope(model.fields, selected, 'localized')
    assertReadonlyFields(model.fields, selected, currentRecord)
    const generatedSource = await withGenerated(model, mergeFieldInput(model.fields, currentRecord, selected), locale, connection, localizedOnly ? 'localized' : undefined, input.context)
    const restored = { ...selected }
    mergeGenerated(model.fields, restored, generatedSource, localizedOnly ? 'localized' : undefined)
    const restoredData = mergeFieldInput(model.fields, currentRecord, restored)
    const restoredSplit = splitAndValidateDocument(model.fields, restoredData, { ...validation, complete: true, publication: true, respectConditions: true })
    const restoredCandidate = mergeFieldInput(model.fields, currentRecord, mergeFieldData(model.fields, restoredSplit.document, restoredSplit.locale))
    if (input.keepCurrent?.some(name => !equalContent(currentRecord[name], restoredCandidate[name])))
      throw new OperationError('IMPACT_CHANGED', 'A field selected to keep changed during restore.')
    requireUpdateRecordAccess(model, input.context, currentRecord, restoredCandidate, locale)
    assertImmutable(model.fields, currentRecord, restoredCandidate)
    await validateCandidate(model, restoredCandidate, 'restore', locale, currentRecord, validationRuntime(input.context))
    const before = composeDocument(model, current)
    enforceControlledWrite(model, input, before, { ...before, ...restoredCandidate }, false)
    await validateNativeUserReferences(model.fields, currentRecord, restoredCandidate, connection)
    const sources = new Map<string, string>()
    const storedVersions = new Map<string, string | undefined>()
    const historicalMedia = new Set(analyze(model, revision.snapshot).references.filter(ref => ref.kind === 'media').map(referenceKey))
    const dependencies: string[] = []
    const checked = new Map<string, boolean>()
    for (const scope of ['shared', 'localized'] as const) {
      if (scope === 'shared' ? localizedOnly : !locale) continue
      const references = analyze(model, scope === 'shared' ? restoredSplit.document : restoredSplit.locale)
      if (input.context) await assertRelationshipTargetsVisible(connection, references.references, input.context, locale)
      const issues = await referenceIssues(connection, schema, model, input.id, references, {
        stage: 'draft', lock, requireMedia: true, scope, ...(locale ? { locale } : {}),
        async verifyMedia(ref, object) {
          const key = JSON.stringify([object.storage, object.objectKey])
          if (!storedVersions.has(key)) {
            const version = await services?.storedSourceVersion(object.storage, object.objectKey).catch(() => undefined)
            storedVersions.set(key, version)
          }
          const version = storedVersions.get(key)
          if (!version || object.file?.inspection && object.file.inspection.sourceVersion !== version) return false
          sources.set(referenceKey(ref), version)
          return true
        },
      })
      // Older usage snapshots contain only logical asset IDs. A replaced source is ambiguous.
      for (const ref of references.references) {
        dependencies.push(JSON.stringify([scope, referenceKey(ref), sources.get(referenceKey(ref))]))
        if (!historicalMedia.has(referenceKey(ref)) || !connection.media || !sources.has(referenceKey(ref)) ||
            input.keepCurrent?.includes(ref.path.split(/[.[{]/)[0]!)) continue
        const key = `${ref.model}/${ref.id}`
        if (!checked.has(key)) checked.set(key, (await connection.media.retainedSources({ model: ref.model, id: ref.id })).length > 0)
        if (checked.get(key)) issues.push({ documentId: input.id, field: ref.path, scope,
          ...(scope === 'localized' && locale ? { locale } : {}), code: 'MEDIA_UNAVAILABLE',
          message: 'The historical file version cannot be verified. Keep the current field or choose another file.' })
      }
      if (issues.length) throw new OperationError('RELATIONSHIP_CONFLICT', issues[0]!.message, { issues, errorReason: 'referenceIntegrityBlocked' })
    }
    await checkRevisionKeys(connection, model, input.id, locale, restoredCandidate, localizedOnly, lock)
    // Compiled conditional requirements and resolvers are non-enumerable, including in block children.
    const constraints = JSON.stringify([model.localization, model.fields, model.indexes], (_key, value) => {
      if (typeof value === 'function') return String(value)
      if (value && typeof value === 'object' && Object.hasOwn(value, 'dataType') && Object.hasOwn(value, 'path')) {
        const field: CompiledField = value
        return { ...field, requiredWhen: field.requiredWhen, resolveOptions: field.resolveOptions, normalize: field.normalize }
      }
      return value
    })
    const impactToken = createHash('sha256').update(JSON.stringify([model.id, input.id, revision.id, version, locale,
      localizedOnly, model.publishing, constraints, restoredCandidate, [...sources]])).digest('hex')
    if (input.impactToken !== undefined && input.impactToken !== impactToken)
      throw new OperationError('IMPACT_CHANGED', 'Review the revised restore before confirming.')
    return { model, locale, version, current, currentRecord, restoredSplit, restoredCandidate, impactToken, dependencies }
  }

  async function checkRevisionKeys(connection: DatabaseTransaction, model: CompiledModel, id: string, locale: string | undefined,
    candidate: Readonly<Record<string, JsonValue>>, localizedOnly: boolean, lock: boolean, previous?: Readonly<Record<string, JsonValue>>) {
    const fields = flattenFields(model.fields)
    const keys: { fields: readonly string[]; localized: boolean; where?: { field: string; exists: boolean } }[] = [
      ...fields.filter(field => field.unique).map(field => ({ fields: [field.path], localized: field.localized })),
      ...(model.indexes ?? []).filter(index => index.unique),
    ]
    for (const key of keys) {
      if (localizedOnly && !key.localized || key.localized && !locale) continue
      if (key.where && (getPath(candidate, key.where.field.split('.')) != null) !== key.where.exists) continue
      if (previous && [...key.fields, ...(key.where ? [key.where.field] : [])].every(path =>
        equalContent(getPath(candidate, path.split('.')), getPath(previous, path.split('.'))))) continue
      const conditions = key.fields.flatMap(path => {
        const value = getPath(candidate, path.split('.'))
        return value == null ? [] : [{ [path]: { eq: value } }]
      })
      if (conditions.length !== key.fields.length) continue
      if (lock && model.publishing) await connection.lockDraftKey?.(createHash('sha256')
        .update(JSON.stringify([model.id, key.localized ? locale : null, conditions])).digest('hex'))
      const queryLocale = locale ?? (model.localization !== 'none' ? (await modelLocales(model, connection))[0] : undefined)
      for (const stage of model.publishing ? ['draft', 'published'] as const : ['draft'] as const) {
        const where = compileWhere(model, { and: [{ id: { ne: id } }, ...conditions,
          ...(key.where ? [{ [key.where.field]: { isNull: !key.where.exists } }] : [])] }, stage)
        const matches = await connection.findDocuments({ model: model.id, stage, where: where!, includeTrash: true,
          ...(queryLocale ? { locale: queryLocale, allLocales: !key.localized } : {}),
          sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })
        if (matches.records.length) {
          const message = 'This value is reserved. Choose another value or keep the current one.'
          throw new OperationError('UNIQUE_CONFLICT', message, { issues: key.fields.map(field => ({
            documentId: id, field, scope: key.localized ? 'localized' : 'shared', ...(key.localized && locale ? { locale } : {}),
            code: 'INVALID_FIELD', message,
          })) })
        }
      }
    }
  }

  function restoreChanges({ model, locale, currentRecord, restoredCandidate }: Awaited<ReturnType<typeof prepareRestore>>, includeShared?: boolean) {
    return (locale && includeShared ? [false, true] : [false]).flatMap(shared =>
      diffContent(model, currentRecord, restoredCandidate, { stage: 'draft', shared, ...(locale ? { locale } : {}) })
        .changes.map(({ path, kind, scope }) => ({ path, kind, scope })))
  }

  async function previewRevisionRestore(connection: DatabaseTransaction, input: RestoreRevisionInput): ReturnType<LocalTransactionAPI['previewRevisionRestore']> {
    const model = requireHistory(input.model)
    const effect = model.publishing ? 'draft' : 'immediate'
    try {
      const prepared = await prepareRestore(connection, input)
      return { effect, changes: restoreChanges(prepared, input.includeShared), issues: [], impactToken: prepared.impactToken }
    } catch (error) {
      if (!isOperationError(error)) throw error
      if (error.issues?.length && (error.code === 'RELATIONSHIP_CONFLICT' || error.code === 'UNIQUE_CONFLICT'))
        return { effect, changes: [], issues: error.issues }
      if (!['INVALID_OPERATION', 'VALIDATION_FAILED', 'RESERVED_FIELD'].includes(error.code)) throw error
      const path = (error.validation?.path ?? error.validationIssues?.[0]?.path ?? '').replace(/^(?:document|Document data)\./, '')
      const revision = await authorizedRevision(connection, model, input)
      const data = mergeFieldInput(model.fields, revision?.snapshot ?? {}, input.replacements ?? {})
      const field = stableFieldPath(data, path)
      const localized = localizedFields(model.fields).some(f => field === f.path || field.startsWith(`${f.path}[`) || field.startsWith(`${f.path}.`))
      const required = error.validation?.reason === 'required'
      return { effect, changes: [], issues: [{ documentId: input.id, field, scope: localized ? 'localized' : 'shared',
        ...(localized && revision?.locale ? { locale: revision.locale } : {}), code: required ? 'REQUIRED_FIELD' : 'INVALID_FIELD',
        message: required ? 'Supply a required value.' : 'The revision is incompatible with the current schema. Keep the current value or supply a replacement.' }] }
    }
  }

  const restoreInternal = async (connection: DatabaseTransaction, after: AfterCommit[], input: RestoreRevisionInput): Promise<LocalDocument> => {
    // Confirm the reviewed input under lock before running any transforming hooks.
    // The resulting hook output still goes through every write-time check.
    const { impactToken, ...unconfirmed } = input
    const transforming = impactToken !== undefined && hooks.some(hook => (hook.model === input.model || hook.model === '*') && hook.beforeUpdate)
    const reviewed = transforming ? await prepareRestore(connection, input, undefined, true) : undefined
    const prepared = await prepareRestore(connection, transforming ? unconfirmed : input, after)
    const { model, locale, current, version, restoredSplit, restoredCandidate } = prepared
    if (reviewed) {
      const allowed = new Set(restoreChanges(reviewed, input.includeShared).map(change => JSON.stringify(change)))
      const visible = structuredClone(restoredCandidate)
      preserveRevisionFields(model.fields, visible, reviewed.restoredCandidate)
      if (!equalContent(reviewed.dependencies, prepared.dependencies) || !equalContent(visible, restoredCandidate) ||
          restoreChanges(prepared, input.includeShared).some(change => !allowed.has(JSON.stringify(change))))
        throw new OperationError('IMPACT_CHANGED', 'The update hook changed fields outside the reviewed restore.')
    }
    if (!model.publishing) {
      if (Object.keys(restoredSplit.document).length) await connection.updateDocument({ model: model.id, id: input.id, data: restoredSplit.document })
      if (locale && current.localeDocument) await connection.updateLocalizedDocument({ model: model.id, id: current.localeDocument.id, locale, data: restoredSplit.locale })
    }
    const nextVersion = await connection.advanceLifecycleVersion({ model: model.id, id: input.id, expectedVersion: version })
    await recordRevision(connection, model, input.id, locale, 'restoreRevision', nextVersion, restoredCandidate, input.context?.operationId)
    const reread = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale,
        ...(!input.includeShared ? { stage: 'draft' as const } : {}) })
      : await connection.getDocument({ model: model.id, id: input.id }).then(document => document ? { document } : null)
    if (!reread) throw new OperationError('DATABASE_OPERATION_ERROR', 'Restored content could not be read back.')
    const result = composeDocument(model, reread, nextVersion)
    await runAfterHooks(after, connection, model.id, 'update', {
      operation: 'update', model: model.id, id: input.id, ...(locale ? { locale } : {}), data: contentData(model, result),
    })
    return result
  }

  const recordActivity = (input: RecordActivityInput, connection?: DatabaseTransaction, queue?: AfterCommit[]): Promise<ActivityRecord> => runMutation(async db => {
    if (input.action === purgeAction || input.action.startsWith('business.') && !isBusinessActivity(input)) throw new OperationError('INVALID_OPERATION', 'This operation action is reserved.')
    if (!/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(input.action) || input.action.length > 160) throw new OperationError('INVALID_OPERATION', 'Activity action must be a namespaced identifier of at most 160 characters.')
    if (!input.resource.type.trim() || input.resource.type.length > 120 || !input.resource.id.trim() || input.resource.id.length > 240) throw new OperationError('INVALID_OPERATION', 'Activity resource type and ID must be non-empty and bounded.')
    if (input.resource.model !== undefined && (!input.resource.model.trim() || input.resource.model.length > 120)) throw new OperationError('INVALID_OPERATION', 'Activity resource model must be non-empty and bounded.')
    if (input.locale !== undefined) {
      if (!input.resource.model) throw new OperationError('INVALID_OPERATION', 'A locale-scoped activity record requires a resource model.')
      await resolveLocale(resolveModel(input.resource.model), input.locale, db)
    }
    const operationId = input.context?.operationId ?? createOperationId()
    const correlationId = input.context?.correlationId ?? operationId
    const source = input.context?.source ?? 'local-api'
    const actor = input.context?.actor ?? { type: 'unknown' as const, id: null }
    if (!['studio', 'local-api', 'system'].includes(source)) throw new OperationError('INVALID_OPERATION', 'Unknown activity source.')
    if (!['user', 'system', 'integration', 'unknown'].includes(actor.type)) throw new OperationError('INVALID_OPERATION', 'Unknown activity actor type.')
    const record = {
      id: createOperationRecordId(), operationId, correlationId, action: input.action,
      actorType: actor.type, actorId: actor.id ?? null, source,
      resourceType: input.resource.type, ...(input.resource.model ? { resourceModel: input.resource.model } : {}), resourceId: input.resource.id,
      ...(input.locale ? { locale: input.locale } : {}), ...(input.scope ? { scope: input.scope } : {}),
      ...(input.versionBefore !== undefined ? { versionBefore: input.versionBefore } : {}), ...(input.versionAfter !== undefined ? { versionAfter: input.versionAfter } : {}),
      changedFields: [...new Set(input.changedFields ?? [])].filter(path => !(input.redactFields ?? []).some(hidden => path === hidden || path.startsWith(`${hidden}.`))).sort(), changes: redactOperationChanges(input.changes ?? [], input.redactFields ?? []),
      revisionReferences: [], createdAt: new Date().toISOString(),
    } as const
    const identity = { operationId, action: input.action, resourceType: input.resource.type, ...(input.resource.model ? { resourceModel: input.resource.model } : {}), resourceId: input.resource.id, limit: 1, offset: 0 }
    const existing = await db.listOperationRecords(identity)
    if (existing.docs[0]) return activitySummary(existing.docs[0])
    await db.insertOperationRecord(record)
    const persisted = await db.listOperationRecords(identity)
    if (!persisted.docs[0]) throw new OperationError('DATABASE_OPERATION_ERROR', 'The activity operation record was not persisted.')
    return activitySummary(persisted.docs[0])
  }, connection, queue)

  const makeAPI = (connection?: DatabaseTransaction, after?: AfterCommit[]): LocalTransactionAPI => ({
    participate: operation => {
      if (!connection) throw new OperationError('INVALID_OPERATION', 'Participating work requires an active transaction handle.')
      return Promise.resolve().then(operation)
    },
    async hasRecordAccess(input) {
      try {
        await assertRecordAccess(input, connection)
        return true
      } catch (error) {
        if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED') return false
        throw error
      }
    },
    assertRecordAccess: input => assertRecordAccess(input, connection),
    previewImpact: input => previewImpact(input, connection),
    previewRevisionRestore: input => connection ? previewRevisionRestore(connection, input)
      : readDocuments((_tx, db) => previewRevisionRestore(db, input)),
    inspectDependencies: input => inspectDependencies(input, connection),
    inspectQuality: input => inspectQuality(input, connection),
    listTrash: input => listTrash(input, connection),
    purgeTrash: input => {
      if (connection && !connection.savepoint) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Permanent deletion requires a transactional savepoint.')
      return runMutation(db => purgeTrash(db, input), connection, after)
    },
    restoreTrash: input => runMutation(async db => {
      const model = resolveModel(input.model)
      await requireIntegrity(db).lockModelReferences(model.id, false)
      const restored = await restoreTrash(db, input)
      const snapshot = (await db.getLifecycleSnapshots({ model: model.id, ids: [input.id], includeTrash: true }))[0]
      await requireIntegrity(db).replaceReferences({ model: model.id, id: input.id,
        references: snapshot ? indexedReferences(model, snapshot, analyze).records : [] })
      if (restored && !model.publishing && db.outbox && model.contentPublic) {
        await enqueueChanges(db, model, input.id, new Map())
      }
      return restored
    }, connection, after),
    create: input => runTrackedMutation('content.create', input, (db, queue, tracked) => createInternal(db, queue, tracked), connection, after).then(document => decorateComputed(resolveModel(input.model), document, connection ?? requireDatabase().documents, 'draft', input.context)),
    createLocale: input => runTrackedMutation('content.createLocale', input, (db, queue, tracked) => createLocaleInternal(db, queue, tracked), connection, after).then(document => decorateComputed(resolveModel(input.model), document, connection ?? requireDatabase().documents, 'draft', input.context)),
    find: input => find(input, connection),
    findOne: input => find({ ...input, pagination: { limit: 1 } }, connection).then(result => result.results[0] ?? null),
    findById: input => findById(input, connection),
    update: input => runTrackedMutation(input.mode === 'autosave' ? 'content.autosave' : 'content.update', input, (db, queue, tracked) => updateInternal(db, queue, tracked), connection, after).then(document => decorateComputed(resolveModel(input.model), document, connection ?? requireDatabase().documents, 'draft', input.context)),
    delete: input => runTrackedMutation('content.delete', input, (db, queue, tracked) => deleteInternal(db, queue, tracked), connection, after),
    deleteLocale: input => runTrackedMutation('content.deleteLocale', input, (db, queue, tracked) => deleteLocaleInternal(db, queue, tracked), connection, after),
    count: input => count(input, connection),
    aggregate: input => aggregate(input, connection),
    get: input => getSingleton(input, connection),
    getSingletonIdentity: input => getSingletonIdentity(input, connection),
    getTranslationCounts: input => getTranslationCounts(input, connection),
    getTranslations: input => getTranslations(input, connection),
    getLocalization: input => getLocalization(input, connection),
    reviewTranslation: input => runMutation(db => reviewTranslation(db, input), connection, after),
    getLifecycleMetadata: input => getAuthorizedLifecycleMetadata(input, connection),
    publish: input => runTrackedMutation('content.publish', input, (db, queue, tracked) => publishInternal(db, queue, tracked), connection, after).then(document => decorateComputed(resolveModel(input.model), document, connection ?? requireDatabase().documents, 'draft', input.context)),
    publishAll: input => {
      if (connection && !connection.savepoint) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Publish all inside a transaction requires database savepoint support.')
      return runMutation((db, queue) => publishAllInternal(db, queue, input), connection, after)
    },
    unpublish: input => runTrackedMutation('content.unpublish', input, (db, queue, tracked) => unpublishInternal(db, queue, tracked), connection, after),
    discardDraft: input => runTrackedMutation('content.discardDraft', input, (db, queue, tracked) => discardInternal(db, queue, tracked), connection, after).then(document => decorateComputed(resolveModel(input.model), document, connection ?? requireDatabase().documents, 'draft', input.context)),
    findRevisions: input => findRevisions(input, connection),
    findRevision: input => findRevision(input, connection),
    getRevisionCheckpoint: input => getRevisionCheckpoint(input, connection),
    setRevisionCheckpoint: input => runMutation(db => setRevisionCheckpoint(db, input), connection, after),
    findActivity: input => findActivity(input, connection),
    recordActivity: input => recordActivity(input, connection, after),
    restoreRevision: input => runTrackedMutation('content.restoreRevision', input, (db, queue, tracked) => restoreInternal(db, queue, tracked), connection, after).then(document => decorateComputed(resolveModel(input.model), document, connection ?? requireDatabase().documents, 'draft', input.context)),
  })

  const withTransaction: RunLocalTransaction = callback => runTransaction(requireDatabase(), (connection, after) =>
    settleTransactionWork(makeAPI(connection, after), transaction => callback(transaction, connection)), services?.trace)
  const publicAPI: LocalAPI = Object.assign(makeAPI(), {
    transaction<T>(callback: (transaction: LocalTransactionAPI, database: DatabaseTransaction) => Promise<T>): Promise<T> {
      return withTransaction((transaction, database) => callback(transaction, database))
    },
    reindexReferences(input: { model: string; context: OperationContext }) {
      if (input.context.actor?.type !== 'system' && input.context.authorization?.superAdmin !== true) {
        throw new OperationError('RECORD_ACCESS_DENIED', 'Reference reindexing requires an explicitly authorized system or Super Admin actor.')
      }
      const model = resolveModel(input.model)
      return withTransaction(async (_transaction, db) => {
        const integrity = requireIntegrity(db)
        await integrity.lockModelReferences(model.id, true)
        await integrity.clearModelReferences(model.id)
        let after: string | undefined
        let documents = 0
        let references = 0
        while (true) {
          const ids = await integrity.pageIds({ model: model.id, ...(after ? { after } : {}), limit: 100, includeTrash: true })
          if (!ids.length) break
          const snapshots = await db.getLifecycleSnapshots({ model: model.id, ids, includeTrash: true })
          if (snapshots.length !== ids.length) throw new OperationError('DATABASE_OPERATION_ERROR',
            `Reference reindexing found a missing or unavailable document row in model "${model.id}"; no index changes were committed.`)
          const page = snapshots.map(snapshot => ({ snapshot, indexed: indexedReferences(model, snapshot, analyze) }))
          // Validate shared published edges in the source's live languages. Keep a single
          // shared index row and retain the conservative default for unlocalized sources.
          const checks = page.flatMap(({ snapshot, indexed }) => {
            const published = snapshot.locales.filter(variant => variant.published)
            return indexed.records.flatMap(record =>
              record.stage === 'published' && record.scope === 'shared' && published.length
                ? published.map(({ locale }) => ({ ...record, locale }))
                : [record])
          })
          await verifyReindexPage(db, schema, model, checks)
          for (const { snapshot, indexed } of page) {
            if (indexed.unsupported.length) throw new OperationError('DATABASE_OPERATION_ERROR',
              `Reference reindexing for model "${model.id}" found unsupported stored content at "${indexed.unsupported[0]}"; no index changes were committed.`)
            await integrity.replaceReferences({ model: model.id, id: snapshot.id, references: indexed.records })
            documents++
            references += indexed.records.length
          }
          if (ids.length < 100) break
          after = ids.at(-1)
        }
        await integrity.markReferenceIndexReady(model.id, referenceIndexFingerprint(model))
        return { model: model.id, documents, references }
      })
    },
  })

  async function find(input: FindInput, transaction?: DatabaseTransaction): Promise<FindResult> {
    const adapter = requireDatabase()
    const model = resolveModel(input.model)
    validateFindInput(model, input)
    validateTagFilter(input.tags, input.context)
    if (!transaction && adapter.readDocumentSnapshot) {
      return adapter.readDocumentSnapshot(connection => findInSnapshot(model, input, connection))
    }
    return findInSnapshot(model, input, transaction ?? adapter.documents)
  }

  function searchOptions(model: CompiledModel, input: FindInput) {
    if (input.search === undefined) return {}
    if (!model.adminSearch) throw new OperationError('SEARCH_UNAVAILABLE', 'Administrative search is disabled for this model.')
    if (input.allLocales && model.access?.read !== undefined)
      throw new OperationError('QUERY_VALIDATION_ERROR', 'Select a single locale for record-restricted search.')
    return { search: { query: input.search, fields: administrativeFields(model, schema.models, input.context), relevance: !input.sort?.length } }
  }

  async function readPredicate(model: CompiledModel, input: FindInput, connection: DatabaseOperations,
    locale: string | undefined, manifest?: Awaited<ReturnType<typeof previewPlan>>) {
    const auth = input.context?.authorization
    const human = input.context?.actor?.type === 'user'
    const targets = new Map<CompiledModel, { stage: 'draft' | 'published'; locale?: string; access?: DatabasePredicate | false;
      preview?: NonNullable<Parameters<DatabaseOperations['findDocuments']>[0]['preview']>; previewChain?: readonly string[] }>()
    function denied(): never {
      throw new OperationError('RECORD_ACCESS_DENIED', 'The reference filter requires read access to every model and field.')
    }
    const predicate = compileReadWhere(model, input.where, input.stage, (owner, field) => {
      if (input.allLocales) throw new OperationError('QUERY_VALIDATION_ERROR', 'Reference filters require a single locale.')
      const target = resolveModel(field.relationTo!)
      if (target.upload || target.singleton) denied()
      const stage = resolveStage(target, input.stage)
      if (manifest) previewAccess(target, schema.models, input.context)
      if (input.context?.actor && !auth) denied()
      if (auth && !auth.superAdmin) {
        const resource = 'model.' + permissionSegment(target.id)
        const has = (grant: string) => auth.permissions.includes(grant)
        if (!has('documents:read') || !has(resource + ':read') ||
          auth.models && auth.models !== '*' && !auth.models.includes(target.id) ||
          human && stage === 'published' && (!has('publication:publish') || !has(resource + ':publish')) ||
          !human && !auth.unrestrictedSecretFields && stage === 'draft' && !has('content:draft')) denied()
        if (!auth.unrestrictedSecretFields && !canQueryRecordField(owner, field.path, auth.permissions, true)) denied()
      }
      const visibility = targets.get(target) ?? { stage }
      targets.set(target, visibility)
      return { model: target, visibility }
    })
    // A grant to traverse an edge does not grant comparison of raw IDs on hidden targets.
    if (predicate && auth && !auth.superAdmin && !auth.unrestrictedSecretFields) {
      const checkFields = (owner: CompiledModel, node: DatabasePredicate, nested: boolean) => {
        if (node.kind === 'reference') return checkFields(resolveModel(node.target), node.predicates[0], true)
        if ('predicates' in node) {
          for (const child of node.predicates) checkFields(owner, child, nested)
          return
        }
        const path = node.path.join('.')
        if (fieldAtPath(owner.fields, path)?.type === 'relationship') denied()
        if (!nested || ['id', 'createdAt', 'updatedAt'].includes(path)) return
        if (!canQueryRecordField(owner, path, auth.permissions, false, human ? schema.models : undefined)) denied()
      }
      checkFields(model, predicate, false)
    }
    // Resolve each distinct target once, before SQL or cursor binding, even under NOT.
    for (const [target, visibility] of targets) {
      const code = target.localization === 'none' ? undefined : await resolveLocale(target, locale, connection)
      if (auth?.locales && auth.locales !== '*' && (!code || !auth.locales.includes(code))) denied()
      if (code) visibility.locale = code
      if (manifest) {
        visibility.preview = manifest.byModel.get(target.id) ?? []
        visibility.previewChain = manifest.chain(target, code)
      }
      const access = resolveRecordAccessRule(target.access?.read, recordAccessContext({ operation: 'read', model: target.id,
        context: input.context, locale: code, stage: visibility.stage }))
      if (access === false) visibility.access = false
      else if (access !== true) {
        checkPredicateInput(access)
        const compiled = compileWhere(target, access, visibility.stage)
        if (!compiled) denied()
        visibility.access = compiled
      }
    }
    return predicate
  }

  async function findInSnapshot(model: CompiledModel, input: FindInput, connection: DatabaseOperations,
    manifest?: Awaited<ReturnType<typeof previewPlan>>, budget = { remaining: 300 }): Promise<FindResult> {
    if (input.perspective !== undefined && !manifest) {
      manifest = await previewPlan(connection, schema.models, input, model)
      input = { ...input, stage: 'published' }
    }
    const locale = await resolveLocale(model, input.locale, connection)
    const plan = normalizePagination(input.pagination, contentOptions?.pagination)
    const { limit, offset } = plan
    const callerWhere = await readPredicate(model, input, connection, locale, manifest)
    const access = resolveRecordAccessRule(model.access?.read, recordAccessContext({ operation: 'read', model: model.id, context: input.context, locale, stage: input.stage }))
    if (access === false) return { results: [], pagination: pageMetadata(plan, 0, { total: 0, prev: false, next: false }) }
    const accessWhere = typeof access === 'boolean' ? undefined : compileWhere(model, access, input.stage)
    const where = combinePredicates(callerWhere, accessWhere)
    const sort = compileSort(model, input.sort)
    const stage = resolveStage(model, input.stage)
    const search = searchOptions(model, input)
    const output = measurementOutput(model, input.units)
    const binding = { operation: 'find', ...(manifest && { perspective: input.perspective, releaseVersion: manifest.version, chain: manifest.chain(model, locale) }), ...(input.units && { units: input.units }), model: model.id, schema: model.fields, locale, stage, sort, where, search,
      tags: input.tags, allLocales: input.allLocales, translation: input.translation, publication: input.publication,
      actor: input.context?.actor, authorization: input.context?.authorization }
    const result = await connection.findDocuments({ model: model.id, ...(manifest && { preview: manifest.byModel.get(model.id) ?? [], previewChain: manifest.chain(model, locale) }), ...search, ...await coveragePlan(model, where, connection),
      window: { plan, secret: contentOptions?.cursorSecret, binding }, ...(input.tags ? { tags: input.tags } : {}), ...(locale ? { locale } : {}), stage, ...(input.allLocales ? { allLocales: true } : {}), ...(input.publication ? { publication: input.publication } : {}), ...(input.translation ? { translation: input.translation } : {}), ...(where ? { where } : {}), sort, limit, offset })
    let docs = await Promise.all(result.records.map(record => {
      if (model.localization !== 'none' && !record.localeDocument && !input.allLocales && input.translation !== 'missing' && input.translation !== 'unpublished' && !includesMissingLocale(where)) throw new OperationError('DATABASE_OPERATION_ERROR', `Adapter returned a document without locale "${locale}".`)
      const document = composeDocument(model, record)
      return decorateComputed(model, document, connection, stage, input.context).then(computed => stage === 'published' ? publicDocument(model, computed) : computed)
    }))
    if (manifest && input.perspective?.depth) {
      const perspective = input.perspective
      await expandPreview(model, docs, input.perspective.depth, budget, async (id, ids, depth) => {
        const target = resolveModel(id)
        previewAccess(target, schema.models, input.context)
        const records: LocalDocument[] = []
        const size = Math.min(100, contentOptions?.pagination?.maxLimit ?? 100)
        for (let offset = 0; offset < ids.length; offset += size) {
          const nested = await findInSnapshot(target, {
            model: id, perspective: { ...perspective, depth }, stage: target.publishing ? 'published' : 'draft',
            ...(input.context && { context: input.context }), ...(target.localization !== 'none' && locale ? { locale } : {}),
            where: { id: { in: ids.slice(offset, offset + size) } }, pagination: { limit: size },
          }, connection, manifest, budget)
          records.push(...nested.results)
        }
        return records
      })
    }
    if (stage === 'draft' && model.publishing && docs.length) {
      const metadata = await getLifecycleMetadata({ model: model.id, ids: docs.map(document => document.id), ...(locale ? { locale } : {}) }, connection, result.records)
      const byId = new Map(metadata.map(item => [item.id, item]))
      docs = docs.map(document => applyLifecycleMetadata(document, byId.get(document.id)))
    }
    if (result.pagination === undefined && plan.mode === 'cursor') throw new OperationError('INVALID_CURSOR', 'This adapter does not support cursor navigation.')
    return { results: output ? docs.map(output) : docs, pagination: result.pagination ?? pageMetadata(plan, docs.length, {
      total: result.totalDocs, prev: result.totalDocs > offset - limit, next: offset + docs.length < result.totalDocs,
    }) }
  }

  async function findById(input: FindByIdInput & Pick<FindInput, 'perspective'>, transaction?: DatabaseTransaction): Promise<LocalDocument | null> {
    if (input.perspective !== undefined) {
      assertTypeId(input.id, 'doc')
      return (await find({ ...input, where: { id: { eq: input.id } }, pagination: { limit: 1 } }, transaction)).results[0] ?? null
    }
    const connection = transaction ?? requireDatabase().documents
    const model = resolveModel(input.model)
    assertTypeId(input.id, 'doc')
    const locale = await resolveLocale(model, input.locale, connection)
    const stage = resolveStage(model, input.stage)
    const access = resolveRecordAccessRule(model.access?.read, recordAccessContext({ operation: 'read', model: model.id, context: input.context, locale, stage }))
    if (access === false) return null
    let result: StoredDocumentResult | null
    if (model.access?.read !== undefined) {
      const byId = compileWhere(model, { id: { eq: input.id } }, stage)
      const accessWhere = typeof access === 'boolean' ? undefined : compileWhere(model, access, stage)
      const where = combinePredicates(byId, accessWhere)
      const matches = await connection.findDocuments({ model: model.id, ...(locale ? { locale } : {}), stage,
        ...(where ? { where } : {}), sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })
      result = matches.records[0] ?? null
    } else result = locale
      ? await connection.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage })
      : await connection.getDocument({ model: model.id, id: input.id, stage }).then(document => document ? { document } : null)
    if (!result || (model.localization !== 'none' && !result.localeDocument)) return null
    const document = await decorateComputed(model, composeDocument(model, result), transaction ?? requireDatabase().documents, stage, input.context)
    if (stage === 'published') return publicDocument(model, document)
    if (!model.publishing) return document
    const metadata = await getLifecycleMetadata({ model: model.id, ids: [document.id], ...(locale ? { locale } : {}) }, transaction, [result])
    return applyLifecycleMetadata(document, metadata[0])
  }

  async function count(input: Omit<FindInput, 'sort' | 'pagination'>, transaction?: DatabaseTransaction): Promise<number> {
    if (input.perspective !== undefined) {
      const page = await find({ ...input, pagination: { mode: 'page', limit: 1, total: true } }, transaction)
      if (!page.pagination || !('total' in page.pagination) || !page.pagination.total) throw new OperationError('INVALID_PAGINATION', 'Release counts require exact totals.')
      return page.pagination.total.items
    }
    if (!transaction && input.where) {
      const adapter = requireDatabase()
      checkPredicateInput(input.where)
      const fields = predicateFields(input.where, resolveModel(input.model).fields.some(field => field.name === 'not'))
      if (adapter.readDocumentSnapshot && [...fields].some(([key, value]) => key === '$translation' && coverageCondition(fieldRecord(value).eq))) return adapter.readDocumentSnapshot(db => count(input, db))
    }
    return measureDocuments(input, transaction ?? requireDatabase().documents)
  }

  async function aggregate(input: AggregateInput, transaction?: DatabaseTransaction): Promise<AggregateResult> {
    const adapter = requireDatabase()
    const measure = compileMeasure(resolveModel(input.model), input)
    if (!transaction && adapter.readDocumentSnapshot)
      return adapter.readDocumentSnapshot(db => measureDocuments(input, db, measure))
    return measureDocuments(input, transaction ?? adapter.documents, measure)
  }

  function measureDocuments(input: FindInput, connection: DatabaseOperations): Promise<number>
  function measureDocuments(input: FindInput, connection: DatabaseOperations, measure: ReturnType<typeof compileMeasure>): Promise<AggregateResult>
  async function measureDocuments(input: FindInput, connection: DatabaseOperations, measure?: ReturnType<typeof compileMeasure>): Promise<AggregateResult> {
    const model = resolveModel(input.model)
    validateFindInput(model, input)
    validateTagFilter(input.tags, input.context)
    const manifest = input.perspective === undefined ? undefined : await previewPlan(connection, schema.models, input, model)
    if (manifest) input = { ...input, stage: 'published' }
    const locale = await resolveLocale(model, input.locale, connection)
    const callerWhere = await readPredicate(model, input, connection, locale, manifest)
    const access = resolveRecordAccessRule(model.access?.read, recordAccessContext({ operation: 'read', model: model.id, context: input.context, locale, stage: input.stage }))
    if (access === false) {
      if (measure?.dimension) return []
      return !measure || measure.aggregate === 'count' || measure.aggregate === 'countDistinct' ? 0 : null
    }
    let measurePlan = measure
    const dimension = measurePlan?.dimension
    const reference = dimension?.reference
    if (reference && dimension && measurePlan) {
      const field = model.fields.find(item => item.name === dimension.name)
      if (!field || field.type !== 'relationship') throw new OperationError('QUERY_VALIDATION_ERROR', 'The requested reference dimension is unavailable.')
      const dimensionWhere = { [field.name]: field.hasMany
        ? { some: { id: { isNull: false } } }
        : { id: { isNull: false } } }
      const visibility = await readPredicate(model, { ...input, where: dimensionWhere }, connection, locale, manifest)
      if (!visibility || visibility.kind !== 'reference' || visibility.target !== reference.target)
        throw new OperationError('QUERY_VALIDATION_ERROR', 'The requested reference dimension is unavailable.')
      measurePlan = { ...measurePlan, dimension: { ...dimension,
        reference: { ...reference, visibility: visibility.visibility } } }
    }
    const accessWhere = typeof access === 'boolean' ? undefined : compileWhere(model, access, input.stage)
    const where = combinePredicates(callerWhere, accessWhere)
    const stage = resolveStage(model, input.stage)
    const result = await connection.findDocuments({ model: model.id, ...(measurePlan && { measure: measurePlan }),
      ...(manifest && { preview: manifest.byModel.get(model.id) ?? [], previewChain: manifest.chain(model, locale) }), ...await coveragePlan(model, where, connection), ...searchOptions(model, input), ...(input.tags ? { tags: input.tags } : {}), ...(locale ? { locale } : {}), stage, ...(input.allLocales ? { allLocales: true } : {}), ...(input.publication ? { publication: input.publication } : {}), ...(input.translation ? { translation: input.translation } : {}), ...(where ? { where } : {}), sort: [], limit: 0, offset: 0 })
    if (!measurePlan) return result.totalDocs
    if (result.measure === undefined) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Document aggregation is unavailable.')
    return result.measure
  }

  async function getSingleton(input: Pick<FindInput, 'perspective'> & { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }, transaction?: DatabaseTransaction): Promise<LocalDocument | null> {
    const connection = transaction ?? requireDatabase().documents
    const model = resolveModel(input.model)
    if (!model.singleton) throw new OperationError('INVALID_OPERATION', `Model "${model.id}" is not a singleton.`)
    if (input.perspective !== undefined) return (await find({ ...input, pagination: { limit: 1 } }, transaction)).results[0] ?? null
    const locale = await resolveLocale(model, input.locale, connection)
    const stage = resolveStage(model, input.stage)
    const access = resolveRecordAccessRule(model.access?.read, recordAccessContext({ operation: 'read', model: model.id, context: input.context, locale, stage }))
    if (access === false) return null
    const singletonWhere = typeof access !== 'boolean' ? compileWhere(model, access, stage) : undefined
    const result = model.access?.read !== undefined
      ? (await connection.findDocuments({ model: model.id, ...(locale ? { locale } : {}), stage,
          ...(singletonWhere ? { where: singletonWhere } : {}),
          sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: 1, offset: 0 })).records[0] ?? null
      : await connection.getSingleton({ model: model.id, ...(locale ? { locale } : {}), stage })
    if (!result || (model.localization !== 'none' && !result.localeDocument)) return null
    const document = await decorateComputed(model, composeDocument(model, result), transaction ?? requireDatabase().documents, stage, input.context)
    if (stage === 'published') return publicDocument(model, document)
    if (!model.publishing) return document
    const metadata = await getLifecycleMetadata({ model: model.id, ids: [document.id], ...(locale ? { locale } : {}) }, transaction, [result])
    return applyLifecycleMetadata(document, metadata[0])
  }

  async function getSingletonIdentity(input: { readonly model: string; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }, transaction?: DatabaseTransaction): Promise<{ readonly id: string; readonly version?: number } | null> {
    const model = resolveModel(input.model)
    if (!model.singleton) throw new OperationError('INVALID_OPERATION', `Model "${model.id}" is not a singleton.`)
    if (model.access?.read === undefined && model.localization !== 'none' && resolveStage(model, input.stage) === 'draft') {
      const connection = transaction ?? requireDatabase().documents
      const parent = (await connection.getSingleton({ model: model.id, stage: 'draft' }))?.document
      return parent ? { id: parent.id, ...(parent.version === undefined ? {} : { version: parent.version }) } : null
    }
    // Resolve only the identity through a readable translation. Never substitute its content for a missing locale.
    const locales = model.localization === 'none' ? [undefined] : await modelLocales(model, transaction)
    for (const locale of locales) {
      const document = await getSingleton({ ...input, ...(locale ? { locale } : {}) }, transaction)
      if (document) return { id: document.id, ...(document.version === undefined ? {} : { version: document.version }) }
    }
    return null
  }

  async function reviewEvidence(connection: DatabaseOperations, model: string, ids: readonly string[], source: string, locale?: string) {
    const reviews = new Map<string, { baseline: string; previousRevision?: string }>()
    const { docs } = await connection.listOperationRecords({
      resourceType: 'translation-review', resourceModel: model, action: 'translation.review',
      latestTranslationReviews: { ids, source }, ...(locale ? { locale } : {}), limit: 100, offset: 0,
    })
    for (const record of docs) for (const value of record.changes) {
      const metadata = fieldRecord(value)
      if (metadata.sourceLocale !== source || typeof metadata.targetId !== 'string' || typeof metadata.baseline !== 'string') continue
      const key = JSON.stringify([metadata.targetId, metadata.field ?? record.changedFields[0]])
      if (!reviews.has(key)) reviews.set(key, { baseline: metadata.baseline, ...(typeof metadata.revision === 'string' ? { previousRevision: metadata.revision } : {}) })
    }
    return reviews
  }

  function fieldReviewStates(fields: readonly CompiledField[], id: string, values: unknown, baselines: ReadonlyMap<string, string | undefined>,
    reviews: Awaited<ReturnType<typeof reviewEvidence>>) {
    const result: Record<string, TranslationReviewState> = {}
    for (const field of fields) {
      if (!meaningful(field, fieldValue(values, field.path))) continue
      const baseline = baselines.get(field.path)
      const reviewed = reviews.get(JSON.stringify([id, field.path]))
      result[field.path] = {
        status: !baseline ? 'source-unavailable' : !reviewed ? 'not-reviewed' : baseline === reviewed.baseline ? 'up-to-date' : 'review-needed',
        ...(baseline ? { baseline } : {}),
        ...(reviewed?.previousRevision ? { previousRevision: reviewed.previousRevision } : {}),
      }
    }
    return result
  }

  async function getTranslationCounts(input: { readonly reviewLocale?: string; readonly model: string; readonly ids: readonly string[]; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }, transaction?: DatabaseTransaction): Promise<readonly TranslationCounts[]> {
    const connection = transaction ?? requireDatabase().documents
    const model = resolveModel(input.model)
    if (model.localization === 'none') throw new OperationError('INVALID_OPERATION', `Model "${model.id}" does not support translations.`)
    const ids = [...new Set(input.ids)]
    for (const id of ids) assertTypeId(id, 'doc')
    const stage = resolveStage(model, input.stage)
    if (model.access?.read !== undefined) {
      return Promise.all(ids.map(async id => ({ id, available: (await readableLocaleCodes(connection, model, id, input.context, stage)).size })))
    }
    const stored = await connection.getTranslationCounts({ model: model.id, ids, stage })
    const byId = new Map(stored.map(summary => [summary.id, summary.count]))
    const summaries = ids.map(id => ({ id, available: byId.get(id) ?? 0 }))
    const source = schema.translationDrift?.sourceLocale
    const target = input.reviewLocale
    if (!ids.length || !source || !target || source === target || !model.publishing || stage !== 'draft') return summaries
    const locales = await modelLocales(model, connection)
    if (!locales.includes(source) || !locales.includes(target)) return summaries
    const page = await coveragePage(connection, model, ids, source, [target])
    return summaries.map(summary => ({ ...summary, coverage: page.get(target)!.get(summary.id)! }))
  }

  async function coveragePage(connection: DatabaseOperations, model: CompiledModel, ids: readonly string[], source: string, targets: readonly string[]) {
    const fields = localizedFields(model.fields, true)
    const page = async (locale: string) => {
      const result = await connection.findDocuments({ model: model.id, locale, stage: 'draft', allLocales: true,
        where: compileWhere(model, { id: { in: ids } }, 'draft')!, sort: [], limit: ids.length, offset: 0 })
      return new Map(result.records.map(record => [record.document.id, record]))
    }
    const originals = await page(source)
    const baselines = new Map([...originals].map(([id, record]) => [id, new Map(fields.map(field =>
      [field.path, sourceBaseline(field, fieldValue(record.localeDocument?.data, field.path))]))]))
    const reviews = await reviewEvidence(connection, model.id, ids, source, targets.length === 1 ? targets[0] : undefined)
    const result = new Map<string, Map<string, ReturnType<typeof translationCoverage>>>()
    for (const target of targets) {
      const rows = new Map<string, ReturnType<typeof translationCoverage>>()
      for (const [id, record] of await page(target)) {
        const original = baselines.get(id)
        if (!original) continue
        const stored = record.localeDocument
        const states = stored ? fieldReviewStates(fields, stored.id, stored.data, original, reviews) : {}
        const values = overlayFields(record.document.data, stored?.data ?? {}, model.fields)
        rows.set(id, translationCoverage(model.fields, values, original, states))
      }
      result.set(target, rows)
    }
    return result
  }

  // Keep the existing field semantics and fingerprints in one place. Only matching IDs
  // cross batch boundaries. The SQL planner combines them with the original boolean tree.
  async function coveragePlan(model: CompiledModel, where: ReturnType<typeof compileWhere>, connection: DatabaseOperations) {
    const requested = new Map<string, NonNullable<ReturnType<typeof coverageCondition>>>()
    function inspect(node: typeof where) {
      if (!node || node.kind === 'reference') return
      if ('predicates' in node) return node.predicates.forEach(inspect)
      if (node.path[0] !== '$translation' || typeof node.value !== 'string') return
      const condition = coverageCondition(node.value)
      if (condition) requested.set(node.value, condition)
    }
    inspect(where)
    if (!requested.size) return {}
    const source = schema.translationDrift?.sourceLocale
    const targets = [...new Set([...requested.values()].map(item => item.locale))]
    if (!source || model.access?.read !== undefined || !connection.integrity || targets.length > 12)
      throw new OperationError('QUERY_VALIDATION_ERROR', 'Coverage requires an unrestricted localized draft model, a review source and up to 12 target locales.')
    const locales = await modelLocales(model, connection)
    if (!locales.includes(source) || targets.some(code => code === source || !locales.includes(code)))
      throw new OperationError('INVALID_LOCALIZATION', 'Choose available translation targets distinct from the review source.')
    const coverageMatches = new Map<string, string[]>([...requested.keys()].map(key => [key, []]))
    let after: string | undefined
    let retained = 0
    const limit = 250
    for (;;) {
      const ids = await connection.integrity.pageIds({ model: model.id, limit, ...(after ? { after } : {}) })
      if (!ids.length) break
      const page = await coveragePage(connection, model, ids, source, targets)
      for (const [key, { state, locale }] of requested) {
        const matches = coverageMatches.get(key)!
        for (const [id, c] of page.get(locale)!) {
          const match = state === 'missing' ? !c.translated
            : state === 'partial' ? c.translated > 0 && c.translated < c.applicable
            : state === 'complete' ? c.applicable > 0 && c.applicable === c.translated
            : state === 'outdated' ? c.outdated > 0
            : state === 'pending' ? c.outdated + c.unreviewed > 0
            : c.applicable > 0 && c.reviewed === c.applicable
          if (!match) continue
          if (++retained > 100000) throw new OperationError('QUERY_VALIDATION_ERROR', 'Too many translation matches for one query. Select fewer target states.')
          matches.push(id)
        }
      }
      if (ids.length < limit) break
      after = ids.at(-1)
    }
    return { coverageMatches }
  }

  async function getLocalization(input: { model: string; id: string; stage?: 'draft' | 'published'; includeReviews?: boolean; context?: OperationContext }, transaction?: DatabaseTransaction): Promise<LocalizationWorkspace | null> {
    const model = resolveModel(input.model)
    const connection = transaction ?? requireDatabase().documents
    assertTypeId(input.id, 'doc')
    if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', 'This model does not use localization.')
    const stage = resolveStage(model, input.stage)
    const identity = { model: model.id, id: input.id }
    const readableLocales = model.access?.read === undefined ? undefined
      : await readableLocaleCodes(connection, model, input.id, input.context, stage)
    if (readableLocales && !readableLocales.size) return null
    let snapshot: LifecycleDocumentSnapshot | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = (await connection.getLifecycleSnapshots({ model: model.id, ids: [input.id] }))[0]
      if (!current) return null
      if (stage === 'published' || !model.publishing || (await connection.getDocument(identity))?.version === current.working?.version) {
        snapshot = current
        break
      }
    }
    if (!snapshot) throw new OperationError('CONCURRENCY_CONFLICT', 'The document changed while translations were being loaded. Retry the request.')
    let localeCodes = await modelLocales(model, connection)
    if (readableLocales) {
      // Offer an empty translation only when its locale is readable without a record predicate.
      // An inaccessible variant must never appear as an editable missing translation.
      const existing = new Set(snapshot.locales.map(item => item.locale))
      localeCodes = localeCodes.filter(locale => readableLocales.has(locale) || !existing.has(locale) &&
        resolveRecordAccessRule(model.access?.read, recordAccessContext({
          operation: 'read', model: model.id, context: input.context, locale, stage,
        })) === true)
      snapshot = { ...snapshot, locales: snapshot.locales.filter(item => readableLocales.has(item.locale)) }
    }
    const hasPublishedLocale = snapshot.locales.some(item => item.published && localeCodes.includes(item.locale))
    const parent = stage === 'published' ? (hasPublishedLocale ? snapshot.published : undefined) : snapshot.working
    if (stage === 'published' && !parent) return null
    const configuredSourceLocale = schema.translationDrift?.sourceLocale
    const sourceLocale = stage === 'draft' && model.publishing && input.includeReviews !== false && configuredSourceLocale && localeCodes.includes(configuredSourceLocale)
      ? configuredSourceLocale : undefined
    const fields = sourceLocale ? localizedFields(model.fields, true) : []
    const reviews = sourceLocale && fields.length && snapshot.locales.some(item => item.working && item.locale !== sourceLocale)
      ? await reviewEvidence(connection, model.id, [input.id], sourceLocale) : new Map()
    const source = snapshot.locales.find(item => item.locale === sourceLocale)?.working
    const baselines = new Map(fields.map(field => [field.path, sourceBaseline(field, fieldValue(source?.data, field.path))]))
    const sharedValues = parent ? await computedScope(model, parent.data, undefined, stage, connection, 'document') : null
    const hasSharedChanges = Boolean(snapshot.working && (!snapshot.published || !equalContent(snapshot.working.data, snapshot.published.data)))
    const structural = stage === 'draft' && model.publishing
      ? await hierarchyChanges(model, connection, [input.id], localeCodes)
      : new Map<string, Set<string>>()
    return {
      id: input.id,
      ...(stage === 'draft' && snapshot.working?.version !== undefined ? { version: snapshot.working.version } : {}),
      shared: sharedValues,
      hasSharedChanges: stage === 'draft' && hasSharedChanges,
      ...(sourceLocale ? { sourceLocale } : {}),
      locales: await Promise.all(localeCodes.map(async locale => {
        const item = snapshot.locales.find(variant => variant.locale === locale)
        const stored = stage === 'published' ? item?.published : item?.working
        const values = stored ? projectFieldScope(model.fields, await computedScope(model, overlayFields(parent?.data ?? {}, stored.data, model.fields), locale, stage, connection, 'localized'), 'localized') : null
        const started = Boolean(values && hasLocalizedContent(model.fields, values))
        const readiness = localizationReadiness(model.fields, overlayFields(parent?.data ?? {}, values ?? {}, model.fields), {
          documentId: input.id, locale, scope: 'localized', richText, validateCustomField,
        })
        const modified = item?.working && item.published && !equalContent(item.working.data, item.published.data)
        const hasHierarchyChanges = structural.get(locale)?.has(input.id) ?? false
        const status = !stored ? 'missing' : stage === 'published' ? 'published' : !model.publishing || !item?.published ? 'draft' : modified || hasSharedChanges || hasHierarchyChanges ? 'modified' : 'published'
        const fieldReviews = sourceLocale && locale !== sourceLocale && stored
          ? fieldReviewStates(fields, stored.id, values, baselines, reviews) : {}
        return { locale, values, started, status, published: Boolean(item?.published),
          ...(input.includeReviews === false ? {} : { coverage: translationCoverage(model.fields,
            overlayFields(parent?.data ?? {}, values ?? {}, model.fields), baselines, fieldReviews) }),
          ...(hasHierarchyChanges ? { hasHierarchyChanges } : {}),
          ...(stage === 'draft' ? { hasLocalizedChanges: Boolean(item?.working && (!item.published || modified)) } : {}),
          ...readiness,
          ...(Object.keys(fieldReviews).length ? { reviews: fieldReviews } : {}) }
      })),
    }
  }

  async function reviewTranslation(db: DatabaseTransaction, input: TranslationReviewInput): Promise<void> {
    const model = requirePublishing(input.model)
    requireLifecycleAction(model, 'update')
    const sourceLocale = schema.translationDrift?.sourceLocale
    if (!sourceLocale || model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', 'Translation Drift is disabled for this model.')
    assertTypeId(input.id, 'doc')
    const locale = (await resolveLocale(model, input.locale, db))!
    if (!(await modelLocales(model, db)).includes(sourceLocale)) throw new OperationError('INVALID_LOCALIZATION', `Register and select Translation Drift source locale "${sourceLocale}" for model "${model.id}" before reviewing translations.`)
    const requested = [input, ...(input.additional ?? [])]
    if (requested.length > 100 || new Set(requested.map(item => item.field)).size !== requested.length ||
      !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 || requested.some(item => !/^[a-f0-9]{64}$/.test(item.baseline))) {
      throw new OperationError('INVALID_OPERATION', 'Review requires a version and source baselines for up to 100 distinct fields.')
    }
    const available = localizedFields(model.fields, true)
    const selected = requested.map(item => {
      const field = available.find(candidate => candidate.path === item.field)
      if (!field || locale === sourceLocale) throw new OperationError('INVALID_OPERATION', 'Select a reviewable localized field and a different target locale.')
      return { field, baseline: item.baseline }
    })
    const version = await lockVersion(db, model.id, input.id, input.expectedVersion)
    const identity = { model: model.id, id: input.id, ...(input.context ? { context: input.context } : {}) }
    await assertRecordAccess({ ...identity, operation: 'read', locale: sourceLocale }, db)
    await assertRecordAccess({ ...identity, operation: 'read', locale }, db)
    await assertRecordAccess({ ...identity, operation: 'update', locale }, db)
    const source = await db.getDocumentWithLocale({ model: model.id, id: input.id, locale: sourceLocale, stage: 'draft' })
    const target = await db.getDocumentWithLocale({ model: model.id, id: input.id, locale, stage: 'draft' })
    const revision = (await db.listRevisions({ model: model.id, id: input.id, locale: sourceLocale, includeSnapshot: true, limit: 1, offset: 0 })).docs[0]
    const changes = selected.map(({ field, baseline }) => {
      if (sourceBaseline(field, fieldValue(source?.localeDocument?.data, field.path)) !== baseline) {
        throw new OperationError('CONCURRENCY_CONFLICT', 'The source value changed. Open the latest source and review it again.')
      }
      if (!target?.localeDocument || !meaningful(field, fieldValue(target.localeDocument.data, field.path))) {
        throw new OperationError('INVALID_OPERATION', 'Save the target translation before marking it reviewed.')
      }
      const reference = revision && sourceBaseline(field, fieldValue(revision.snapshot, field.path)) === baseline ? revision.id : undefined
      return { field: field.path, sourceLocale, targetId: target.localeDocument.id, baseline, ...(reference ? { revision: reference } : {}) }
    })
    await recordActivity({
      action: 'translation.review', resource: { type: 'translation-review', model: model.id, id: input.id },
      locale, scope: 'localized', versionBefore: version, versionAfter: version, changedFields: changes.map(change => change.field), changes,
      ...(input.context ? { context: input.context } : {}),
    }, db, [])
  }

  async function getTranslations(input: { readonly model: string; readonly id: string; readonly includeLifecycle?: boolean; readonly stage?: 'draft' | 'published'; readonly context?: OperationContext }, transaction?: DatabaseTransaction): Promise<TranslationDetails | null> {
    const connection = transaction ?? requireDatabase().documents
    const model = resolveModel(input.model)
    assertTypeId(input.id, 'doc')
    const stage = resolveStage(model, input.stage)
    if (model.localization === 'none') throw new OperationError('INVALID_OPERATION', `Model "${model.id}" does not support translations.`)
    const readable = model.access?.read === undefined ? undefined : await readableLocaleCodes(connection, model, input.id, input.context, stage)
    if (readable && !readable.size) return null
    if (!readable && !await connection.getDocument({ model: model.id, id: input.id, stage })) return null
    const details = await connection.getTranslations({ model: model.id, id: input.id, stage })
    const lifecycle = input.includeLifecycle !== false && stage === 'draft' && model.publishing ? (await getLifecycleMetadata({ model: model.id, ids: [input.id] }, transaction))[0] : undefined
    return { id: details.id, translations: readable ? details.locales.filter(item => readable.has(item.locale)) : details.locales,
      ...(lifecycle ? { lifecycle: readable ? { ...lifecycle, locales: lifecycle.locales.filter(item => readable.has(item.locale)) } : lifecycle } : {}) }
  }

  async function validatePublicationCandidate(model: CompiledModel, id: string, locale: string | undefined,
    candidateData: Readonly<Record<string, JsonValue>>, localized: Readonly<Record<string, JsonValue>>,
    publishedShared: Readonly<Record<string, JsonValue>>, snapshot: LifecycleDocumentSnapshot | undefined, locales: readonly string[], runtime = validationRuntime(),
    translations?: import('../../../modules/content/publication/release-graph.js').ValidatedReleaseScope['translations']): Promise<void> {
    if (locale && model.publicationCompleteness) {
      const issues = localizationReadiness(model.fields, candidateData, { documentId: id, scope: 'shared', richText, validateCustomField }).issues
      issues.push(...localizationReadiness(model.fields, candidateData, { documentId: id, locale, scope: 'localized', richText, validateCustomField }).issues)
      for (const other of locales) {
        if (other === locale) continue
        const variant = snapshot?.locales.find(item => item.locale === other)
        const selected = translations?.get(other)
        const workingValues = selected ? selected.snapshot.intent === 'publish' ? selected.snapshot.values : {}
          : (translations ? variant?.published : variant?.working)?.data ?? {}
        if (model.publicationCompleteness === 'started-locales' && !variant?.published && !hasLocalizedContent(model.fields, workingValues)) continue
        const combined = overlayFields(publishedShared, workingValues, model.fields)
        issues.push(...localizationReadiness(model.fields, combined, { documentId: id, locale: other, scope: 'localized', richText, validateCustomField }).issues)
      }
      if (!hasLocalizedContent(model.fields, localized) && localizedFields(model.fields).length) {
        const first = localizedFields(model.fields)[0]!
        if (!issues.some(issue => issue.locale === locale)) issues.push({
          documentId: id, field: first.path, locale, scope: 'localized', code: 'REQUIRED_FIELD', message: 'Enter localized content before publishing this language.',
        })
      }
      if (issues.length) throw new OperationError('PUBLICATION_VALIDATION_ERROR', 'Resolve the publication validation issues.', { issues })
    }
    await validatePublication(model, candidateData, richText, validateCustomField, id, locale, model.publicationCompleteness !== undefined, runtime)
  }

  async function previewPublication(db: DatabaseOperations, model: CompiledModel, snapshot: LifecycleDocumentSnapshot, selectedLocale: string | undefined,
    mode: 'selected' | 'all', sharedChanged: boolean, locales: readonly LifecycleLocaleMetadata[], requestedShared?: boolean): Promise<readonly import("../errors.js").FieldIssue[]> {
    if (!snapshot.working) return []
    const working = snapshot.working.data
    const previouslyPublished = locales.filter(variant => variant.published)
    const includeShared = model.localization === 'none' || previouslyPublished.length === 0 || (mode === 'all' ? sharedChanged : requestedShared ?? sharedChanged)
    const shared = includeShared ? working : snapshot.published?.data ?? working
    const selected: (string | undefined)[] = model.localization === 'none' ? [undefined] : mode === 'selected'
      ? locales.filter(item => item.locale === selectedLocale && item.working).map(item => item.locale)
      : locales.filter(item => item.working && (!item.published || item.hasLocalizedChanges || item.hasHierarchyChanges)).map(item => item.locale)
    const sharedOnly = mode === 'all' && sharedChanged && selected.length === 0
    if (sharedOnly) {
      const first = previouslyPublished.find(variant => variant.working)
      if (first) selected.push(first.locale)
    }
    const issues: import("../errors.js").FieldIssue[] = []
    const registered = new Set(locales.map(item => item.locale))
    if (includeShared && snapshot.locales.some(variant => variant.published && !registered.has(variant.locale))) {
      issues.push({ documentId: snapshot.id, scope: 'shared', field: '', code: 'REFERENCE_UNSUPPORTED',
        reason: 'PUBLISHED_LOCALE_UNCONFIGURED', message: 'A published locale affected by shared content is no longer configured.' })
    }
    const collect = async (check: () => Promise<void>, locale?: string) => {
      try { await check() }
      catch (error) {
        if (!(error instanceof OperationError) || error.code !== 'PUBLICATION_VALIDATION_ERROR') throw error
        issues.push(...(error.issues?.length ? error.issues : [{
          documentId: snapshot.id, field: '', scope: locale ? 'localized' as const : 'shared' as const,
          ...(locale ? { locale } : {}), code: 'INVALID_FIELD' as const, reason: 'SAVED_CONTENT_INVALID' as const, message: 'The saved content did not pass publication validation.',
        }]))
      }
    }
    const selfPublished = new Set(selected.map(locale => locale ?? ''))
    const checkReferences = async (localized: Readonly<Record<string, JsonValue>>, locale?: string) => {
      for (const scope of ['shared', 'localized'] as const) {
        issues.push(...await referenceIssues(db, schema, model, snapshot.id, analyze(model, scope === 'shared' ? shared : localized), {
          stage: 'published', scope, selfPublished, ...(locale ? { locale } : {}),
        }))
      }
    }
    for (const locale of selected) {
      const variant = snapshot.locales.find(item => item.locale === locale)
      const localized = (sharedOnly ? variant?.published : variant?.working)?.data ?? {}
      const values = overlayFields(shared, localized, model.fields)
      await collect(() => validatePublicationCandidate(model, snapshot.id, locale, values, localized, shared, snapshot,
        locales.map(item => item.locale)), locale)
      await checkReferences(localized, locale)
    }
    if (selected.length && includeShared) for (const variant of previouslyPublished) {
      if (selected.includes(variant.locale)) continue
      const localized = snapshot.locales.find(item => item.locale === variant.locale)?.published?.data ?? {}
      const values = overlayFields(shared, localized, model.fields)
      await collect(() => validatePublication(model, values, richText, validateCustomField, snapshot.id, variant.locale, model.publicationCompleteness !== undefined, validationRuntime()), variant.locale)
      await checkReferences(localized, variant.locale)
    }
    return uniqueIssues(issues)
  }

  function lifecycleLocales(model: CompiledModel, snapshot: LifecycleDocumentSnapshot, hasSharedChanges: boolean, localeCodes: readonly string[],
    structural?: ReadonlyMap<string, ReadonlySet<string>>): LifecycleLocaleMetadata[] {
    return model.localization === 'none' ? [] : localeCodes.map(localeCode => {
      const working = snapshot.locales.find(item => item.locale === localeCode)?.working
      const published = snapshot.locales.find(item => item.locale === localeCode)?.published
      const hasLocalizedChanges = Boolean(working && (!published || !equalContent(working.data, published.data)))
      const isPublished = Boolean(published)
      const exists = Boolean(working || published)
      const hasHierarchyChanges = structural?.get(localeCode)?.has(snapshot.id) ?? false
      const status = !exists ? 'missing' : !isPublished ? 'draft' : hasLocalizedChanges || hasSharedChanges || hasHierarchyChanges ? 'modified' : 'published'
      return {
        locale: localeCode,
        ...(working ? { localeId: working.id } : {}),
        working: Boolean(working),
        published: isPublished,
        status,
        ...(published?.publishedAt ? { publishedAt: published.publishedAt } : {}),
        hasLocalizedChanges,
        hasSharedChanges: isPublished && hasSharedChanges,
        ...(hasHierarchyChanges ? { hasHierarchyChanges } : {}),
      }
    })
  }

  async function getLifecycleMetadata(input: { readonly model: string; readonly ids: readonly string[]; readonly locale?: string; readonly publicationPreview?: 'selected' | 'all'; readonly includeShared?: boolean }, transaction?: DatabaseOperations, selectedWorking?: readonly StoredDocumentResult[]): Promise<readonly LifecycleMetadata[]> {
    const connection = transaction ?? requireDatabase().documents
    const model = requirePublishing(input.model)
    const requestedLocale = selectedWorking || input.locale === undefined ? input.locale : await resolveLocale(model, input.locale, connection)
    const projectState = model.localization === 'none' ? undefined : await projectLocalization(connection)
    const localeCodes = projectState ? effectiveModelLocales(model, projectState) : []
    const selectedLocale = requestedLocale ?? (projectState?.defaultLocale && localeCodes.includes(projectState.defaultLocale)
      ? projectState.defaultLocale : undefined)
    if (input.publicationPreview === 'selected' && model.localization !== 'none' && !selectedLocale) {
      throw new OperationError('INVALID_LOCALIZATION', `Choose an explicit locale available for model "${model.id}".`, { errorReason: 'localeRequired' })
    }
    const ids = [...new Set(input.ids)]
    for (const id of ids) assertTypeId(id, 'doc')
    if (ids.length === 0) return []
    const snapshots = await connection.getLifecycleSnapshots({ model: model.id, ids,
      ...(selectedWorking ? { selectedWorking } : {}), ...(requestedLocale ? { locale: requestedLocale } : {}) })
    const structural = await hierarchyChanges(model, connection, ids, localeCodes)
    const result: LifecycleMetadata[] = []
    for (const snapshot of snapshots) {
      const hasSharedChanges = Boolean(snapshot.working && (!snapshot.published || !equalContent(snapshot.working.data, snapshot.published.data)))
      const locales = lifecycleLocales(model, snapshot, hasSharedChanges, localeCodes, structural)
      const selected = selectedLocale ? locales.find(item => item.locale === selectedLocale) : undefined
      const documentStatus = !snapshot.working ? 'missing' : !snapshot.published ? 'draft' : hasSharedChanges || structural.get('')?.has(snapshot.id) ? 'modified' : 'published'
      const publishedAt = model.localization === 'none' ? snapshot.published?.publishedAt : selected?.publishedAt
      result.push({
        id: snapshot.id,
        version: snapshot.working?.version ?? 1,
        status: model.localization === 'none' ? documentStatus : selected?.status ?? 'missing',
        ...(publishedAt ? { publishedAt } : {}),
        hasLocalizedChanges: model.localization !== 'none' && (selected?.hasLocalizedChanges ?? false),
        hasSharedChanges: model.localization === 'none' ? hasSharedChanges : (selected?.hasSharedChanges ?? false),
        ...(input.publicationPreview ? { publicationIssues: await previewPublication(connection, model, snapshot, selectedLocale, input.publicationPreview, hasSharedChanges, locales, input.includeShared) } : {}),
        locales,
      })
    }
    return result
  }

  async function enforceReferences(db: DatabaseTransaction, model: CompiledModel, id: string, analysis: Parameters<typeof referenceIssues>[4],
    stage: 'draft' | 'published', locale?: string, selfPublished?: ReadonlySet<string>, scope?: 'shared' | 'localized', deferPublication = false): Promise<void> {
    const findings = await referenceIssues(db, schema, model, id, analysis, { stage, lock: true,
      // Draft enforcement receives only newly attached references. Existing uses remain readable and publishable.
      ...(stage === 'draft' && { verifyMedia: async (_ref, object) => !object.archived }),
      ...(locale ? { locale } : {}), ...(selfPublished ? { selfPublished } : {}), ...(scope ? { scope } : {}) })
    // Only publication order is provisional. Media readiness, target existence and shape are mandatory.
    const issues = deferPublication ? findings.filter(issue => issue.code !== 'REFERENCE_NOT_PUBLISHED') : findings
    if (issues.length) throw new OperationError(stage === 'published' ? 'PUBLICATION_VALIDATION_ERROR' : 'RELATIONSHIP_CONFLICT', issues[0]!.message, { issues, errorReason: stage === 'published' ? 'publicationValidation' : 'referenceIntegrityBlocked' })
  }

  async function assertRelationshipTargetsVisible(db: DatabaseTransaction, references: readonly import('../../../modules/content/references.js').ContentReference[], context: OperationContext, locale?: string): Promise<void> {
    const auth = context.authorization
    if (auth?.superAdmin || (!auth && (!context.actor || context.actor.type === 'system'))) return
    for (const reference of references) {
      const target = schema.models.find(model => model.id === reference.model)
      if (!auth || !target || !canReadComputedModel(target, context) || !canReadComputedLocale(target, locale, context) ||
          (context.actor?.type === 'integration' && (!auth.permissions.includes('documents:read') ||
            !auth.unrestrictedSecretFields && !auth.permissions.includes('content:draft')))) {
        throw new OperationError('RECORD_ACCESS_DENIED', 'Relationship targets must be readable before they can be assigned.')
      }
      await assertRecordAccess({ operation: 'read', model: target.id, id: reference.id, context,
        ...(locale && target.localization !== 'none' ? { locale } : {}) }, db)
    }
  }

  function assertImpact(impact: ImpactResult, token?: string) {
    if (token && token !== impact.token) throw new OperationError('IMPACT_CHANGED', 'The operation impact has changed. Review it again.', { errorReason: 'staleOperationImpact' })
    if (impact.status === 'blocked' || impact.status === 'unavailable') throw new OperationError('RELATIONSHIP_CONFLICT',
      impact.issues[0]?.message ?? 'The operation impact could not be evaluated.', { issues: impact.issues, errorReason: impact.status === 'unavailable' ? 'referenceAnalysisUnavailable' : 'referenceIntegrityBlocked' })
  }

  async function guardIncoming(db: DatabaseTransaction, target: IntegrityTarget) {
    const result = await inspectIncoming(db, schema, target, uploadModels, referenceFree, { ...(target.locale ? { locale: target.locale } : {}), limit: 1 })
    if (result.entries.length) throw new OperationError('RELATIONSHIP_CONFLICT', 'Other content references this resource. Resolve the incoming dependencies first.', { errorReason: 'referenceIntegrityBlocked' })
    if (result.unsupported || !result.complete) throw new OperationError('RELATIONSHIP_CONFLICT', 'Incoming reference safety could not be established.', { errorReason: 'referenceAnalysisUnavailable' })
  }

  async function inspectDependencies(input: Parameters<LocalTransactionAPI['inspectDependencies']>[0], tx?: DatabaseTransaction) {
    const db = tx ?? requireDatabase().documents
    const model = resolveModel(input.model)
    assertTypeId(input.id, 'doc')
    if (!canReadComputedModel(model, input.context) || !canReadComputedLocale(model, input.locale, input.context)) {
      throw new OperationError('RECORD_ACCESS_DENIED', 'Document dependency inspection is not permitted for this model or locale.')
    }
    if (input.locale) await resolveLocale(model, input.locale, db)
    if (input.context) await assertRecordAccess({ operation: 'read', model: model.id, id: input.id, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage, context: input.context }, db)
    const localeCodes = await modelLocales(model, db)
    const page = integrityPage(input.page)
    const size = 25
    const snapshot = (await db.getLifecycleSnapshots({ model: model.id, ids: [input.id] }))[0]
    const projections = snapshot ? referenceProjections(model, snapshot, input.stage, localeCodes) : []
    if (!projections.length) throw new OperationError('OPERATION_NOT_FOUND', 'The document is unavailable in this perspective.')
    // Evaluate the same read predicate as assertRecordAccess over the source
    // batch or the outgoing targets. Cache decisions only inside this inspection.
    const decisions = new Map<string, Map<string, boolean>>()
    async function readable(definition: CompiledModel, code: string | undefined, id: string, candidates: readonly string[]) {
      if (!canReadComputedModel(definition, input.context) || !canReadComputedLocale(definition, code, input.context)) return false
      if (definition.access?.read === undefined) return true
      const key = JSON.stringify([definition.id, code])
      const known = decisions.get(key) ?? new Map<string, boolean>()
      decisions.set(key, known)
      if (known.has(id)) return known.get(id) === true
      const locale = await resolveLocale(definition, definition.localization === 'none' ? undefined : code, db)
      const stage = resolveStage(definition, input.stage)
      const rule = resolveRecordAccessRule(definition.access.read, recordAccessContext({ operation: 'read', model: definition.id, context: input.context, locale, stage }))
      if (rule === false) return false
      const condition = typeof rule === 'boolean' ? undefined : compileWhere(definition, rule, stage)
      const ids = [...new Set(candidates)].filter(value => !known.has(value))
      for (let index = 0; index < ids.length; index += 100) {
        const batch = ids.slice(index, index + 100)
        const where = combinePredicates(compileWhere(definition, { id: { in: batch } }, stage), condition)
        const matches = await db.findDocuments({ model: definition.id, ...(locale ? { locale } : {}), stage,
          ...(where ? { where } : {}), sort: [{ path: ['id'], localized: false, direction: 'asc' }], limit: batch.length, offset: 0 })
        for (const value of batch) known.set(value, false)
        for (const row of matches.records) known.set(row.document.id, true)
      }
      return known.get(id) === true
    }
    function visibleTitle(definition: CompiledModel) {
      const field = definition.fields.find(item => ['title', 'name', 'label'].includes(item.name) && item.dataType === 'string' && !item.sensitive && !item.encrypted && item.trackChanges)
      return field && canReadComputedDependency(definition, field, input.context)
    }
    if (input.direction === 'incoming') {
      const result = await inspectIncoming(db, schema, input, uploadModels, referenceFree, { stage: input.stage, includeSelf: true,
        ...(input.locale ? { locale: input.locale } : {}), offset: (page - 1) * size, limit: size + 1,
        authorizeSource: async (source, candidates) => {
          const definition = modelMap.get(source.model)
          if (!definition || !canReadComputedLocale(definition, source.locale, input.context)) return false
          const path = source.path.replace(/\[[^\]]+\]|\{[^}]+\}/g, '')
          const field = fieldAtPath(definition.fields, path)
          if (!field || !canReadComputedDependency(definition, field, input.context)) return false
          if (field.sensitive || field.encrypted) return false
          return readable(definition, source.locale ?? input.locale, source.id, candidates)
        } })
      const entries = result.entries.slice(0, size).map(entry => {
        const definition = modelMap.get(entry.sourceModel)
        return definition && visibleTitle(definition) ? entry : { ...entry, sourceTitle: entry.sourceId }
      })
      return { entries, complete: result.complete || result.entries.length > size, unsupported: result.unsupported, hasMore: result.entries.length > size }
    }
    const entries = new Map<string, Dependency>()
    let unsupported = false
    for (const version of projections) {
      if (input.locale && version.locale !== input.locale) continue
      const title = visibleTitle(model) ? documentTitle(model, overlayFields(version.shared, version.localized, model.fields), input.id) : input.id
      for (const scope of ['shared', 'localized'] as const) {
        const analysis = analyze(model, version[scope])
        unsupported ||= analysis.unsupported.length > 0
        for (const ref of analysis.references) {
          const key = JSON.stringify([scope, scope === 'localized' ? version.locale : undefined, referenceKey(ref)])
          if (!entries.has(key)) entries.set(key, { ...ref, sourceId: input.id, sourceModel: model.id, sourceTitle: title, stage: input.stage, scope,
            ...(scope === 'localized' && version.locale ? { locale: version.locale } : {}) })
        }
      }
    }
    const targets = new Map<string, string[]>()
    for (const ref of entries.values()) {
      const ids = targets.get(ref.model) ?? []
      ids.push(ref.id)
      targets.set(ref.model, ids)
    }
    const result: Dependency[] = []
    for (const reference of entries.values()) {
      const sourcePath = reference.path.replace(/\[[^\]]+\]|\{[^}]+\}/g, '')
      const sourceField = fieldAtPath(model.fields, sourcePath)
      if (!sourceField || sourceField.sensitive || sourceField.encrypted || !canReadComputedDependency(model, sourceField, input.context)) continue
      const target = modelMap.get(reference.model)
      const locale = reference.locale ?? input.locale
      if (!target || !canReadComputedModel(target, input.context) || !canReadComputedLocale(target, locale, input.context)) continue
      if (!await readable(target, locale, reference.id, targets.get(reference.model)!)) continue
      result.push(reference)
    }
    const start = (page - 1) * size
    const entriesOnPage = result.slice(start, start + size)
    const resolved = new Map<Dependency, Dependency>()
    const byLocale = new Map<string | undefined, Dependency[]>()
    for (const ref of entriesOnPage) {
      const code = ref.locale ?? input.locale
      const group = byLocale.get(code) ?? []
      group.push(ref)
      byLocale.set(code, group)
    }
    for (const [locale, group] of byLocale) {
      await referenceIssues(db, schema, model, input.id, { references: group, unsupported: [] }, {
        stage: input.stage, publicInspection: input.stage === 'published', ...(locale ? { locale } : {}), requiredLocales: projections.flatMap(item => item.locale ? [item.locale] : []),
        onTarget(reference, available, target) {
          const ref = reference as Dependency
          const definition = modelMap.get(ref.model)
          const version = target && definition ? referenceProjections(definition, target, input.stage, localeCodes)
            .find(item => definition.localization === 'none' || item.locale === locale) : undefined
        const title = version && definition && visibleTitle(definition)
          ? documentTitle(definition, overlayFields(version.shared, version.localized, definition.fields), ref.id) : undefined
        resolved.set(ref, { ...ref, available, ...(title ? { targetTitle: title } : {}) })
        },
      })
    }
    return { entries: entriesOnPage.map(ref => resolved.get(ref) ?? ref), complete: true, unsupported, hasMore: result.length > start + size }
  }

  async function inspectQuality(input: Parameters<LocalTransactionAPI['inspectQuality']>[0], tx?: DatabaseTransaction): Promise<readonly IntegrityIssue[]> {
    const db = tx ?? requireDatabase().documents
    const model = resolveModel(input.model)
    const id = input.id
    assertTypeId(id, 'doc')
    const locale = input.locale ? await resolveLocale(model, input.locale, db) : undefined
    if (input.context) await assertRecordAccess({ operation: 'read', model: model.id, id, ...(locale ? { locale } : {}), stage: input.stage, context: input.context }, db)
    const localeCodes = await modelLocales(model, db)
    const snapshot = (await db.getLifecycleSnapshots({ model: model.id, ids: [id] }))[0]
    const stage = resolveStage(model, input.stage)
    const versions = snapshot ? referenceProjections(model, snapshot, stage, localeCodes) : []
    if (!snapshot || !versions.length) throw new OperationError('OPERATION_NOT_FOUND', 'The document is unavailable in this perspective.')
    const selected = input.allLocales ? versions : versions.filter(version => locale === undefined || version.locale === locale)
    const result: IntegrityIssue[] = []
    const add = (issues: readonly import("../errors.js").FieldIssue[], severity: IntegrityIssue['severity'] = 'blocking') => {
      result.push(...issues.map(issue => ({ ...issue, severity })))
    }
    const readable = (fields: readonly CompiledField[]): boolean => fields.every(field =>
      canReadComputedDependency(model, field, input.context) && readable(field.fields ?? []) &&
      (field.blocks ?? []).every(block => readable(block.fields)))
    const inspectCallbacks = !input.context?.authorization || readable(model.fields)
    for (const version of selected) {
      const values = overlayFields(version.shared, version.localized, model.fields)
      try {
        if (inspectCallbacks && canReadComputedLocale(model, version.locale, input.context)) await validateCandidate(model, values, 'publish', version.locale, undefined, {
          ...validationRuntime(input.context),
          report({ path, severity, message, presentation }) {
            const raw = path === 'document' ? '' : path.slice(9)
            const field = raw ? stableFieldPath(values, raw) : ''
            if (result.length >= 100) return
            const localized = localizedFields(model.fields).some(candidate => field === candidate.path ||
              field.startsWith(candidate.path + '.') || field.startsWith(candidate.path + '['))
            result.push({ documentId: id, field, scope: localized ? 'localized' : 'shared',
              ...(localized && version.locale ? { locale: version.locale } : {}), code: 'QUALITY_RULE',
              ruleId: presentation?.key ?? 'field.' + severity, severity, message, ...(presentation && { presentation }) })
          },
        })
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        for (const problem of error.validationIssues ?? []) {
          const field = stableFieldPath(values, problem.path.replace(/^document\.?/, '')) ?? ''
          const localized = localizedFields(model.fields).some(candidate => field === candidate.path ||
            field.startsWith(candidate.path + '.') || field.startsWith(candidate.path + '['))
          result.push({ documentId: id, field, scope: localized ? 'localized' : 'shared',
            ...(localized && version.locale ? { locale: version.locale } : {}), code: 'INVALID_FIELD',
            severity: 'blocking', message: problem.message })
        }
      }
      for (const scope of ['shared', 'localized'] as const) {
        if (scope === 'localized' && !version.locale) continue
        const options = { documentId: id, scope, ...(scope === 'localized' && version.locale ? { locale: version.locale } : {}), richText, validateCustomField }
        add(localizationReadiness(model.fields, values, options).issues)
        add(await referenceIssues(db, schema, model, id, analyze(model, version[scope]), {
          stage: model.publishing ? 'published' : stage, publicInspection: stage === 'published', ...(version.locale ? { locale: version.locale } : {}), scope,
          ...(stage === 'draft' && model.publishing ? { selfPublished: new Set([version.locale ?? '']) } : {}),
        }))
      }
    }
    const appendQualityFindings = (version: typeof selected[number], scope: 'shared' | 'localized') => {
      const locale = scope === 'localized' ? version.locale : undefined
      const scopedData = scope === 'shared' ? version.shared : version.localized
      const context = freezeJson(structuredClone(scopedData))
      for (const module of modules) for (const rule of module.qualityRules ?? []) {
        const findings = runOwned(module.name, () => rule.evaluate({
          model: model.id, documentId: id, stage, scope, ...(locale ? { locale } : {}), data: context,
        }))
        if (!Array.isArray(findings) || findings.length > 100) throw new OperationError('INVALID_CONFIG', `Quality rule "${module.name}.${rule.id}" returned an invalid or oversized result.`)
        for (const finding of findings) {
          if (!finding || typeof finding.field !== 'string' || (finding.field !== '' && !hasCompiledFieldPath(model.fields, finding.field)) ||
            typeof finding.message !== 'string' || !finding.message.trim() || !isValidOperationMessage(finding.presentation) ||
            !finding.presentation.key.startsWith(`modules.${module.name}.`)) {
            throw new OperationError('INVALID_CONFIG', `Quality rule "${module.name}.${rule.id}" returned an invalid finding.`)
          }
          result.push({ documentId: id, field: finding.field, scope, ...(locale ? { locale } : {}), code: 'QUALITY_RULE',
            ruleId: `${module.name}.${rule.id}`, severity: 'warning', message: finding.message, presentation: finding.presentation })
        }
      }
    }
    if (selected[0]) appendQualityFindings(selected[0], 'shared')
    for (const version of selected) if (version.locale) appendQualityFindings(version, 'localized')
    if (model.publishing && model.localization !== 'none' && stage === 'draft') {
      const sharedChanged = !snapshot.published || !equalContent(snapshot.working?.data, snapshot.published.data)
      const metadata = lifecycleLocales(model, snapshot, sharedChanged, localeCodes)
      const current = metadata.find(item => item.locale === locale)
      add(await previewPublication(db, model, snapshot, locale, input.allLocales ? 'all' : 'selected', sharedChanged, metadata,
        Boolean(sharedChanged && current?.working && !current.hasLocalizedChanges)))
      const workspace = await getLocalization({ model: model.id, id, includeReviews: true }, tx)
      for (const variant of workspace?.locales ?? []) {
        if (!input.allLocales && locale && variant.locale !== locale) continue
        if (!variant.values) add([{ documentId: id, field: '', scope: 'localized', locale: variant.locale,
          code: 'TRANSLATION_MISSING', reason: 'TRANSLATION_NOT_STARTED', message: 'This translation has not been started.' }], 'warning')
        for (const [field, review] of Object.entries(variant.reviews ?? {})) if (review.status === 'review-needed') add([{
          documentId: id, field, locale: variant.locale, scope: 'localized', code: 'TRANSLATION_REVIEW_NEEDED',
          message: 'Review this translation against the updated source.',
        }], 'warning')
      }
    }
    return uniqueIssues(result)
  }

  function knownReferenceShape(model: CompiledModel, data: unknown): boolean {
    try {
      splitAndValidateDocument(model.fields, data, { complete: false, defaults: false, allowGenerated: true, richText, validateCustomField, normalizeRichTextIds: false })
      return true
    } catch (error) {
      if (!(error instanceof OperationError)) throw error
      return false
    }
  }

  async function historicalPurgeImpact(db: DatabaseOperations, target: IntegrityTarget) {
    const persistence = requireIntegrity(db).permanentDeletion
    if (!persistence) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot permanently delete trashed documents.', { errorReason: 'permanentDeletionUnsupported' })
    const references: string[] = []
    let activeReleaseReference = false
    let remaining = integrityScanLimit
    for (const model of schema.models) {
      if (!model.lifecycle.revisions) continue
      let after: string | undefined
      while (true) {
        const limit = Math.min(remaining + 1, 50)
        const records = await persistence.revisionPage({ model: model.id, limit, ...(after ? { after } : {}),
          ...(model.id === target.model ? { excludeDocument: target.id } : {}) })
        if (records.length > remaining) return { complete: false, reason: 'The historical dependency scan exceeded its limit.', code: 'HISTORICAL_SCAN_LIMIT' } as const
        remaining -= records.length
        for (const revision of records) {
          if (!knownReferenceShape(model, revision.snapshot)) {
            return { complete: false, reason: 'A retained revision uses an unsupported content representation.', code: 'HISTORICAL_CONTENT_UNSUPPORTED' } as const
          }
          const analysis = analyze(model, revision.snapshot)
          if (analysis.unsupported.length) return { complete: false, reason: 'A retained revision may contain unsupported references.', code: 'HISTORICAL_REFERENCES_UNSUPPORTED' } as const
          if (analysis.references.some(ref => ref.model === target.model && ref.id === target.id)) {
            if (revision.activeReleasePin) activeReleaseReference = true
            else references.push(revision.id)
          }
        }
        if (records.length < limit) break
        after = records.at(-1)!.id
      }
    }
    return { complete: true, references, activeReleaseReference } as const
  }

  async function previewImpact(input: ImpactInput, tx?: DatabaseTransaction): Promise<ImpactResult> {
    const db = tx ?? requireDatabase().documents
    const model = resolveModel(input.model)
    const identity = { model: model.id, id: input.id }
    assertTypeId(input.id, 'doc')
    // Bind the preview to the same effective options used when verifying the write.
    if (input.operation === 'publish') {
      const locale = await resolveLocale(model, input.locale, db)
      input = { ...input, ...(locale ? { locale } : {}), includeShared: input.includeShared === true }
    } else {
      if (input.locale) await resolveLocale(model, input.locale, db)
      if (input.operation === 'publish-all') input = { ...input, includeShared: input.includeShared === true }
    }
    if (input.context) await assertRecordAccess({ operation: 'read', model: model.id, id: input.id, ...(input.locale ? { locale: input.locale } : {}), context: input.context }, db)
    const issues: IntegrityIssue[] = []
    let locales: readonly string[] = []
    let dependencies: readonly Dependency[] = []
    let sharedImpact = false
    let unavailable = false
    let observedTrash: string | undefined
    let permanentDeletion: ImpactResult['permanentDeletion']
    let historicalReferences: readonly string[] | undefined
    const add = (code: IntegrityIssue['code'], message: string, reason?: IntegrityIssue['reason']) => issues.push({
      code, ...(reason ? { reason } : {}), documentId: input.id, scope: input.locale ? 'localized' : 'shared', field: '', ...(input.locale ? { locale: input.locale } : {}), severity: 'blocking', message,
    })
    const trashOperation = input.operation === 'restore' || input.operation === 'purge'
    const snapshot = trashOperation ? await requireIntegrity(db).readTrashed(identity) : (await db.getLifecycleSnapshots({ model: model.id, ids: [input.id] }))[0]
    if (!snapshot?.working) throw new OperationError('OPERATION_NOT_FOUND', 'The document is unavailable for this operation.')
    if (trashOperation) {
      observedTrash = (await requireIntegrity(db).listTrash({ ...identity, limit: 1, offset: 0 })).entries[0]?.trashedAt
      if (!observedTrash) throw new OperationError('OPERATION_NOT_FOUND', 'The document is no longer in Trash.')
    }
    if (input.operation === 'publish' || input.operation === 'publish-all') {
      let candidateSnapshot = snapshot
      let candidateRevision: Awaited<ReturnType<typeof authorizedRevision>> | undefined
      let candidateSharedRevision: Awaited<ReturnType<typeof authorizedRevision>> | undefined
      if (input.revisionId !== undefined) {
        if (input.operation !== 'publish' || !model.lifecycle.revisions || model.localization !== 'none' && !input.locale) {
          throw new OperationError('INVALID_REVISION', 'A retained publication source requires a revision-enabled model and one selected locale.')
        }
        assertRevisionId(input.revisionId)
        candidateRevision = await authorizedRevision(db, model, { model: model.id, id: input.id, revisionId: input.revisionId, ...(input.context ? { context: input.context } : {}) })
        const revisionLocale = model.localization === 'none' ? undefined : input.locale
        if (!candidateRevision?.snapshot || candidateRevision.locale !== revisionLocale || candidateRevision.operation === 'unpublish' || candidateRevision.version > (snapshot.working.version ?? 1)) {
          throw new OperationError('INVALID_REVISION', 'The selected revision is unavailable for this document and locale.')
        }
      }
      if (input.sharedRevisionId !== undefined) {
        if (input.operation !== 'publish' || !model.lifecycle.revisions || model.localization === 'none') {
          throw new OperationError('INVALID_REVISION', 'A shared historical source requires a revision-enabled localized model.')
        }
        assertRevisionId(input.sharedRevisionId)
        candidateSharedRevision = await authorizedRevision(db, model, { model: model.id, id: input.id, revisionId: input.sharedRevisionId, ...(input.context ? { context: input.context } : {}) })
        if (!candidateSharedRevision?.snapshot || candidateSharedRevision.operation === 'unpublish' || candidateSharedRevision.version > (snapshot.working.version ?? 1)) {
          throw new OperationError('INVALID_REVISION', 'The selected shared revision is unavailable for this document.')
        }
      }
      if (candidateRevision || candidateSharedRevision) {
        const revisionLocale = input.locale
        const localized = candidateRevision
          ? model.localization === 'none' ? candidateRevision.snapshot : projectFieldScope(model.fields, candidateRevision.snapshot, 'localized')
          : snapshot.locales.find(variant => variant.locale === revisionLocale)?.working?.data ?? {}
        const sharedRevision = candidateSharedRevision ?? (input.includeShared ? candidateRevision : undefined)
        const shared = sharedRevision ? projectFieldScope(model.fields, sharedRevision.snapshot!, 'document') : snapshot.working.data
        const locales = candidateRevision ? snapshot.locales.map(variant => variant.locale === revisionLocale && variant.working
          ? { ...variant, working: { ...variant.working, data: localized } } : variant) : snapshot.locales
        candidateSnapshot = { ...snapshot, working: { ...snapshot.working, data: shared }, locales }
      }
      const metadata = (await getLifecycleMetadata({ model: model.id, ids: [input.id], ...(input.locale ? { locale: input.locale } : {}),
        ...(input.revisionId ? {} : { publicationPreview: input.operation === 'publish-all' ? 'all' : 'selected' }), ...(input.includeShared !== undefined ? { includeShared: input.includeShared } : {}) }, tx))[0]!
      if (!metadata || metadata.version !== snapshot.working.version) throw new OperationError('CONCURRENCY_CONFLICT', 'The document changed while evaluating publication readiness.')
      const publicationIssues = candidateRevision || candidateSharedRevision
        ? await previewPublication(db, model, candidateSnapshot, input.locale, 'selected',
          !candidateSnapshot.published || !equalContent(candidateSnapshot.working?.data, candidateSnapshot.published.data), metadata.locales, input.includeShared)
        : metadata.publicationIssues
      const selected = input.locale
      const targets = metadata.locales.filter(variant => variant.working && (input.operation === 'publish-all' ? !variant.published || variant.hasLocalizedChanges : variant.locale === selected))
      const published = metadata.locales.filter(variant => variant.published)
      const changed = candidateRevision || candidateSharedRevision
        ? !candidateSnapshot.published || !equalContent(candidateSnapshot.working?.data, candidateSnapshot.published.data)
        : published.some(variant => variant.hasSharedChanges)
      const includeShared = input.operation === 'publish-all' ? changed : input.includeShared === true
      sharedImpact = includeShared && changed && published.length > 0 && (input.operation === 'publish-all' || targets.length > 0)
      locales = [...new Set([...targets, ...(sharedImpact ? published : [])].map(variant => variant.locale))]
      if (model.localization !== 'none' && !locales.length) add('REQUIRED_FIELD', input.operation === 'publish-all' ? 'There are no locale changes to publish.' : 'There is no draft in the selected locale.', input.operation === 'publish-all' ? 'NO_LOCALE_CHANGES' : 'NO_LOCALE_DRAFT')
      issues.push(...(publicationIssues ?? []).map(issue => ({ ...issue, severity: 'blocking' as const })))
      if (input.operation === 'publish-all') for (const variant of metadata.locales) {
        if (variant.working || variant.published || issues.some(issue => issue.locale === variant.locale && issue.severity === 'blocking')) continue
        issues.push({ documentId: input.id, scope: 'localized', locale: variant.locale, field: '', code: 'TRANSLATION_MISSING',
          severity: 'warning', reason: 'TRANSLATION_EXCLUDED', message: 'This translation does not exist and will not be published.' })
      }
    } else if (input.operation === 'restore') {
      locales = snapshot.locales.filter(variant => variant.working).map(variant => variant.locale)
      issues.push(...await restorationIssues(db, model, snapshot, false))
    } else if (input.operation === 'purge') {
      locales = snapshot.locales.filter(variant => variant.working).map(variant => variant.locale)
      const persistence = requireIntegrity(db).permanentDeletion
      if (model.singleton || model.upload || !persistence || input.locale !== undefined) {
        add('REFERENCE_UNSUPPORTED', 'Permanent deletion is unavailable for this model or scope.', 'PURGE_UNSUPPORTED')
      } else {
        permanentDeletion = await persistence.ownedHistory(identity)
        const [current] = await db.getLifecycleSnapshots({ model: model.id, ids: [input.id], includeTrash: true })
        if (current?.published || model.publishing && (await db.listPublishedLocales(identity)).length) {
          add('REFERENCE_UNAVAILABLE', 'A published projection still exists. Permanent deletion requires complete unpublication.', 'PURGE_PUBLISHED')
        }
        if (schema.models.some(source => hasOpaqueReferences(source.fields, referenceFree))) {
          add('REFERENCE_UNSUPPORTED', 'The schema contains custom content without a supported reference contract.', 'OPAQUE_REFERENCES')
        }
        if (!issues.length) {
          const incoming = await inspectIncoming(db, schema, identity, uploadModels, referenceFree, {
            includeTrash: true, checkShape: knownReferenceShape, limit: 26,
          })
          dependencies = incoming.entries.slice(0, 25)
          if (dependencies.length) add('REFERENCE_UNAVAILABLE', 'Working, published or trashed content still references this document.', 'TRASH_REFERENCED')
          else if (incoming.unsupported) add('REFERENCE_UNSUPPORTED', 'Stored content uses a representation whose references cannot be evaluated.', 'STORED_REFERENCE_UNSUPPORTED')
          else if (!incoming.complete) add('REFERENCE_UNSUPPORTED', 'The incoming dependency scan exceeded its limit.', 'INCOMING_LIMIT')
        }
        if (!issues.length) {
          const publication = await persistence.activePublicationRisk(identity)
          if (publication.usesDocument) {
            add('REFERENCE_UNAVAILABLE', 'An active publication schedule or release uses this document.', 'ACTIVE_RELEASE_REFERENCE')
          } else if (publication.unknownRevisionPins) {
            add('REFERENCE_UNSUPPORTED', 'An active release pins revisions whose references cannot be evaluated.', 'HISTORICAL_REFERENCES_UNSUPPORTED')
          } else {
            const history = await historicalPurgeImpact(db, identity)
            if (!history.complete) add('REFERENCE_UNSUPPORTED', history.reason, history.code)
            else if (history.activeReleaseReference) add('REFERENCE_UNAVAILABLE', 'An active release uses this document.', 'ACTIVE_RELEASE_REFERENCE')
            else {
              historicalReferences = history.references
              permanentDeletion = { ...permanentDeletion, historicalReferences: history.references.length }
              if (history.references.length) issues.push({ documentId: input.id, scope: 'shared', field: '', code: 'REFERENCE_UNAVAILABLE',
                severity: 'warning', reason: 'HISTORICAL_REFERENCES', message: 'Independent historical revisions reference this document. Their content will be retained, but restoring those references will fail.' })
            }
          }
        }
      }
    } else {
      const published = model.publishing ? await db.listPublishedLocales(identity) : []
      const removalLocale = input.operation === 'unpublish' ? await resolveLocale(model, input.locale, db) : undefined
      locales = input.operation === 'trash'
        ? snapshot.locales.filter(variant => variant.working).map(variant => variant.locale)
        : published.filter(code => Boolean(code) && code === removalLocale)
      if (input.operation === 'trash' && (model.upload || model.singleton)) add('REFERENCE_UNSUPPORTED', 'This model does not support document Trash.', 'TRASH_UNSUPPORTED')
      if (input.operation === 'trash' && published.length) add('REFERENCE_UNAVAILABLE', 'Unpublish every published locale before moving this document to Trash.', 'TRASH_PUBLISHED')
      if (input.operation === 'unpublish' && !published.includes(removalLocale ?? '')) add('REFERENCE_UNAVAILABLE', 'There is no published version in this scope.', 'UNPUBLISH_NO_VERSION')
      const incoming = await inspectIncoming(db, schema, identity, uploadModels, referenceFree, {
        ...(input.operation === 'unpublish' ? { stage: 'published' as const } : {}), ...(removalLocale ? { locale: removalLocale } : {}),
        ...(input.operation === 'trash' ? { includeTrash: true } : {}), limit: 26,
      })
      dependencies = incoming.entries.slice(0, 25)
      if (dependencies.length) add('REFERENCE_UNAVAILABLE', input.operation === 'unpublish'
        ? 'Published content references this version. Resolve the incoming dependencies before unpublishing.'
        : 'Other content references this document. Resolve the incoming dependencies before moving it to Trash.', input.operation === 'unpublish' ? 'UNPUBLISH_REFERENCED' : 'TRASH_REFERENCED')
      if ((!incoming.complete || incoming.unsupported) && !dependencies.length) {
        unavailable = true
        add('REFERENCE_UNSUPPORTED', 'Incoming reference safety could not be established within the supported analysis scope.', 'INCOMING_UNKNOWN')
      }
    }
    const distinct = uniqueIssues(issues)
    unavailable ||= distinct.some(issue => issue.code === 'REFERENCE_UNSUPPORTED') && input.operation !== 'purge' && input.operation !== 'trash'
    const status = unavailable ? 'unavailable' : distinct.some(issue => issue.severity === 'blocking') ? 'blocked' : distinct.length ? 'warnings' : 'ready'
    const token = createHash('sha256').update(JSON.stringify([input.operation, input.model, input.id, input.locale, input.includeShared,
      snapshot.working.version, snapshot.working.updatedAt, observedTrash, locales, sharedImpact, distinct, dependencies, permanentDeletion, historicalReferences])).digest('hex')
    const restricted = input.context?.authorization?.superAdmin === false
    const visibleDependencies: Dependency[] = []
    for (const dependency of dependencies) {
      if (dependency.sourceTrashed && (restricted || input.operation === 'trash' && !input.context?.authorization?.superAdmin)) continue
      if (!restricted) {
        visibleDependencies.push(dependency)
        continue
      }
      const source = modelMap.get(dependency.sourceModel)
      const path = dependency.path.replace(/\[[^\]]+\]|\{[^}]+\}/g, '')
      const field = source && fieldAtPath(source.fields, path)
      if (!source || !field || field.sensitive || field.encrypted ||
        !canReadComputedModel(source, input.context) || !canReadComputedLocale(source, dependency.locale, input.context) ||
        !canReadComputedDependency(source, field, input.context)) continue
      try {
        await assertRecordAccess({ operation: 'read', model: source.id, id: dependency.sourceId, stage: dependency.stage,
          ...(dependency.locale ? { locale: dependency.locale } : {}), ...(input.context ? { context: input.context } : {}) }, db)
      } catch (error) {
        if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED') continue
        throw error
      }
      const title = source.fields.find(field => ['title', 'name', 'label'].includes(field.name) &&
        field.dataType === 'string' && !field.sensitive && !field.encrypted && field.trackChanges)
      const canShowTitle = title && (!title.localized || dependency.locale !== undefined) &&
        canReadComputedDependency(source, title, input.context)
      visibleDependencies.push(canShowTitle ? dependency : { ...dependency, sourceTitle: dependency.sourceId })
    }
    const visibleDeletion = permanentDeletion && !restricted ? permanentDeletion : undefined
    return { token, status, issues: distinct, locales, sharedImpact, dependencies: visibleDependencies,
      ...(visibleDeletion ? { permanentDeletion: visibleDeletion } : {}), ...(snapshot.working.version === undefined ? {} : { version: snapshot.working.version }) }
  }

  async function listTrash(input: Parameters<LocalTransactionAPI['listTrash']>[0], tx?: DatabaseTransaction): ReturnType<LocalTransactionAPI['listTrash']> {
    const adapter = requireDatabase()
    if (!tx && adapter.readDocumentSnapshot) return adapter.readDocumentSnapshot(db => listTrash(input, db))
    const { pagination: request, context, ...filters } = input
    const plan = normalizePagination(request, contentOptions?.pagination, 25)
    const window = { plan, secret: contentOptions?.cursorSecret, binding: { operation: 'listTrash', filters, actor: context?.actor, authorization: context?.authorization } }
    if (input.model) resolveModel(input.model)
    const db = tx ?? requireDatabase().documents
    const integrity = requireIntegrity(db)
    const projectState = await projectLocalization(db)
    const recordWhereByModel: { model: string; where?: DatabasePredicate; deny?: boolean }[] = []
    for (const model of schema.models) {
      if (input.model && input.model !== model.id) continue
      const rule = model.access?.read
      if (rule === undefined) continue
      const access = resolveRecordAccessRule(rule, recordAccessContext({ operation: 'read', model: model.id, context: input.context }))
      if (access === false) {
        recordWhereByModel.push({ model: model.id, deny: true })
      } else if (typeof access === 'object') {
        const where = compileWhere(model, access)
        if (where) recordWhereByModel.push({ model: model.id, where })
      } else recordWhereByModel.push({ model: model.id })
    }
    const result = await integrity.listTrash({ ...(input.model ? { model: input.model } : {}), ...(input.query ? { query: input.query.slice(0, 120) } : {}), recordWhereByModel, window, limit: plan.limit, offset: plan.offset })
    const entries: TrashEntry[] = []
    for (const entry of result.entries) {
      const model = modelMap.get(entry.model)
      if (!model) { entries.push({ ...entry, title: entry.id, locales: [] }); continue }
      const snapshot = await integrity.readTrashed(entry)
      const active = snapshot?.working
      const preferred = snapshot?.locales.find(variant => variant.locale === projectState.defaultLocale && variant.working) ?? snapshot?.locales.find(variant => variant.working)
      const title = active ? documentTitle(model, overlayFields(active.data, preferred?.working?.data ?? {}, model.fields), entry.id) : entry.id
      entries.push({ ...entry, title, locales: (snapshot?.locales ?? []).filter(variant => Boolean(variant.working)).map(variant => variant.locale),
        ...(active?.version === undefined ? {} : { version: active.version }) })
    }
    return { results: entries, pagination: result.pagination ?? pageMetadata(plan, entries.length, { total: result.total, prev: result.total > plan.offset - plan.limit, next: plan.offset + entries.length < result.total }) }
  }

  async function restorationIssues(db: DatabaseOperations, model: CompiledModel, snapshot: LifecycleDocumentSnapshot, lock: boolean): Promise<IntegrityIssue[]> {
    const issues: IntegrityIssue[] = []
    const localeCodes = await modelLocales(model, db)
    const parent = snapshot.working!
    async function check(data: Readonly<Record<string, JsonValue>>, locale?: string) {
      try {
        splitAndValidateDocument(model.fields, data, { complete: !model.publishing, defaults: false, allowGenerated: true, normalizeRichTextIds: false, richText, validateCustomField,
          scopes: [locale ? 'localized' : 'document'] })
        if (locale || !snapshot.locales.some(item => item.working))
          await validateCandidate(model, locale ? mergeFieldData(model.fields, parent.data, data) : data, 'restore', locale, undefined, validationRuntime())
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        issues.push({ documentId: snapshot.id, scope: locale ? 'localized' : 'shared', ...(locale ? { locale } : {}), field: '', code: 'INVALID_FIELD',
          severity: 'blocking', ...(error.validation ? { validation: error.validation } : {}),
          ...(error.params ? { params: error.params } : {}), ...(error.presentation ? { presentation: error.presentation } : {}),
          message: error.message.replace(/^\[[A-Z_]+\] /, '') })
      }
    }
    await check(parent.data)
    for (const variant of snapshot.locales) if (variant.working) {
      if (!localeCodes.includes(variant.locale)) issues.push({ documentId: snapshot.id, scope: 'localized', locale: variant.locale, field: '', code: 'INVALID_FIELD', severity: 'blocking', reason: 'STORED_LOCALE_UNCONFIGURED', message: 'A stored locale is no longer registered.' })
      await check(variant.working.data, variant.locale)
    }
    for (const version of referenceProjections(model, snapshot, 'draft', localeCodes)) for (const scope of ['shared', 'localized'] as const) {
      const analysis = analyze(model, version[scope])
      // A logical self-reference becomes available in the same commit.
      const external = analysis.references.filter(ref => ref.model !== model.id || ref.id !== snapshot.id || ref.kind === 'media')
      const references = await referenceIssues(db, schema, model, snapshot.id, { ...analysis, references: external }, { stage: 'draft', lock, requireMedia: true, scope, ...(version.locale ? { locale: version.locale } : {}) })
      issues.push(...references.map(issue => ({ ...issue, severity: 'blocking' as const })))
    }
    return uniqueIssues(issues)
  }

  async function purgeTrash(db: DatabaseTransaction, input: PurgeTrashInput): Promise<PurgeTrashResult> {
    const model = resolveModel(input.model)
    assertTypeId(input.id, 'doc')
    if (model.upload || model.singleton) throw new OperationError('INVALID_OPERATION', 'This model does not support permanent document deletion.', { errorReason: 'permanentDeletionUnsupported' })
    requireLifecycleAction(model, 'delete')
    if (typeof input.impactToken !== 'string' || !/^[a-f0-9]{64}$/.test(input.impactToken)) {
      throw new OperationError('INVALID_OPERATION', 'Review the permanent deletion impact before confirming.', { errorReason: 'permanentDeletionReviewRequired' })
    }
    const identity = { model: model.id, id: input.id }
    const integrity = requireIntegrity(db)
    await integrity.lockModelReferences(model.id, false)
    const persistence = integrity.permanentDeletion
    if (!persistence || hasMedia && !db.media) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot permanently delete trashed documents.', { errorReason: 'permanentDeletionUnsupported' })
    await db.media?.lockIndex()
    await integrity.lock(identity, true)
    const [entry] = (await integrity.listTrash({ ...identity, limit: 1, offset: 0 })).entries
    if (!entry || entry.trashedAt !== input.trashedAt) throw new OperationError('CONCURRENCY_CONFLICT', 'The document Trash state has changed.')
    const snapshot = await integrity.readTrashed(identity)
    if (!snapshot?.working) throw new OperationError('OPERATION_NOT_FOUND', 'The trashed document is unavailable.')
    requireTrashedRecordAccess(model, input.context, snapshot, 'delete')
    requireTrashedRecordAccess(model, input.context, snapshot, 'restore')
    const version = snapshot.working.version
    if (!Number.isSafeInteger(input.expectedVersion) || version !== input.expectedVersion) {
      throw new OperationError('CONCURRENCY_CONFLICT', 'The trashed document version has changed.')
    }
    assertImpact(await previewImpact({ ...identity, operation: 'purge' }, db), input.impactToken)

    await persistence.removeEditorialData(identity)
    if (model.publishing || model.lifecycle.revisions) await db.deleteRevisions(identity)
    if (!await db.deleteDocument(identity)) throw new OperationError('CONCURRENCY_CONFLICT', 'The trashed document is no longer available.', { errorReason: 'trashUnavailable' })
    await integrity.replaceReferences({ model: identity.model, id: identity.id, references: [] })
    await integrity.clearTrash(identity)
    const operationId = input.context?.operationId ?? createOperationId()
    const recordId = createOperationRecordId()
    await db.insertOperationRecord({
      id: recordId, operationId, correlationId: input.context?.correlationId ?? operationId,
      action: purgeAction, resourceType: 'document', resourceModel: model.id, resourceId: input.id,
      source: input.context?.source ?? 'local-api', actorType: input.context?.actor?.type ?? 'unknown', actorId: input.context?.actor?.id ?? null,
      scope: 'document', changedFields: [], changes: [], revisionReferences: [], createdAt: new Date().toISOString(),
      ...(version === undefined ? {} : { versionBefore: version }),
    })
    if (!await db.getOperationRecord({ id: recordId, resourceType: 'document', resourceModel: model.id, resourceId: input.id })) {
      throw new OperationError('DATABASE_OPERATION_ERROR', 'The permanent deletion operation record was not persisted.')
    }
    return { deleted: true, ...identity, operationId }
  }

  async function restoreTrash(db: DatabaseTransaction, input: RestoreTrashInput): Promise<boolean> {
    const model = resolveModel(input.model)
    assertTypeId(input.id, 'doc')
    if (model.upload || model.singleton) throw new OperationError('INVALID_OPERATION', 'This model does not support document Trash.')
    const identity = { model: model.id, id: input.id }
    const integrity = requireIntegrity(db)
    if (hasMedia) await db.media?.lockIndex()
    await integrity.lock(identity, true)
    const entry = (await integrity.listTrash({ ...identity, limit: 1, offset: 0 })).entries[0]
    if (!entry || entry.trashedAt !== input.trashedAt) throw new OperationError('CONCURRENCY_CONFLICT', 'The document Trash state has changed.')
    const snapshot = await integrity.readTrashed(identity)
    if (!snapshot?.working) throw new OperationError('OPERATION_NOT_FOUND', 'The trashed document is unavailable.')
    requireTrashedRecordAccess(model, input.context, snapshot, 'restore')
    requireLifecycleAction(model, 'restore')
    assertImpact(await previewImpact({ ...identity, operation: 'restore' }, db), input.impactToken)
    const issues = await restorationIssues(db, model, snapshot, true)
    if (issues.length) throw new OperationError('RELATIONSHIP_CONFLICT', issues[0]!.message, { issues })
    const version = snapshot.working.version
    if (!Number.isSafeInteger(input.expectedVersion) || version !== input.expectedVersion) {
      throw new OperationError('CONCURRENCY_CONFLICT', 'The trashed document version has changed.')
    }
    await integrity.clearTrash(identity)
    const after = version === undefined ? undefined : await db.advanceLifecycleVersion({ ...identity, expectedVersion: version })
    const operationId = input.context?.operationId ?? createOperationId()
    await db.insertOperationRecord({
      id: createOperationRecordId(), operationId, correlationId: input.context?.correlationId ?? operationId,
      action: 'content.restoreTrash', resourceType: 'document', resourceModel: model.id, resourceId: input.id,
      source: input.context?.source ?? 'local-api', actorType: input.context?.actor?.type ?? 'unknown', actorId: input.context?.actor?.id ?? null,
      scope: 'document', changedFields: [], changes: [], revisionReferences: [], createdAt: new Date().toISOString(),
      ...(version === undefined ? {} : { versionBefore: version }), ...(after === undefined ? {} : { versionAfter: after }),
    })
    return true
  }

  function requireTrashedRecordAccess(model: CompiledModel, context: OperationContext | undefined,
    snapshot: LifecycleDocumentSnapshot, operation: 'delete' | 'restore'): void {
    const shared = snapshot.working!.data
    if (model.localization === 'none') {
      requireRecordAccess(model, operation, context, composeWithData(model, shared, {}, snapshot.id, ''))
      return
    }
    const workingLocales = snapshot.locales.filter(variant => variant.working)
    if (!workingLocales.length) {
      requireRecordAccess(model, operation, context, composeWithData(model, shared, {}, snapshot.id, ''))
      return
    }
    for (const variant of workingLocales) {
      const localized = variant.working!.data
      const document = composeWithData(model, shared, localized, snapshot.id, variant.locale)
      requireRecordAccess(model, operation, context, document, undefined, variant.locale)
    }
  }

  async function findRevisions(input: RevisionQueryInput, transaction?: DatabaseTransaction): Promise<RevisionFindResult> {
    const adapter = requireDatabase()
    if (!transaction && adapter.readDocumentSnapshot) return adapter.readDocumentSnapshot(db => findRevisions(input, db))
    const { pagination: request, context, ...filters } = input
    const plan = normalizePagination(request, contentOptions?.pagination, 100)
    const window = { plan, secret: contentOptions?.cursorSecret, binding: { operation: 'findRevisions', filters, actor: context?.actor, authorization: context?.authorization } }
    const connection = transaction ?? requireDatabase().documents
    const model = requireHistory(input.model)
    assertTypeId(input.id, 'doc')
    if (input.locale !== undefined) await resolveLocale(resolveModel(input.model), input.locale, connection)
    await requireRevisionRecordAccess(connection, model, input.id, input.context, input.locale)
    const { limit, offset } = plan
    // Restrict both the page and its total before loading activity or checkpoint metadata.
    let allowedLocales: string[] | undefined
    if ((model.access?.revision !== undefined || model.access?.read !== undefined) && model.localization !== 'none' && !input.locale) {
      allowedLocales = []
      for (const code of await modelLocales(model, connection)) {
        if (await canReadRevisions(connection, model, input.id, input.context, code)) allowedLocales.push(code)
      }
    }
    const result = await connection.listRevisions({ window, model: input.model, id: input.id, ...(allowedLocales ? { allowedLocales } : {}),
      ...(input.locale ? { locale: input.locale } : {}), limit, offset })
    const pagination = result.pagination ?? pageMetadata(plan, result.docs.length, { total: result.totalDocs, prev: result.totalDocs > offset - limit, next: offset + result.docs.length < result.totalDocs })
    return { results: await summarizeRevisions(connection, input, result.docs, limit), pagination }
  }

  async function findRevision(input: RevisionReference, transaction?: DatabaseTransaction): Promise<RevisionDocument | null> {
    const connection = transaction ?? requireDatabase().documents
    const model = requireHistory(input.model)
    assertTypeId(input.id, 'doc')
    assertRevisionId(input.revisionId)
    const revision = await authorizedRevision(connection, model, input)
    return revision ? revisionDetail(model.fields, revision) : null
  }

  async function requireCheckpointRevision(connection: DatabaseTransaction, input: RevisionReference) {
    const model = requireHistory(input.model)
    assertTypeId(input.id, 'doc')
    assertRevisionId(input.revisionId)
    const revision = await authorizedRevision(connection, model, input)
    if (!revision) throw new OperationError('REVISION_NOT_FOUND', 'Revision does not belong to this document.', { errorReason: 'revisionUnavailable' })
    if (revision.operation === 'unpublish') throw new OperationError('INVALID_REVISION', 'Only saved content revisions can be named.', { errorReason: 'revisionCannotBeNamed' })
    return revision
  }

  async function getRevisionCheckpoint(input: RevisionReference, transaction?: DatabaseTransaction): Promise<RevisionCheckpoint | null> {
    const connection = transaction ?? requireDatabase().documents
    await requireCheckpointRevision(connection, input)
    return readCheckpoint((await connection.listOperationRecords({
      resourceType: 'revision-checkpoint', resourceModel: input.model, resourceId: input.revisionId,
      action: 'revision.checkpoint', limit: 1, offset: 0,
    })).docs[0])
  }

  async function setRevisionCheckpoint(connection: DatabaseTransaction, input: RevisionReference & { readonly name: string | null; readonly context?: OperationContext }): Promise<RevisionCheckpoint | null> {
    requireLifecycleAction(requireHistory(input.model), 'update')
    assertTypeId(input.id, 'doc')
    assertRevisionId(input.revisionId)
    const name = typeof input.name === 'string' ? input.name.trim() : input.name
    if (name !== null && (typeof name !== 'string' || name.length < 1 || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name))) {
      throw new OperationError('INVALID_OPERATION', 'Checkpoint names must contain 1–80 printable characters.', { errorReason: 'checkpointNameInvalid' })
    }
    await connection.integrity?.lock(input, true)
    await connection.lockLifecycleDocument({ model: input.model, id: input.id })
    const revision = await requireCheckpointRevision(connection, input)
    const resource = { type: 'revision-checkpoint', model: input.model, id: input.revisionId }
    const action = 'revision.checkpoint'
    const previous = readCheckpoint((await connection.listOperationRecords({
      resourceType: resource.type, resourceModel: resource.model, resourceId: resource.id, action, limit: 1, offset: 0,
    })).docs[0])
    if (name === (previous?.name ?? null)) return previous
    const creator = previous ? previous.creator : input.context?.actor?.id
    const saved = await recordActivity({ action, resource,
      ...(input.context ? { context: input.context } : {}), ...(revision.locale ? { locale: revision.locale } : {}),
      changes: [{ name, createdAt: previous?.createdAt ?? new Date().toISOString(), ...(creator ? { creator } : {}) }],
    }, connection, [])
    return readCheckpoint(saved)
  }

  async function findActivity(input: import('../../../modules/content/types.js').ActivityQueryInput, transaction?: DatabaseTransaction): Promise<import('../../../modules/content/types.js').ActivityFindResult> {
    const adapter = requireDatabase()
    if (!transaction && adapter.readDocumentSnapshot) return adapter.readDocumentSnapshot(db => findActivity(input, db))
    const { pagination: request, context, ...filters } = input
    const plan = normalizePagination(request, contentOptions?.pagination, 100)
    const window = { plan, secret: contentOptions?.cursorSecret, binding: { operation: 'findActivity', filters, actor: context?.actor, authorization: context?.authorization } }
    const connection = transaction ?? requireDatabase().documents
    if (input.resourceType !== undefined && !input.resourceType.trim()) throw new OperationError('INVALID_OPERATION', 'Activity resourceType cannot be empty.')
    if (input.resourceModel !== undefined && !input.resourceModel.trim()) throw new OperationError('INVALID_OPERATION', 'Activity resourceModel cannot be empty.')
    if (input.resourceId !== undefined && !input.resourceId.trim()) throw new OperationError('INVALID_OPERATION', 'Activity resourceId cannot be empty.')
    if (input.locale) {
      if (!input.resourceModel) throw new OperationError('INVALID_OPERATION', 'Filtering activity by locale requires a resourceModel.')
      await resolveLocale(resolveModel(input.resourceModel), input.locale, connection)
    }
    if (input.context && input.resourceType === 'document' && input.resourceModel && input.resourceId) {
      await assertRecordAccess({ operation: 'read', model: input.resourceModel, id: input.resourceId, ...(input.locale ? { locale: input.locale } : {}), context: input.context }, connection)
    }
    if (input.action !== undefined && (!input.action.trim() || input.action.length > 160)) throw new OperationError('INVALID_OPERATION', 'Activity action must contain 1–160 characters.')
    if (input.changedField !== undefined && (!input.changedField.trim() || input.changedField.length > 240)) throw new OperationError('INVALID_OPERATION', 'Activity changedField must contain 1–240 characters.')
    if (input.fieldIdentity && (!input.fieldIdentity.length || input.fieldIdentity.length > 32 ||
        !input.fieldIdentity.every(segment => /^[A-Za-z][A-Za-z0-9]{0,119}$/.test(segment) || /^@(?:itm|blk)_[0-9a-hjkmnp-tv-z]{26}$/.test(segment)))) {
      throw new OperationError('INVALID_OPERATION', 'Field identity must contain schema names and stable item IDs.')
    }
    const from = parseActivityDate(input.from, 'from')
    const to = parseActivityDate(input.to, 'to')
    if (from && to && from >= to) throw new OperationError('INVALID_OPERATION', 'Activity date range must have from earlier than to.')
    const { limit, offset } = plan
    const result = await connection.listOperationRecords({
      window, ...(input.resourceType ? { resourceType: input.resourceType } : {}), ...(input.resourceModel ? { resourceModel: input.resourceModel } : {}),
      ...(input.resourceId ? { resourceId: input.resourceId } : {}), ...(input.locale ? { locale: input.locale } : {}),
      ...(input.shared !== undefined ? { shared: input.shared } : {}), ...(input.action ? { action: input.action } : {}),
      ...(input.changedField ? { changedField: input.changedField } : {}), ...(input.fieldIdentity ? { fieldIdentity: input.fieldIdentity } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), limit, offset,
    })
    return { results: result.docs.map(activitySummary), pagination: result.pagination ?? pageMetadata(plan, result.docs.length, { total: result.totalDocs, prev: result.totalDocs > offset - limit, next: offset + result.docs.length < result.totalDocs }) }
  }

  const readDocuments: RunLocalTransaction = callback => {
    const adapter = requireDatabase()
    if (!adapter.readDocumentSnapshot) return withTransaction(callback)
    return adapter.readDocumentSnapshot(connection => settleTransactionWork(makeAPI(connection), tx => callback(tx, connection)))
  }
  return { api: publicAPI, withTransaction, readDocuments }
}

async function validateNativeUserReferences(
  fields: readonly CompiledField[],
  previous: Readonly<Record<string, JsonValue>>,
  next: Readonly<Record<string, JsonValue>>,
  transaction: DatabaseTransaction,
): Promise<void> {
  const collect = (source: Readonly<Record<string, JsonValue>>) => {
    const references = new Map<string, string>()
    const visit = (field: CompiledField, value: JsonValue | undefined, path: string): void => {
      if (value === undefined || value === null) return
      if (field.type === 'userReference' && field.nativeUserDirectory) {
        if (typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value)) references.set(path, value)
        else if (typeof value === 'string') throw new OperationError('INVALID_OPERATION', 'Choose an active user from the native identity directory.')
        return
      }
      if (field.type === 'group' && isRecord(value)) {
        for (const child of field.fields ?? []) visit(child, value[child.name], `${path}.${child.name}`)
      } else if (field.type === 'array' && Array.isArray(value)) {
        value.forEach((row, index) => {
          if (!isRecord(row)) return
          const identity = typeof row.id === 'string' ? `@${row.id}` : String(index)
          for (const child of field.fields ?? []) visit(child, row[child.name], `${path}.${identity}.${child.name}`)
        })
      } else if (field.type === 'blocks' && Array.isArray(value)) {
        value.forEach((row, index) => {
          if (!isRecord(row) || typeof row.type !== 'string') return
          const block = field.blocks?.find(candidate => candidate.id === row.type)
          if (!block) return
          const identity = typeof row.id === 'string' ? `@${row.id}` : String(index)
          for (const child of block.fields) visit(child, row[child.name], `${path}.${identity}.${child.name}`)
        })
      }
    }
    for (const field of fields) visit(field, source[field.name], field.name)
    return references
  }
  const oldReferences = collect(previous)
  const newReferences = collect(next)
  const additions = [...new Set([...newReferences].filter(([path, id]) => oldReferences.get(path) !== id).map(([, id]) => id))]
  if (!additions.length) return
  if (!transaction.accessControl) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Native user references require the native identity directory.')
  for (const id of additions) if (!await transaction.accessControl.isActiveUser(id)) {
    throw new OperationError('INVALID_OPERATION', 'Choose an active user from the native identity directory.')
  }
}

function validateHookData(value: Readonly<Record<string, JsonValue>>, model: string, phase: string): Record<string, JsonValue> {
  if (!isRecord(value)) throw new OperationError('INVALID_OPERATION', `${phase} hook for model "${model}" must return a data object.`)
  return { ...value }
}

function assertTypeId(value: string, prefix: 'doc'): void {
  if (!isDocumentId(value)) {
    throw new OperationError('INVALID_DOCUMENT_ID', `Expected a valid TypeID with the "${prefix}" prefix.`)
  }
}

function assertRevisionId(value: string): void {
  if (!/^rev_[0-9a-hjkmnp-tv-z]{26}$/.test(value)) throw new OperationError('INVALID_REVISION', 'Expected a revision TypeID using the "rev" prefix.')
}

function parseActivityDate(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) throw new OperationError('INVALID_OPERATION', `Activity date filter "${name}" must be a valid ISO date.`)
  return parsed.toISOString()
}

function resolveStage(model: CompiledModel, stage: 'draft' | 'published' | undefined): 'draft' | 'published' {
  if (stage !== undefined && stage !== 'draft' && stage !== 'published') throw new OperationError('INVALID_OPERATION', `Unknown document stage "${String(stage)}".`)
  return model.publishing ? stage ?? 'draft' : 'draft'
}

async function lockVersion(connection: DatabaseTransaction, model: string, id: string, expectedVersion?: number): Promise<number> {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion! < 1) throw new OperationError('CONCURRENCY_CONFLICT', `A valid expectedVersion is required when changing document "${id}".`)
  const actual = await connection.lockLifecycleDocument({ model, id })
  if (actual !== expectedVersion) throw new OperationError('CONCURRENCY_CONFLICT', `Document "${id}" has changed: expected version ${expectedVersion}, current version is ${actual}.`)
  return actual
}

async function validatePublication(model: CompiledModel, data: Readonly<Record<string, JsonValue>>, richText: RichTextFeatureRegistry | undefined,
  validateCustomField: (field: CompiledField, value: JsonValue, path: string) => import("../errors.js").OperationMessage | undefined,
  documentId: string, locale: string | undefined, conditional: boolean, runtime?: ValidationRuntime): Promise<void> {
  try { await validateCandidate(model, data, 'publish', locale, undefined, runtime) }
  catch (error) {
    const validationIssues = error instanceof OperationError ? error.validationIssues ?? [] : []
    const issues = validationIssues.flatMap(item => {
      const path = item.path.replace(/^document\./, '')
      const field = path ? stableFieldPath(data, path) : undefined
      if (!field) return []
      const localized = localizedFields(model.fields).some(candidate => field === candidate.path || field.startsWith(`${candidate.path}.`) || field.startsWith(`${candidate.path}[`) || candidate.path.startsWith(`${field}.`))
      return [{ documentId, field, scope: localized ? 'localized' as const : 'shared' as const,
        ...(localized && locale ? { locale } : {}), code: 'INVALID_FIELD' as const,
        validation: { path: field, reason: 'invalid' as const, literalMessage: item.message }, message: item.message }]
    })
    throw new OperationError('PUBLICATION_VALIDATION_ERROR', 'Resolve the publication validation issues.', {
      cause: error, issues,
      ...(error instanceof OperationError && error.validationIssues ? { validationIssues: error.validationIssues } : {}),
    })
  }
  if (conditional) {
    const issues = [
      ...localizationReadiness(model.fields, data, { documentId, scope: 'shared', richText, validateCustomField }).issues,
      ...localizationReadiness(model.fields, data, { documentId, ...(locale ? { locale } : {}), scope: 'localized', richText, validateCustomField }).issues,
    ]
    if (issues.length) throw new OperationError('PUBLICATION_VALIDATION_ERROR', 'Resolve the publication validation issues.', { issues })
  }
  try { splitAndValidateDocument(model.fields, data, { complete: true, publication: true, defaults: false, allowGenerated: true, richText, validateCustomField, normalizeRichTextIds: false, respectConditions: conditional }) }
  catch (error) {
    const validation = error instanceof OperationError ? error.validation : undefined
    const rawPath = validation?.path.replace(/^document\./, '')
    const field = rawPath && stableFieldPath(data, rawPath)
    const localized = field && localizedFields(model.fields).some(candidate => field === candidate.path || field.startsWith(`${candidate.path}.`) || field.startsWith(`${candidate.path}[`) || candidate.path.startsWith(`${field}.`))
    const issues: import("../errors.js").FieldIssue[] = field ? [{ documentId, field, scope: localized ? 'localized' : 'shared',
      ...(localized && locale ? { locale } : {}), code: validation?.reason === 'required' ? 'REQUIRED_FIELD' : 'INVALID_FIELD',
      ...(validation ? { validation: { ...validation, path: field } } : {}),
      message: error instanceof OperationError ? error.message.replace(/^\[[A-Z_]+\] /, '') : 'Check this value.' }] : []
    throw new OperationError('PUBLICATION_VALIDATION_ERROR', 'Resolve the publication validation issues.', {
      cause: error, issues,
      ...(error instanceof OperationError && error.validationIssues ? { validationIssues: error.validationIssues } : {}),
    })
  }
}

function capitalize(value: string): string { return value[0]!.toUpperCase() + value.slice(1) }
function integrityPage(value = 1): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000) throw new OperationError('QUERY_VALIDATION_ERROR', 'Integrity page must be between 1 and 1000.')
  return value
}

function permissionSegment(value: string): string {
  let segment = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  if (!/^[a-z]/.test(segment)) segment = `x-${segment}`
  return segment
}

function uniqueIssues<T extends import("../errors.js").FieldIssue>(issues: readonly T[]): T[] {
  return [...new Map(issues.map(issue => [JSON.stringify([issue.scope, issue.locale, issue.field, issue.code, issue.message, 'ruleId' in issue ? issue.ruleId : null]), issue])).values()]
}

function combinePredicates(...predicates: readonly (DatabasePredicate | undefined)[]): DatabasePredicate | undefined {
  const present = predicates.filter((predicate): predicate is DatabasePredicate => predicate !== undefined)
  if (present.length === 0) return undefined
  if (present.length === 1) return present[0]
  return { kind: 'and', predicates: present }
}

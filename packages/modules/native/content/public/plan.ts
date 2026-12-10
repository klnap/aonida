import { CONTENT_QUERY_LIMITS, ContentError } from './types.js'
import type {
  ContentDraftGrant, ContentExecutionContext, ContentNestedSelect, ContentOperation,
  ContentPagination, ContentPlannedQuery, ContentPredicate, ContentProjection, ContentProjectionField,
  ContentQueryPlan, ContentSelect, ContentSort, ContentWhere,
} from './types.js'
import type { CompiledField, CompiledModel, CompiledSchema } from '../../../../runtime/src/schema.js'
import type { ContentFieldAccess, ContentFilterOperator, ContentMediaField, JsonValue } from '../../../../runtime/src/types.js'
import { isDocumentId } from '../../../../runtime/src/identity.js'
import { canonicalLocaleCode, effectiveModelLocales } from '../../localization/localization.js'
import { compareDecimals, normalizeBigInteger, normalizeDecimal } from '../../../../runtime/src/exact-number.js'
import type { ProjectLocalizationState } from '../../../../runtime/src/database/types.js'

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor'])
const filterOperators = new Set<ContentFilterOperator>(['equals', 'notEquals', 'in', 'contains', 'startsWith', 'endsWith', 'gt', 'gte', 'lt', 'lte', 'exists'])
const scalarTypes = new Set(['text', 'textarea', 'identifier', 'number', 'bigInteger', 'decimal', 'checkbox', 'select', 'date', 'datetime'])

export function createContentQueryPlan(
  schema: CompiledSchema,
  input: unknown,
  context: ContentExecutionContext = {},
): ContentQueryPlan {
  if (!isRecord(input)) invalid('Request body must be an object.')
  if (measureInput(input) > CONTENT_QUERY_LIMITS.aggregateRequestNodes) limited('request', CONTENT_QUERY_LIMITS.aggregateRequestNodes)
  if (measureSelectionFields(input) > CONTENT_QUERY_LIMITS.aggregateFields) limited('select', CONTENT_QUERY_LIMITS.aggregateFields)
  validateDraftRequest(input, context.draftGrant)
  const composite = Object.hasOwn(input, 'queries')
  if (Object.hasOwn(input, 'draft') && typeof input.draft !== 'boolean') invalid('draft must be a boolean.', undefined, 'draft')
  if (Object.hasOwn(input, 'locale') && input.locale !== undefined && typeof input.locale !== 'string') invalid('locale must be a string.', undefined, 'locale')
  if (composite) {
    if (Object.keys(input).some(key => !['queries', 'locale', 'draft'].includes(key))) invalid('Composite request contains operation fields.')
    const queries = input.queries
    if (!isRecord(queries) || !isPlainRecord(queries)) invalid('queries must be an object.')
    const entries = Object.entries(queries)
    if (!entries.length || entries.length > CONTENT_QUERY_LIMITS.compositeQueries) limited('queries', CONTENT_QUERY_LIMITS.compositeQueries)
    const keys = new Set<string>()
    const planned = entries.map(([key, query]) => {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(key) || forbiddenKeys.has(key) || keys.has(key)) invalid('Invalid composite result key.', key)
      keys.add(key)
      if (!isRecord(query) || Object.hasOwn(query, 'queries')) invalid('Nested Composite Queries are not supported.', key)
      if (Object.hasOwn(query, 'draft')) invalid('Composite draft context is declared once at the top level.', key, 'draft')
      const locale = Object.hasOwn(query, 'locale') ? query.locale : input.locale
      const draft = input.draft === true
      return normalizeQuery(schema, query, { locale, draft, key }, context.draftGrant)
    })
    enforceProjectionBudget(planned)
    return { composite: true, queries: planned }
  }
  if (Object.hasOwn(input, 'locale') === false && Object.hasOwn(input, 'draft') === false) {
    // The operation object is intentionally the entire ordinary request.
  }
  const query = normalizeQuery(schema, input, {
    locale: input.locale, draft: input.draft === true,
  }, context.draftGrant)
  enforceProjectionBudget([query])
  return { composite: false, queries: [query] }
}


function enforceProjectionBudget(queries: readonly ContentPlannedQuery[]): void {
  const cost = queries.reduce((total, query) => total + projectionBudget(query.projection, query.operation === 'find' ? query.pagination?.limit ?? 20 : query.operation === 'count' ? 0 : 1), 0)
  if (cost > CONTENT_QUERY_LIMITS.relationExpansions) {
    throw new ContentError(422, 'QUERY_LIMIT', 'Projected structured content and relationships exceed the aggregate request budget.', { limit: CONTENT_QUERY_LIMITS.relationExpansions })
  }
}

function projectionBudget(projection: ContentProjection | undefined, parents: number, depth = 1): number {
  if (!projection || parents === 0) return 0
  if (depth > CONTENT_QUERY_LIMITS.relationDepth + CONTENT_QUERY_LIMITS.selectionDepth) return CONTENT_QUERY_LIMITS.relationExpansions + 1
  let total = 0
  for (const item of projection.fields) {
    if (item.mode === 'hierarchy' && item.hierarchyOperation !== 'path') {
      const perParent = item.hierarchyOperation === 'parent' ? 1 : item.limit ?? CONTENT_QUERY_LIMITS.nestedLimit + 1
      const children = parents * perParent
      total += children + projectionBudget(item.projection, children, depth + 1)
    } else if (item.mode === 'relation') {
      const perParent = item.field?.hasMany ? item.limit ?? CONTENT_QUERY_LIMITS.nestedLimit + 1 : 1
      const children = parents * perParent
      total += children + projectionBudget(item.projection, children, depth + 1)
    } else if (item.mode === 'nested' && item.field?.type === 'group') {
      total += projectionBudget(item.projection, parents, depth + 1)
    } else if (item.mode === 'nested' && item.field?.type === 'array') {
      const children = parents * (item.limit ?? 201)
      total += children + projectionBudget(item.projection, children, depth + 1)
    } else if (item.mode === 'nested' && item.field?.type === 'blocks') {
      const children = parents * 201
      total += children + Math.max(0, ...Object.values(item.blocks ?? {}).map(block => projectionBudget(block, children, depth + 1)))
    }
    if (total > CONTENT_QUERY_LIMITS.relationExpansions) return total
  }
  return total
}

function normalizeQuery(
  schema: CompiledSchema,
  request: Record<string, unknown>,
  inherited: { locale?: unknown; draft: boolean; key?: string },
  grant?: ContentDraftGrant,
): ContentPlannedQuery {
  const input = request
  const declaration = input.operation
  if (declaration !== undefined && (typeof declaration !== 'string' || !['find', 'findOne', 'findById', 'singleton', 'count'].includes(declaration))) {
    invalid('Unsupported operation.', inherited.key, 'operation')
  }
  const hasCollection = Object.hasOwn(input, 'collection')
  const hasSingleton = Object.hasOwn(input, 'singleton')
  if (hasCollection === hasSingleton) invalid('Specify exactly one collection or singleton target.', inherited.key)
  const target = hasCollection ? 'collection' : 'singleton'
  const modelId = input[target]
  if (typeof modelId !== 'string' || !modelId) invalid('The content target must be a model identifier.', inherited.key, target)
  const operation = (declaration ?? (hasSingleton ? 'singleton' : 'find')) as ContentOperation
  if ((operation === 'singleton') !== hasSingleton || operation !== 'findById' && input.id !== undefined) {
    invalid('Operation declaration conflicts with its target.', inherited.key)
  }
  const model = schema.models.find(candidate => candidate.id === modelId && candidate.contentPublic)
  if (!model) throw new ContentError(404, 'UNKNOWN_MODEL', 'Content model is unavailable.', { queryKey: inherited.key })
  if (model.singleton !== hasSingleton) invalid('Target does not match the model type.', inherited.key)
  validateOperationOptions(input, operation, inherited.key)
  const localeInput = Object.hasOwn(input, 'locale') ? input.locale : inherited.locale
  const locale = normalizeLocale(schema, localeInput, inherited.key)
  const draft = input.draft === undefined ? inherited.draft : input.draft
  if (typeof draft !== 'boolean') invalid('draft must be a boolean.', inherited.key)
  if (draft && !grant) throw new ContentError(401, 'DRAFT_UNAUTHORIZED', 'Draft content requires a valid trusted preview grant.', { path: 'draft', queryKey: inherited.key })
  if (operation === 'findById' && !isDocumentId(input.id)) {
    throw new ContentError(400, 'INVALID_REQUEST', 'Logical document id is invalid.', { path: 'id', queryKey: inherited.key })
  }

  const where = input.where === undefined ? undefined : parseWhere(schema, model, input.where, inherited.key)
  const search = input.search === undefined ? undefined : parseSearch(model, input.search, inherited.key)
  const sort = parseSort(model, input.sort, inherited.key)
  const order = parseOrder(schema, model, input.order, inherited.key)
  if (order && sort.length) invalid('Choose ranking order or field sort, not both.', inherited.key, 'order')
  const pagination = parsePagination(input.pagination, operation, inherited.key)
  const projection = operation === 'count' ? undefined : parseProjection(schema, model, input.select, inherited.key)
  return {
    ...(inherited.key ? { key: inherited.key } : {}), operation, model,
    ...(operation === 'findById' ? { id: input.id as string } : {}),
    ...(locale ? { locale } : {}), draft, ...(where ? { where } : {}), ...(search !== undefined ? { search } : {}),
    sort, ...(order ? { order } : {}), ...(search !== undefined ? { searchFields: publicSearchFields(model) } : {}), ...(projection ? { projection } : {}), ...(pagination ? { pagination } : {}),
  }
}

function validateOperationOptions(input: Record<string, unknown>, operation: ContentOperation, key?: string): void {
  const common = new Set(['operation', 'collection', 'singleton', 'id', 'locale', 'draft', 'where', 'search', 'select', 'sort', 'order', 'pagination'])
  for (const name of Object.keys(input)) if (!common.has(name) || forbiddenKeys.has(name)) invalid('Unknown query option.', key, name)
  if (operation === 'findById' && ['where', 'search', 'sort', 'pagination'].some(name => input[name] !== undefined)) invalid('findById does not accept filters, search, sort or pagination.', key)
  if (operation !== 'find' && input.order !== undefined) invalid('Ranking order is available only for find operations.', key, 'order')
  if (operation === 'findOne' && ['sort', 'pagination'].some(name => input[name] !== undefined)) invalid('findOne does not accept sort or pagination.', key)
  if (operation === 'singleton' && ['where', 'search', 'sort', 'pagination'].some(name => input[name] !== undefined)) invalid('singleton does not accept filters, search, sort or pagination.', key)
  if (operation === 'count' && ['select', 'sort', 'pagination'].some(name => input[name] !== undefined)) invalid('count does not accept selection, sort or pagination.', key)
}

function parseOrder(schema: CompiledSchema, model: CompiledModel, value: unknown, key?: string): ContentPlannedQuery['order'] {
  if (value === undefined) return undefined
  if (!model.orderable) throw new ContentError(400, 'INVALID_ORDER', 'This collection does not support manual ordering.', { path: 'order', queryKey: key })
  if (!isRecord(value) || !isPlainRecord(value)) invalid('order must select a supported ranking.', key, 'order')
  if (value.scope === 'global') {
    if (Object.keys(value).some(name => name !== 'scope')) invalid('Global order does not accept context options.', key, 'order')
    return { scope: 'global' }
  }
  if (value.scope !== 'context' || typeof value.relationship !== 'string' || typeof value.contextId !== 'string' || !isDocumentId(value.contextId)) {
    invalid('Context order requires a relationship and valid context document id.', key, 'order')
  }
  if (Object.keys(value).some(name => !['scope', 'relationship', 'contextId'].includes(name))) invalid('Unknown context order option.', key, 'order')
  const outgoing = model.fields.find(field => field.type === 'relationship' && field.name === value.relationship && field.relationTo && field.content?.public && !field.path.includes('.') && !field.path.includes('[]'))
  const [incomingId, incomingName, ...extra] = value.relationship.split('.')
  const incomingModel = !extra.length && incomingName ? schema.models.find(candidate => candidate.id === incomingId && candidate.contentPublic) : undefined
  const incomingField = incomingModel?.fields.find(field => field.type === 'relationship' && field.name === incomingName && field.relationTo === model.id && field.inverse && field.content?.public && !field.path.includes('.') && !field.path.includes('[]'))
  const source = outgoing ? `out:${model.id}:${outgoing.path}` : incomingModel && incomingField ? `in:${incomingModel.id}:${incomingField.path}` : undefined
  if (!source) throw new ContentError(400, 'INVALID_ORDER', 'The requested relationship cannot define a ranking for this collection.', { path: 'order.relationship', queryKey: key })
  return { scope: 'context', relationship: source, contextId: value.contextId }
}

function normalizeLocale(schema: CompiledSchema, value: unknown, key?: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new ContentError(400, 'INVALID_LOCALE', 'Content locale is unavailable.', { path: 'locale', queryKey: key })
  try { return canonicalLocaleCode(value) }
  catch { throw new ContentError(400, 'INVALID_LOCALE', 'Content locale is unavailable.', { path: 'locale', queryKey: key }) }
}

/** Resolve omitted locales and validate explicit locales against one operation-scoped registry snapshot. */
export function resolveContentPlanLocales(plan: ContentQueryPlan, state: ProjectLocalizationState): ContentQueryPlan {
  const defaultLocale = state.defaultLocale
  if (!state.initialized || !defaultLocale) throw new ContentError(503, 'INTERNAL_ERROR', 'The CMS project has not been initialized.')
  const registered = new Set(state.locales.map(locale => locale.code))
  return {
    ...plan,
    queries: plan.queries.map(query => {
      if (query.model.localization === 'none') {
        if (query.locale !== undefined) throw new ContentError(400, 'INVALID_LOCALE', 'This content model does not support a locale.', { path: 'locale', queryKey: query.key })
        return query
      }
      const locale = query.locale ?? defaultLocale
      if (!registered.has(locale)) throw new ContentError(400, 'INVALID_LOCALE', 'Content locale is unavailable.', { path: 'locale', queryKey: query.key })
      if (!effectiveModelLocales(query.model, state).includes(locale)) {
        if (query.locale === undefined) throw new ContentError(400, 'MODEL_LOCALE_REQUIRED', 'The global default locale is not available for this model; request an explicit applicable locale.', { path: 'locale', queryKey: query.key })
        throw new ContentError(400, 'MODEL_LOCALE_UNAVAILABLE', 'This registered locale is not available for the requested model.', { path: 'locale', queryKey: query.key })
      }
      return { ...query, locale }
    }),
  }
}

function parseSearch(model: CompiledModel, value: unknown, key?: string): string {
  if (typeof value !== 'string' || value.length > CONTENT_QUERY_LIMITS.searchLength || value.includes('\0') ||
      (value.match(/[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0) > CONTENT_QUERY_LIMITS.searchTerms) {
    throw new ContentError(400, 'INVALID_REQUEST', 'Search text exceeds the supported query limits.', { path: 'search', limit: CONTENT_QUERY_LIMITS.searchLength, queryKey: key })
  }
  if (!model.search) throw new ContentError(400, 'INVALID_REQUEST', 'Search is unavailable for this model.', { path: 'search', queryKey: key })
  const eligible = publicSearchFields(model).length > 0
  if (!eligible) throw new ContentError(400, 'INVALID_REQUEST', 'Search is unavailable for this model.', { path: 'search', queryKey: key })
  return value
}

export function publicSearchFields(model: CompiledModel) {
  if (!model.search) return []
  return model.search.fields.filter(searchField => {
    let fields = model.fields
    let lastField: CompiledField | undefined
    for (let index = 0; index < searchField.steps.length; index++) {
      const step = searchField.steps[index]!
      if ('field' in step) {
        lastField = fields.find(candidate => candidate.name === step.field)
        if (!lastField) return false
        const isLeaf = searchField.steps.slice(index + 1).every(next => !('field' in next))
        if (isLeaf) {
          if (!isPublicContentField(lastField, 'search') || lastField.type === 'richText' && lastField.richTextFeatures?.length) return false
        } else if (!isPublicContentField(lastField)) return false
        fields = lastField.fields ?? []
      } else if ('block' in step) {
        const block = lastField?.blocks?.find(candidate => candidate.id === step.block)
        if (!block) return false
        fields = block.fields
      }
    }
    return true
  })
}

function parseSort(model: CompiledModel, value: unknown, key?: string): ContentSort[] {
  if (value === undefined) return []
  const entries = typeof value === 'string' ? [value] : value
  if (!Array.isArray(entries) || !entries.length || entries.length > CONTENT_QUERY_LIMITS.selectionFields) invalid('sort must be a field or a non-empty field list.', key, 'sort')
  const seen = new Set<string>()
  return entries.map((entry, index) => {
    if (typeof entry !== 'string' || !entry || entry.length > 200) invalid('Invalid sort field.', key, `sort.${index}`)
    const descending = entry.startsWith('-')
    const path = (descending ? entry.slice(1) : entry).split('.')
    if (model.path && path.length === 1 && path[0] === 'path') {
      if (seen.has('path')) throw new ContentError(400, 'INVALID_SORT', 'Sort field is unavailable.', { path: `sort.${index}`, queryKey: key })
      seen.add('path')
      return { field: { name: 'path', path: 'path', type: 'text', dataType: 'string', localized: true,
        required: true, unique: false, trackChanges: false }, path, direction: descending ? 'desc' : 'asc' }
    }
    const field = fieldAt(model.fields, path)
    if (!field || !isPublicContentSortField(field) || seen.has(path.join('.'))) {
      throw new ContentError(400, 'INVALID_SORT', 'Sort field is unavailable.', { path: `sort.${index}`, queryKey: key })
    }
    seen.add(path.join('.'))
    return { field, path, direction: descending ? 'desc' : 'asc' }
  })
}

function parsePagination(value: unknown, operation: ContentOperation, key?: string): ContentPagination | undefined {
  if (value === undefined) return operation === 'find' ? { mode: 'page', page: 1, limit: 20, includeTotal: false } : undefined
  if (!isRecord(value) || !isPlainRecord(value)) invalid('pagination must be an object.', key, 'pagination')
  const mode = value.mode
  if (mode === 'page') {
    if (Object.keys(value).some(name => !['mode', 'page', 'limit', 'includeTotal'].includes(name))) invalid('Unknown page pagination option.', key, 'pagination')
    const page = value.page === undefined ? 1 : value.page
    const limit = value.limit === undefined ? 20 : value.limit
    if (!Number.isSafeInteger(page) || (page as number) < 1 || !Number.isSafeInteger(limit) || (limit as number) < 1 ||
        (page as number - 1) * (limit as number) > 100_000 || (limit as number) > CONTENT_QUERY_LIMITS.pageSize ||
        value.includeTotal !== undefined && typeof value.includeTotal !== 'boolean') {
      throw new ContentError(400, 'INVALID_PAGINATION', 'Invalid page pagination.', { path: 'pagination', limit: CONTENT_QUERY_LIMITS.pageSize, queryKey: key })
    }
    return { mode, page: page as number, limit: limit as number, includeTotal: value.includeTotal === true }
  }
  if (mode === 'cursor') {
    if (Object.keys(value).some(name => !['mode', 'after', 'limit'].includes(name))) invalid('Unknown cursor pagination option.', key, 'pagination')
    const limit = value.limit === undefined ? 20 : value.limit
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > CONTENT_QUERY_LIMITS.pageSize ||
        value.after !== undefined && (typeof value.after !== 'string' || byteLength(value.after) > CONTENT_QUERY_LIMITS.cursorBytes)) {
      throw new ContentError(400, 'INVALID_PAGINATION', 'Invalid cursor pagination.', { path: 'pagination', limit: CONTENT_QUERY_LIMITS.pageSize, queryKey: key })
    }
    return { mode, limit: limit as number, ...(value.after === undefined ? {} : { after: value.after as string }) }
  }
  throw new ContentError(400, 'INVALID_PAGINATION', 'Pagination mode must be page or cursor.', { path: 'pagination.mode', queryKey: key })
}

function parseProjection(schema: CompiledSchema, model: CompiledModel, value: unknown, key?: string): ContentProjection {
  if (value === undefined) {
    const fields = model.fields.filter(field => isPublicContentProjectionField(schema, field)).map(field => projectField(schema, model, field, undefined, key, `select.${field.name}`))
    return withComputedSources(schema, model, { fields: [{ name: 'id', mode: 'identity', identity: true }, ...fields] }, key)
  }
  if (!isRecord(value) || !isPlainRecord(value)) invalid('select must be an object.', key, 'select')
  return withComputedSources(schema, model, parseSelection(schema, model, model.fields, value as ContentSelect, key, 'select', 1, true, 0), key)
}

function withComputedSources(schema: CompiledSchema, model: CompiledModel, projection: ContentProjection, key?: string): ContentProjection {
  const selected = projection.fields.filter(item => item.field?.type === 'computed')
  if (!selected.length) return projection
  const roots = new Set<string>()
  const computedSeen = new Set<string>()
  const visit = (expression: NonNullable<CompiledField['expression']>) => {
    if (expression.op === 'field') {
      const dependency = fieldAt(model.fields, expression.path.split('.'))
      if (dependency?.type === 'computed') {
        if (!computedSeen.has(dependency.path)) { computedSeen.add(dependency.path); visit(dependency.expression!) }
      } else roots.add(expression.path.split('.')[0]!)
    }
    else if (expression.op === 'concat' || expression.op === 'coalesce' || expression.op === 'and' || expression.op === 'or') expression.values.forEach(visit)
    else if ('left' in expression) { visit(expression.left); visit(expression.right) }
    else if (expression.op === 'not') visit(expression.value)
    else if (expression.op === 'if') { visit(expression.condition); visit(expression.then); visit(expression.else) }
    else if (expression.op === 'aggregate') roots.add(expression.relation.split('.')[0]!)
  }
  selected.forEach(item => visit(item.field!.expression!))
  const sources: ContentProjectionField[] = []
  for (const root of roots) {
    const field = model.fields.find(candidate => candidate.name === root)
    if (!field || !(field.type === 'primitiveList' ? isPublicContentField(field) : isPublicContentProjectionField(schema, field))) throw new ContentError(400, 'INVALID_SELECTION', 'A computed field dependency is unavailable.', { path: `select.${root}`, queryKey: key })
    if (field.type === 'computed') continue
    const projected = field.type === 'primitiveList'
      ? { name: field.name, field, mode: 'value' as const }
      : projectField(schema, model, field, undefined, key, `select.${root}`)
    sources.push({ ...projected, name: `__aonida_computed_source_${sources.length}`, computedSourcePath: root })
  }
  return { fields: [...projection.fields, ...sources] }
}

function parseSelection(schema: CompiledSchema, model: CompiledModel, fields: readonly CompiledField[], input: ContentSelect,
  key: string | undefined, path: string, depth: number, allowIdentity = false, relationDepth = 0): ContentProjection {
  if (depth > CONTENT_QUERY_LIMITS.selectionDepth) limited(path, CONTENT_QUERY_LIMITS.selectionDepth, key)
  const entries = Object.entries(input)
  if (entries.length > CONTENT_QUERY_LIMITS.selectionFields) limited(path, CONTENT_QUERY_LIMITS.selectionFields, key)
  const output: ContentProjectionField[] = []
  for (const [name, selection] of entries) {
    if (forbiddenKeys.has(name)) invalid('Unsafe selection key.', key, `${path}.${name}`)
    if (name.startsWith('$')) invalid('Unsupported selection directive.', key, `${path}.${name}`)
    if (name === 'id' && allowIdentity) {
      if (selection !== true) invalid('Logical id selection must be true.', key, `${path}.id`)
      output.push({ name, mode: 'identity', identity: true })
      continue
    }
    if (fields === model.fields && ((model.path && name === 'path') ||
      (model.hierarchy && ['parent', 'children', 'ancestors', 'descendants'].includes(name)))) {
      output.push(projectHierarchyField(schema, model, name as 'path' | 'parent' | 'children' | 'ancestors' | 'descendants',
        selection, key, `${path}.${name}`, depth, relationDepth))
      continue
    }
    if (model.hierarchy) {
      const inverse = schema.models.flatMap(source => source.fields
        .filter(field => field.type === 'relationship' && field.relationTo === model.id && field.inverse === name)
        .map(field => ({ source, field })))[0]
      if (inverse && !fields.some(field => field.name === name)) {
        output.push(projectInverseField(schema, model, name, inverse.source, inverse.field, selection, key,
          `${path}.${name}`, depth, relationDepth))
        continue
      }
    }
    const field = fields.find(candidate => candidate.name === name)
    if (!field || !isPublicContentProjectionField(schema, field)) throw new ContentError(400, 'INVALID_SELECTION', 'Selected field is unavailable.', { path: `${path}.${name}`, queryKey: key })
    if (field.type === 'computed' && fields !== model.fields) throw new ContentError(400, 'INVALID_SELECTION', 'Public virtual computed fields must be declared at the model root.', { path: `${path}.${name}`, queryKey: key })
    if (selection !== true && (!isRecord(selection) || !isPlainRecord(selection))) invalid('Field selection must be true or an object.', key, `${path}.${name}`)
    output.push(projectField(schema, model, field, selection === true ? undefined : selection as ContentNestedSelect, key, `${path}.${name}`, depth + 1, relationDepth))
  }
  if (!entries.length) invalid('select must contain at least one field.', key, path)
  return { fields: output }
}

function projectField(schema: CompiledSchema, model: CompiledModel, field: CompiledField, selection: ContentNestedSelect | undefined,
  key?: string, path = field.name, depth = 1, relationDepth = 0): ContentProjectionField {
  if (field.type === 'assetUsage') {
    const allowed = field.content?.media ?? []
    if (!selection) return { name: field.name, field, mode: 'media', media: [...allowed] }
    const media = Object.keys(selection)
    if (!media.length || media.some(name => !allowed.includes(name as ContentMediaField) || forbiddenKeys.has(name) || selection[name] !== true)) invalid('Invalid asset usage projection. Select each explicitly public media property with true.', key, path)
    return { name: field.name, field, mode: 'media', media }
  }
  if (field.type === 'relationship') {
    if (!field.relationTo) invalid('Relationship target is unavailable.', key, path)
    const target = schema.models.find(candidate => candidate.id === field.relationTo && candidate.contentPublic)
    if (!target) throw new ContentError(400, 'INVALID_SELECTION', 'Related content is unavailable.', { path, queryKey: key })
    if (!selection) return { name: field.name, field, mode: 'relation', target, projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } }
    if (relationDepth >= CONTENT_QUERY_LIMITS.relationDepth) limited(path, CONTENT_QUERY_LIMITS.relationDepth, key)
    const { directives, fields } = splitNested(selection)
    const projection = parseSelection(schema, target, target.fields, fields, key, path, depth, true, relationDepth + 1)
    const where = directives.$where === undefined ? undefined : parseWhere(schema, target, directives.$where, key, path + '.$where')
    const sort = directives.$sort === undefined ? undefined : parseSort(target, directives.$sort, key)
    const limit = directives.$limit === undefined ? undefined : normalizeNestedLimit(directives.$limit, key, path)
    if (directives.scope !== undefined) invalid('Relation scope is available only for hierarchy inverse relations.', key, `${path}.scope`)
    if (!field.hasMany && (where || sort?.length || limit !== undefined || directives.scope !== undefined)) invalid('Nested query directives require a to-many relationship.', key, path)
    return { name: field.name, field, mode: 'relation', target, projection, ...(where ? { where } : {}),
      ...(sort ? { sort } : {}), ...(limit === undefined ? {} : { limit }) }
  }
  if (field.type === 'richText') {
    if (selection && (Object.keys(selection).length !== 1 || selection.toc !== true)) {
      invalid('Rich Text selection supports only toc: true.', key, path)
    }
    return { name: field.name, field, mode: 'value', ...(selection?.toc === true ? { toc: true } : {}) }
  }
  if (field.type === 'table') {
    if (selection) invalid('Structured tables must be selected as a complete field.', key, path)
    return { name: field.name, field, mode: 'value' }
  }
  if (field.type === 'group' || field.type === 'array') {
    const publicChildren = (field.fields ?? []).filter(child => child.type !== 'computed' && isPublicContentProjectionField(schema, child))
    let childSelection: ContentSelect | undefined
    let limit: number | undefined
    if (field.type === 'array' && selection) {
      const { directives, fields } = splitNested(selection)
      if (directives.$where || directives.$sort || directives.scope) invalid('Arrays support only the $limit projection directive.', key, path)
      limit = directives.$limit === undefined ? undefined : normalizeNestedLimit(directives.$limit, key, path)
      childSelection = fields
    } else {
      if (field.type === 'group' && selection && Object.keys(selection).some(name => name.startsWith('$'))) {
        invalid('Groups do not accept query directives.', key, path)
      }
      childSelection = (selection as ContentSelect | undefined) ?? Object.fromEntries(publicChildren.map(child => [child.name, true]))
    }
    const projection = publicChildren.length || selection ? parseSelection(schema, model, field.fields ?? [], childSelection as ContentSelect, key, path, depth, false, relationDepth)
      : { fields: [] }
    return { name: field.name, field, mode: 'nested', projection, ...(limit === undefined ? {} : { limit }) }
  }
  if (field.type === 'blocks') {
    if (!selection) {
      const blocks: Record<string, ContentProjection> = Object.create(null) as Record<string, ContentProjection>
      for (const block of field.blocks ?? []) {
        const publicFields = block.fields.filter(child => isPublicContentProjectionField(schema, child))
        if (publicFields.length) blocks[block.id] = parseSelection(schema, model, block.fields, Object.fromEntries(publicFields.map(child => [child.name, true])), key, `${path}.$on.${block.id}`, depth, false, relationDepth)
      }
      return { name: field.name, field, mode: 'nested', blocks }
    }
    const directives = selection.$on
    if (!directives || !isRecord(directives) || !isPlainRecord(directives) || Object.keys(selection).some(name => name !== '$on')) invalid('Blocks require a type-specific $on selection.', key, path)
    const blocks: Record<string, ContentProjection> = Object.create(null) as Record<string, ContentProjection>
    for (const [blockId, selected] of Object.entries(directives)) {
      const block = field.blocks?.find(candidate => candidate.id === blockId)
      if (!block || !isRecord(selected) || !isPlainRecord(selected)) throw new ContentError(400, 'INVALID_SELECTION', 'Block type is unavailable.', { path: `${path}.$on.${blockId}`, queryKey: key })
      blocks[blockId] = parseSelection(schema, model, block.fields, selected as ContentSelect, key, `${path}.$on.${blockId}`, depth + 1, false, relationDepth)
    }
    if (!Object.keys(blocks).length) invalid('At least one block type must be selected.', key, path)
    return { name: field.name, field, mode: 'nested', blocks }
  }
  const safeMoney = field.type === 'money' || (field.type === 'computed' || field.type === 'generated') && field.resultType === 'money'
  if (field.dataType === 'json' && !safeMoney || field.type === 'mediaFraming') invalid('This field does not have a safe public projection.', key, path)
  if (selection) invalid('Scalar field selection must be true.', key, path)
  return { name: field.name, field, mode: 'value' }
}

function projectHierarchyField(schema: CompiledSchema, model: CompiledModel,
  operation: 'path' | 'parent' | 'children' | 'ancestors' | 'descendants', selection: true | ContentNestedSelect,
  key: string | undefined, path: string, depth: number, relationDepth: number): ContentProjectionField {
  if (operation === 'path') {
    if (!model.path) throw new ContentError(400, 'INVALID_SELECTION', 'A path is unavailable for this collection.', { path, queryKey: key })
    if (selection !== true) invalid('Generated paths do not accept nested selection.', key, path)
    return { name: 'path', mode: 'hierarchy', hierarchyOperation: 'path' }
  }
  if (!selection || selection === true) {
    return { name: operation, mode: 'hierarchy', hierarchyOperation: operation, target: model,
      projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } }
  }
  if (relationDepth >= CONTENT_QUERY_LIMITS.relationDepth) limited(path, CONTENT_QUERY_LIMITS.relationDepth, key)
  const { directives, fields } = splitNested(selection)
  if (directives.scope) invalid('Relation scope is not available on hierarchy traversal fields.', key, `${path}.scope`)
  const projection = parseSelection(schema, model, model.fields, fields, key, path, depth + 1, true, relationDepth + 1)
  const where = directives.$where === undefined ? undefined : parseWhere(schema, model, directives.$where, key, path + '.$where')
  if (directives.$sort !== undefined) invalid('Hierarchy traversal order follows the stored hierarchy.', key, path)
  const limit = directives.$limit === undefined ? undefined : normalizeNestedLimit(directives.$limit, key, path)
  if (['parent', 'ancestors'].includes(operation) && (where || limit !== undefined)) {
    invalid('Nested query directives are supported only for children and descendants.', key, path)
  }
  return { name: operation, mode: 'hierarchy', hierarchyOperation: operation, target: model, projection,
    ...(where ? { where } : {}), ...(limit === undefined ? {} : { limit }) }
}

function projectInverseField(schema: CompiledSchema, model: CompiledModel, name: string, target: CompiledModel,
  field: CompiledField, selection: true | ContentNestedSelect, key: string | undefined, path: string, depth: number,
  relationDepth: number): ContentProjectionField {
  if (!field.content?.public || !target.contentPublic) throw new ContentError(400, 'INVALID_SELECTION', 'Related content is unavailable.', { path, queryKey: key })
  if (selection === true) return { name, field, mode: 'hierarchy', hierarchyOperation: 'inverse', hierarchyScope: 'direct', target,
    projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } }
  if (relationDepth >= CONTENT_QUERY_LIMITS.relationDepth) limited(path, CONTENT_QUERY_LIMITS.relationDepth, key)
  const { directives, fields } = splitNested(selection)
  const projection = parseSelection(schema, target, target.fields, fields, key, path, depth + 1, true, relationDepth + 1)
  const where = directives.$where === undefined ? undefined : parseWhere(schema, target, directives.$where, key, path + '.$where')
  const sort = directives.$sort === undefined ? undefined : parseSort(target, directives.$sort, key)
  const limit = directives.$limit === undefined ? undefined : normalizeNestedLimit(directives.$limit, key, path)
  const scope = directives.scope ?? 'direct'
  if (scope === 'subtree' && !model.hierarchy) invalid('Subtree scope requires a hierarchical source.', key, `${path}.scope`)
  return { name, field, mode: 'hierarchy', hierarchyOperation: 'inverse', hierarchyScope: scope, target, projection,
    ...(where ? { where } : {}), ...(sort ? { sort } : {}), ...(limit === undefined ? {} : { limit }) }
}

function splitNested(input: ContentNestedSelect): { directives: { $where?: ContentWhere; $sort?: string | readonly string[]; $limit?: number; scope?: 'direct' | 'subtree' }; fields: ContentSelect } {
  const directives: { $where?: ContentWhere; $sort?: string | readonly string[]; $limit?: number; scope?: 'direct' | 'subtree' } = {}
  const fields: Record<string, true | ContentNestedSelect> = Object.create(null) as Record<string, true | ContentNestedSelect>
  for (const [name, value] of Object.entries(input)) {
    if (name === '$where') {
      if (!isRecord(value) || !isPlainRecord(value)) invalid('Nested $where must be an object.', undefined, name)
      directives.$where = value as ContentWhere
    } else if (name === '$sort') {
      if (typeof value !== 'string' && (!Array.isArray(value) || !value.every(item => typeof item === 'string'))) invalid('Nested $sort is invalid.', undefined, name)
      directives.$sort = value as string | readonly string[]
    } else if (name === '$limit') {
      if (typeof value !== 'number') invalid('Nested $limit must be an integer.', undefined, name)
      directives.$limit = value
    } else if (name === 'scope') {
      if (value !== 'direct' && value !== 'subtree') invalid('Relation scope must be direct or subtree.', undefined, name)
      directives.scope = value
    } else fields[name] = value as true | ContentNestedSelect
  }
  return { directives, fields }
}

function normalizeNestedLimit(value: number, key: string | undefined, path: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > CONTENT_QUERY_LIMITS.nestedLimit) {
    throw new ContentError(400, 'QUERY_LIMIT', 'Nested relationship limit is invalid.', { path: `${path}.$limit`, limit: CONTENT_QUERY_LIMITS.nestedLimit, queryKey: key })
  }
  return value
}

function parseWhere(schema: CompiledSchema, model: CompiledModel, value: unknown, key?: string, path = 'where'): ContentPredicate {
  if (!isRecord(value) || !isPlainRecord(value)) invalid('where must be an object.', key, path)
  let count = 0
  const parse = (fields: readonly CompiledField[], owner: CompiledModel, node: Record<string, unknown>, currentPath: string, depth: number, allowIdentity: boolean): ContentPredicate => {
    count += Object.keys(node).length
    if (depth > CONTENT_QUERY_LIMITS.filterDepth || count > CONTENT_QUERY_LIMITS.filterNodes) limited(currentPath, depth > CONTENT_QUERY_LIMITS.filterDepth ? CONTENT_QUERY_LIMITS.filterDepth : CONTENT_QUERY_LIMITS.filterNodes, key)
    const parts: ContentPredicate[] = []
    for (const [name, condition] of Object.entries(node)) {
      if (forbiddenKeys.has(name)) invalid('Unsafe filter key.', key, `${currentPath}.${name}`)
      if (allowIdentity && owner.path && name === 'path') {
        const values = parseOperators(condition, ['equals'], `${currentPath}.path`, key)
        for (const [, operand] of values) {
          if (typeof operand !== 'string' || operand.length > 500) invalid('Path filters require a string path.', key, `${currentPath}.path`)
          parts.push({ kind: 'hierarchy-path', operator: 'equals', value: operand })
        }
        continue
      }
      if (name === 'and' || name === 'or') {
        if (!Array.isArray(condition) || !condition.length) invalid(`${name} requires a non-empty list.`, key, `${currentPath}.${name}`)
        parts.push({ kind: name, predicates: condition.map((item, index) => {
          if (!isRecord(item) || !isPlainRecord(item)) invalid('Logical filter branches must be objects.', key, `${currentPath}.${name}.${index}`)
          return parse(fields, owner, item, `${currentPath}.${name}.${index}`, depth + 1, allowIdentity)
        }) })
        continue
      }
      if (name === 'not') {
        if (!isRecord(condition) || !isPlainRecord(condition)) invalid('not requires an object.', key, `${currentPath}.not`)
        parts.push({ kind: 'not', predicate: parse(fields, owner, condition, `${currentPath}.not`, depth + 1, allowIdentity) })
        continue
      }
      if (name === 'id') {
        if (!allowIdentity) throw new ContentError(400, 'INVALID_FILTER', 'Logical ids are available only on document records.', { path: `${currentPath}.id`, queryKey: key })
        const filter = parseOperators(condition, ['equals', 'notEquals', 'in'], `${currentPath}.id`, key)
        for (const [operator, operand] of filter) {
          if (typeof operand === 'string' && isDocumentId(operand)) parts.push({ kind: 'identity', operator: operator as 'equals' | 'notEquals', value: operand })
          else if (Array.isArray(operand) && operand.length > 0 && operand.length <= 100 && operand.every(item => typeof item === 'string' && isDocumentId(item))) parts.push({ kind: 'identity', operator: operator as 'in', value: operand })
          else invalid('Logical identity filters require string IDs.', key, `${currentPath}.id.${operator}`)
        }
        continue
      }
      const field = fields.find(candidate => candidate.name === name)
      if (!field || !isPublicContentFilterField(schema, field)) throw new ContentError(400, 'INVALID_FILTER', 'Filter field is unavailable.', { path: `${currentPath}.${name}`, queryKey: key })
      const fieldPath = `${currentPath}.${name}`
      if (field.type === 'group') {
        if (!isRecord(condition) || !isPlainRecord(condition)) invalid('Nested group filters must be objects.', key, fieldPath)
        parts.push(parse(field.fields ?? [], owner, condition, fieldPath, depth + 1, false))
        continue
      }
      if (field.type === 'blocks') {
        invalid('Filtering block content is not supported.', key, fieldPath)
      }
      if (field.type === 'relationship') {
        const target = targetModel(schema, field, key, fieldPath)
        if (target.hierarchy && isRecord(condition) && isPlainRecord(condition) && Object.keys(condition).length === 1 && 'subtree' in condition) {
          const subtree = condition.subtree
          if (!isRecord(subtree) || !isPlainRecord(subtree)) invalid('subtree requires a target filter object.', key, `${fieldPath}.subtree`)
          parts.push({ kind: 'hierarchy-relation', field, target, predicate: parse(target.fields, target, subtree, `${fieldPath}.subtree`, depth + 1, true) })
          continue
        }
      }
      if (field.type === 'array' || field.type === 'relationship' && field.hasMany) {
        if (!isRecord(condition) || !isPlainRecord(condition)) invalid('To-many filters require some, none or every.', key, fieldPath)
        const quantifiers = Object.entries(condition)
        if (quantifiers.length !== 1 || !['some', 'none', 'every'].includes(quantifiers[0]![0])) invalid('To-many filters require one quantifier.', key, fieldPath)
        const [quantifier, nested] = quantifiers[0]!
        if (!isRecord(nested) || !isPlainRecord(nested)) invalid('Quantifier condition must be an object.', key, `${fieldPath}.${quantifier}`)
        const related = field.type === 'relationship'
        const target = related ? targetModel(schema, field, key, fieldPath) : owner
        const nestedFields = related ? target.fields : field.fields ?? []
        parts.push({ kind: 'quantifier', field, path: [field.name], quantifier: quantifier as 'some' | 'none' | 'every', ...(related ? { target } : {}), predicate: parse(nestedFields, target, nested, `${fieldPath}.${quantifier}`, depth + 1, related) })
        continue
      }
      if (field.type === 'relationship') {
        if (!isRecord(condition) || !isPlainRecord(condition)) invalid('Relationship filters must select public target fields.', key, fieldPath)
        const target = targetModel(schema, field, key, fieldPath)
        const directOperators = new Set(['equals', 'notEquals', 'in', 'exists'])
        const isDirect = Object.entries(condition).length > 0 && Object.entries(condition).every(([operator, operand]) => {
          if (!directOperators.has(operator) || !field.content?.filter?.includes(operator as ContentFilterOperator)) return false
          if (operator === 'exists') return typeof operand === 'boolean'
          if (operator === 'in') return Array.isArray(operand) && operand.length > 0 && operand.length <= 100 && operand.every(id => id === null || typeof id === 'string')
          return operand === null || typeof operand === 'string'
        })
        if (isDirect) {
          const operations = parseOperators(condition, (field.content?.filter ?? []).filter(operator => ['equals', 'notEquals', 'in', 'exists'].includes(operator)), fieldPath, key)
          for (const [operator, operand] of operations) {
            if (operator !== 'exists') {
              const ids = operator === 'in' ? operand as unknown[] : [operand]
              if (ids.some(id => id !== null && (typeof id !== 'string' || !isDocumentId(id)))) {
                invalid('Relationship filters require logical document IDs.', key, `${fieldPath}.${operator}`)
              }
            }
            parts.push({ kind: 'condition', field, path: [field.name], operator: operator as ContentFilterOperator, ...(operand === undefined ? {} : { value: operand as JsonValue }) })
          }
          continue
        }
        parts.push({ kind: 'relation', field, path: [field.name], target, predicate: parse(target.fields, target, condition, fieldPath, depth + 1, true) })
        continue
      }
      if (!scalarTypes.has(field.type)) invalid('This field type does not support scalar filtering.', key, fieldPath)
      const ops = parseOperators(condition, [...(field.content?.filter ?? [])], fieldPath, key)
      for (const [operator, operand] of ops) {
        validateOperator(field, operator as ContentFilterOperator, operand, key, fieldPath)
        parts.push({ kind: 'condition', field, path: [field.name], operator: operator as ContentFilterOperator, ...(operand === undefined ? {} : { value: operand as JsonValue }) })
      }
    }
    if (!parts.length) invalid('Filter groups cannot be empty.', key, currentPath)
    return parts.length === 1 ? parts[0]! : { kind: 'and', predicates: parts }
  }
  return parse(model.fields, model, value, path, 1, true)
}

function parseOperators(condition: unknown, allowed: readonly string[], path: string, key?: string): [string, unknown][] {
  if (!isRecord(condition) || !isPlainRecord(condition)) invalid('Field conditions must be operator objects.', key, path)
  const entries = Object.entries(condition)
  if (!entries.length) invalid('Field conditions cannot be empty.', key, path)
  return entries.map(([operator, value]) => {
    if (forbiddenKeys.has(operator) || !filterOperators.has(operator as ContentFilterOperator) || !allowed.includes(operator)) {
      throw new ContentError(400, 'INVALID_FILTER', 'Filter operator is unavailable.', { path: `${path}.${operator}`, queryKey: key })
    }
    if (operator === 'in') {
      if (!Array.isArray(value) || !value.length || value.length > 100 || !value.every(scalarValue)) invalid('in requires a non-empty bounded scalar list.', key, `${path}.${operator}`)
    } else if (operator === 'exists') {
      if (typeof value !== 'boolean') invalid('exists requires a boolean.', key, `${path}.${operator}`)
    } else if (!scalarValue(value)) invalid('Filter operators accept scalar values.', key, `${path}.${operator}`)
    return [operator, value]
  })
}

function validateOperator(field: CompiledField, operator: ContentFilterOperator, value: unknown, key: string | undefined, path: string): void {
  if (field.type === 'relationship') return
  if (operator === 'exists' && typeof value !== 'boolean') invalid('exists requires a boolean.', key, `${path}.exists`)
  if (operator === 'in' && (!Array.isArray(value) || !value.length || value.length > 100 || value.some(item => !scalarValue(item)))) invalid('in requires a non-empty bounded scalar list.', key, `${path}.in`)
  if (operator !== 'in' && operator !== 'exists' && !scalarValue(value)) invalid('Filter operators accept scalar values.', key, `${path}.${operator}`)
  if (value === null && !['equals', 'notEquals', 'in'].includes(operator)) invalid('Null is supported only by equality and membership operators.', key, `${path}.${operator}`)
  if (operator !== 'exists') {
    const values = operator === 'in' && Array.isArray(value) ? value : [value]
    const matchesType = (item: unknown) => item === null ||
      (['string', 'date', 'datetime'].includes(field.dataType) && typeof item === 'string') ||
      (field.dataType === 'number' && typeof item === 'number') ||
      (['bigInteger', 'decimal'].includes(field.dataType) && typeof item === 'string') ||
      (field.dataType === 'boolean' && typeof item === 'boolean')
    if (!values.every(matchesType)) invalid('Filter value does not match the field type.', key, `${path}.${operator}`)
  }
  if (['startsWith', 'endsWith', 'contains'].includes(operator) && field.dataType !== 'string') invalid('Text operators require a string field.', key, `${path}.${operator}`)
  if (['gt', 'gte', 'lt', 'lte'].includes(operator) && !['number', 'bigInteger', 'decimal', 'date', 'datetime'].includes(field.dataType)) invalid('Range operators require a number or date field.', key, `${path}.${operator}`)
  if (operator !== 'exists') {
    const values = operator === 'in' && Array.isArray(value) ? value : [value]
    for (const item of values) {
      if (item === null) continue
      if (field.type === 'date' && (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item) || !validCalendarDate(item))) invalid('Date filters require a valid YYYY-MM-DD value.', key, `${path}.${operator}`)
      if (field.type === 'datetime' && !validDateTime(item)) invalid('Date-time filters require a valid ISO timestamp with an explicit timezone.', key, `${path}.${operator}`)
      if (field.dataType === 'bigInteger' && (typeof item !== 'string' || normalizeBigInteger(item, field.precision ?? 1000) === undefined || field.minValue !== undefined && BigInt(item) < BigInt(field.minValue) || field.maxValue !== undefined && BigInt(item) > BigInt(field.maxValue))) invalid('Integer filter value is invalid or outside configured bounds.', key, `${path}.${operator}`)
      if (field.dataType === 'decimal' && (typeof item !== 'string' || normalizeDecimal(item, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject') === undefined || field.minValue !== undefined && compareDecimals(item, field.minValue) === -1 || field.maxValue !== undefined && compareDecimals(item, field.maxValue) === 1)) invalid('Decimal filter value is invalid or outside configured bounds.', key, `${path}.${operator}`)
    }
  }
}

function validCalendarDate(value: string): boolean {
  if (value.startsWith('0000-')) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function validDateTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !validCalendarDate(value.slice(0, 10))) return false
  const time = value.slice(11, 19).split(':').map(Number)
  if (time.length !== 3 || time[0]! > 23 || time[1]! > 59 || time[2]! > 59) return false
  const zone = value.endsWith('Z') ? undefined : value.slice(-6)
  if (zone && (Number(zone.slice(1, 3)) > 15 || Number(zone.slice(4, 6)) > 59)) return false
  return Number.isFinite(Date.parse(value))
}

export function isPublicContentField(field: CompiledField, capability?: 'filter' | 'sort' | 'search'): boolean {
  const access = field.content as ContentFieldAccess | undefined
  if (!access?.public) return false
  if (capability === undefined) return true
  if (field.type === 'table') return false
  if (capability === 'filter') return (access.filter?.length ?? 0) > 0
  if (capability === 'sort') return access.sort === true
  return access.search === true
}

export function isPublicContentSortField(field: CompiledField): boolean {
  return isPublicContentField(field, 'sort') && scalarTypes.has(field.type)
}

export function isPublicContentProjectionField(schema: CompiledSchema, field: CompiledField): boolean {
  if (!isPublicContentField(field) || field.type === 'mediaFraming' || field.dataType === 'json' && !['assetUsage', 'money', 'table'].includes(field.type) && !(['computed', 'generated'].includes(field.type) && field.resultType === 'money')) return false
  if (field.type === 'assetUsage' && !(field.content?.media?.length)) return false
  if (field.type === 'relationship') return schema.models.some(model => model.id === field.relationTo && model.contentPublic)
  return true
}

export function isPublicContentFilterField(schema: CompiledSchema, field: CompiledField): boolean {
  if (!isPublicContentField(field, 'filter') || field.type === 'computed' || field.type === 'blocks' || field.type === 'link' || field.type === 'richText' ||
      field.type === 'assetUsage' || field.type === 'mediaFraming') return false
  if (field.type === 'relationship') return schema.models.some(model => model.id === field.relationTo && model.contentPublic)
  return scalarTypes.has(field.type) || field.type === 'group' || field.type === 'array'
}

function fieldAt(fields: readonly CompiledField[], path: readonly string[]): CompiledField | undefined {
  let children = fields
  let match: CompiledField | undefined
  for (const [index, name] of path.entries()) {
    match = children.find(field => field.name === name)
    if (!match || !isPublicContentField(match) || index < path.length - 1 && match.type !== 'group') return undefined
    children = match.fields ?? []
  }
  return match
}

function targetModel(schema: CompiledSchema, field: CompiledField, key: string | undefined, path: string): CompiledModel {
  const target = schema.models.find(model => model.id === field.relationTo && model.contentPublic)
  if (!target) throw new ContentError(400, 'INVALID_FILTER', 'Related content is unavailable.', { path, queryKey: key })
  return target
}

function validateDraftRequest(input: Record<string, unknown>, grant?: ContentDraftGrant): void {
  if (input.draft !== true) return
  if (!isValidDraftGrant(grant)) {
    throw new ContentError(401, 'DRAFT_UNAUTHORIZED', 'Draft content requires a valid trusted preview grant.', { path: 'draft' })
  }
}

function isValidDraftGrant(grant: ContentDraftGrant | undefined): grant is ContentDraftGrant {
  return Boolean(grant && Number.isFinite(grant.expiresAt) && grant.expiresAt > Date.now() && Array.isArray(grant.resources) &&
    grant.resources.length <= CONTENT_QUERY_LIMITS.compositeQueries && grant.resources.every(resource =>
      isRecord(resource) && typeof resource.model === 'string' && resource.model.length <= 128 &&
      (resource.ids === 'all' || Array.isArray(resource.ids) && resource.ids.length > 0 && resource.ids.every(isDocumentId)) &&
      (resource.locales === 'all' || Array.isArray(resource.locales) && resource.locales.every(locale => typeof locale === 'string' && locale.length <= 64)) &&
      (resource.fields === undefined || Array.isArray(resource.fields) && resource.fields.every(path => typeof path === 'string' && path.length <= 256))))
}

export function isDraftResourceGranted(grant: ContentDraftGrant | undefined, model: string, id: string, locale?: string): boolean {
  if (!grant || grant.expiresAt <= Date.now()) return false
  return grant.resources.some(resource => resource.model === model &&
    (resource.ids === 'all' || resource.ids.includes(id)) &&
    (locale === undefined || resource.locales === 'all' || resource.locales.includes(locale)))
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
function scalarValue(value: unknown): value is string | number | boolean | null { return value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) }
function byteLength(value: string): number { return new TextEncoder().encode(value).byteLength }
function measureInput(value: unknown): number {
  const active = new WeakSet<object>()
  let count = 0
  const visit = (item: unknown, depth: number): void => {
    if (depth > CONTENT_QUERY_LIMITS.selectionDepth + CONTENT_QUERY_LIMITS.filterDepth + 4) {
      limited('request', CONTENT_QUERY_LIMITS.selectionDepth + CONTENT_QUERY_LIMITS.filterDepth + 4)
    }
    count++
    if (count > CONTENT_QUERY_LIMITS.aggregateRequestNodes) limited('request', CONTENT_QUERY_LIMITS.aggregateRequestNodes)
    if (item === null || typeof item !== 'object') return
    if (active.has(item)) invalid('Request contains a circular object.')
    active.add(item)
    for (const child of Array.isArray(item) ? item : Object.values(item)) visit(child, depth + 1)
    active.delete(item)
  }
  visit(value, 0)
  return count
}
function measureSelectionFields(value: unknown): number {
  let count = 0
  const visit = (item: unknown): void => {
    if (!isRecord(item) || !isPlainRecord(item)) return
    for (const [name, child] of Object.entries(item)) {
      if (name === 'select' && isRecord(child) && isPlainRecord(child)) count += countSelection(child)
      visit(child)
      if (count > CONTENT_QUERY_LIMITS.aggregateFields) return
    }
  }
  visit(value)
  return count
}
function countSelection(selection: Record<string, unknown>): number {
  let count = 0
  for (const [name, value] of Object.entries(selection)) {
    if (['$where', '$sort', '$limit'].includes(name)) continue
    if (name === '$on') {
      if (isRecord(value)) for (const blockProjection of Object.values(value)) if (isRecord(blockProjection)) count += countSelection(blockProjection)
      continue
    }
    count++
    if (isRecord(value)) count += countSelection(value)
    if (count > CONTENT_QUERY_LIMITS.aggregateFields) return count
  }
  return count
}
function invalid(message: string, queryKey?: string, path?: string): never {
  throw new ContentError(400, 'INVALID_REQUEST', message, { ...(path ? { path } : {}), ...(queryKey ? { queryKey } : {}) })
}
function limited(path: string, limit: number, queryKey?: string): never {
  throw new ContentError(400, 'QUERY_LIMIT', 'Content query exceeds a structural limit.', { path, limit, ...(queryKey ? { queryKey } : {}) })
}

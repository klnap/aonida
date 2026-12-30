import type { en } from 'aonida/dashboard/i18n/translations/en.js'
import { CONTENT_QUERY_LIMITS } from '@aonida/modules/browser'
import { isDocumentId } from '@aonida/modules/browser'
import type { PublicQueryField, PublicQuerySchema } from '@aonida/modules/browser'

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export class QueryValidationError extends Error {
  constructor(readonly code: keyof typeof en.developer.queryPlayground.validation) {
    super(code)
  }
}

export function validateQuery(input: unknown, schema: PublicQuerySchema): void {
  const fail = (code: QueryValidationError['code']): never => { throw new QueryValidationError(code) }
  const modelFor = (id: unknown, singleton: boolean) => schema.models.find(item => item.id === id && item.single === singleton)
  const target = (field: PublicQueryField) => modelFor(field.relationTo, false) ?? modelFor(field.relationTo, true)
  const select = (value: unknown, fields: readonly PublicQueryField[], identity: boolean, depth = 1, relationDepth = 0): void => {
    if (depth > CONTENT_QUERY_LIMITS.selectionDepth) fail('queryBudget')
    if (!record(value) || !Object.keys(value).length) return fail('badSelection')
    for (const [key, nested] of Object.entries(value)) {
      if (identity && key === 'id' && nested === true) continue
      const field = fields.find(item => item.name === key)
      if (!field) return fail('badField')
      if (nested === true) continue
      if (!record(nested)) return fail('badSelection')
      if (field.type === 'richText') {
        if (Object.keys(nested).length !== 1 || nested.toc !== true) fail('badSelection')
        continue
      }
      if (field.type === 'blocks') {
        if (!record(nested.$on) || Object.keys(nested).length !== 1) return fail('badSelection')
        for (const [id, branch] of Object.entries(nested.$on)) {
          const block = field.blocks?.find(item => item.id === id)
          if (!block) return fail('badField')
          select(branch, block.fields, false, depth + 1, relationDepth)
        }
      } else if (field.media) {
        if (!Object.keys(nested).length || !Object.entries(nested).every(([name, value]) => field.media!.includes(name) && value === true)) fail('badSelection')
      } else {
        const related = target(field)
        const directives = Object.keys(nested).filter(name => name.startsWith('$'))
        if (related && relationDepth >= CONTENT_QUERY_LIMITS.relationDepth) fail('queryBudget')
        const hierarchy = field.hierarchyOperation
        const allowed = hierarchy === 'children' || hierarchy === 'descendants' ? ['$where', '$limit']
          : hierarchy ? []
          : related && field.hasMany ? ['$where', '$sort', '$limit']
          : field.type === 'array' ? ['$limit'] : []
        if (directives.some(name => !allowed.includes(name))) fail('badSelection')
        if (related && nested.$sort !== undefined) sort(nested.$sort, related.fields)
        if (related && nested.$where !== undefined) where(nested.$where, related.fields, true)
        if (nested.$limit !== undefined && !integer(nested.$limit, 1, CONTENT_QUERY_LIMITS.nestedLimit)) fail('badPagination')
        const projection = Object.fromEntries(Object.entries(nested).filter(([name]) => !name.startsWith('$')))
        select(projection, related?.fields ?? field.fields ?? [], Boolean(related), depth + 1, relationDepth + (related ? 1 : 0))
      }
    }
  }
  function where(value: unknown, fields: readonly PublicQueryField[], identity: boolean, depth = 1, budget = { count: 0 }): void {
    if (depth > CONTENT_QUERY_LIMITS.filterDepth) fail('queryBudget')
    if (!record(value) || !Object.keys(value).length) return fail('badFilter')
    for (const [key, nested] of Object.entries(value)) {
      if (++budget.count > CONTENT_QUERY_LIMITS.filterNodes) fail('queryBudget')
      if (key === 'and' || key === 'or') {
        if (!Array.isArray(nested) || !nested.length) return fail('badFilter')
        for (const child of nested) where(child, fields, identity, depth + 1, budget)
        continue
      }
      if (key === 'not') { where(nested, fields, identity, depth + 1, budget); continue }
      if (!record(nested) || !Object.keys(nested).length) return fail('badFilter')
      if (identity && key === 'id') {
        for (const [operator, operand] of Object.entries(nested)) {
          if (operator === 'in') {
            if (!Array.isArray(operand) || operand.length === 0 || operand.length > 100 || !operand.every(isDocumentId)) fail('badFilter')
          } else if (operator === 'equals' || operator === 'notEquals') {
            if (!isDocumentId(operand)) fail('badFilter')
          } else fail('badOperator')
        }
        continue
      }
      const field = fields.find(item => item.name === key)
      if (!field?.filterable) return fail('badField')
      const related = target(field)
      if (field.hasMany || field.type === 'array') {
        const quantifier = Object.keys(nested)[0]!
        if (Object.keys(nested).length !== 1 || !['some', 'none', 'every'].includes(quantifier)) fail('badOperator')
        where(nested[quantifier], related?.fields ?? field.fields ?? [], Boolean(related), depth + 1, budget)
      } else if (related || field.type === 'group') {
        const directIdentity = related && Object.entries(nested).every(([operator, operand]) => {
          if (!field.filter.includes(operator)) return false
          if (operator === 'exists') return typeof operand === 'boolean'
          if (operator === 'in') return Array.isArray(operand)
          return (operator === 'equals' || operator === 'notEquals') && (operand === null || typeof operand === 'string')
        })
        if (directIdentity) {
          for (const [operator, operand] of Object.entries(nested)) {
            if (operator === 'exists') continue
            const ids = operator === 'in' ? operand : [operand]
            if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(id => id === null || isDocumentId(id))) fail('badFilter')
          }
        } else where(nested, related?.fields ?? field.fields ?? [], Boolean(related), depth + 1, budget)
      } else for (const [operator, operand] of Object.entries(nested)) {
        if (!field.filter.includes(operator)) fail('badOperator')
        if (operator === 'exists') {
          if (typeof operand !== 'boolean') fail('badFilter')
          continue
        }
        const accepts = (item: unknown) => {
          if (item === null) return ['equals', 'notEquals', 'in'].includes(operator)
          // Precision, scale and rounding are private model settings checked by the server.
          if (field.dataType === 'bigInteger') return typeof item === 'string' && /^[+-]?\d+$/.test(item)
          if (field.dataType === 'decimal') return typeof item === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(item)
          return typeof item === (['date', 'datetime'].includes(field.dataType) ? 'string' : field.dataType)
        }
        if (operator === 'in') {
          if (!Array.isArray(operand) || !operand.length || operand.length > 100 || !operand.every(accepts)) fail('badFilter')
        } else if (!accepts(operand)) fail('badFilter')
      }
    }
  }
  function sort(value: unknown, fields: readonly PublicQueryField[]) {
    const list = typeof value === 'string' ? [value] : value
    if (!Array.isArray(list) || !list.length) return fail('badSort')
    const seen = new Set<string>()
    for (const entry of list) {
      if (typeof entry !== 'string' || entry.length > 200) return fail('badSort')
      const raw = entry.replace(/^-/, '')
      const name = raw.endsWith(':nulls-first') || raw.endsWith(':nulls-last') ? raw.slice(0, raw.lastIndexOf(':')) : raw
      if (seen.has(name)) fail('badSort')
      seen.add(name)
      const path = name.split('.')
      let level = fields
      let field: PublicQueryField | undefined
      for (const [index, segment] of path.entries()) {
        field = level.find(candidate => candidate.name === segment)
        if (index < path.length - 1 && field?.type !== 'group') fail('badSort')
        level = field?.fields ?? []
      }
      if (!field?.sort) fail('badSort')
    }
  }
  const leaf = (value: unknown, composite: boolean) => {
    if (!record(value) || Object.hasOwn(value, 'queries') || composite && Object.hasOwn(value, 'draft')) return fail('invalidQuery')
    if (Object.keys(value).some(key => !['operation', 'model', 'id', 'locale', 'draft', 'select', 'where', 'sort', 'search', 'pagination'].includes(key))) fail('invalidQuery')
    const singleton = value.operation === 'single'
    const model = modelFor(value.model, singleton)
    if (!model) return fail('badModel')
    const operation = value.operation === undefined ? 'find' : value.operation
    if (typeof operation !== 'string' || (singleton ? operation !== 'single' : !['find', 'findOne', 'findById', 'count'].includes(operation))) fail('invalidQuery')
    if (value.locale !== undefined && (typeof value.locale !== 'string' || !schema.locales.includes(value.locale))) fail('badLocale')
    if (value.draft !== undefined && typeof value.draft !== 'boolean') fail('invalidQuery')
    if (operation === 'findById' ? !isDocumentId(value.id) : value.id !== undefined) fail('invalidQuery')
    if ((operation === 'findById' || operation === 'single') && (value.where !== undefined || value.search !== undefined)) fail('invalidQuery')
    if (operation !== 'find' && value.sort !== undefined || operation === 'count' && value.select !== undefined) fail('invalidQuery')
    if (value.select !== undefined) select(value.select, model.fields, true)
    if (value.where !== undefined) where(value.where, model.fields, true)
    if (value.sort !== undefined) sort(value.sort, model.fields)
    if (value.search !== undefined && (!model.search || typeof value.search !== 'string' ||
      value.search.length > CONTENT_QUERY_LIMITS.searchLength)) fail('invalidQuery')
    if (value.pagination !== undefined) {
      const page = value.pagination
      if (operation === 'find' && typeof page === 'boolean') return
      if (operation !== 'find' || !record(page) || (page.mode !== undefined && page.mode !== 'page' && page.mode !== 'cursor') ||
        page.limit !== undefined && !integer(page.limit, 1, CONTENT_QUERY_LIMITS.pageSize)) return fail('badPagination')
      if (page.mode === 'cursor') {
        if (Object.keys(page).some(key => !['mode', 'limit', 'after', 'before', 'total'].includes(key)) ||
          !schema.cursor || page.before !== undefined && page.after !== undefined ||
          page.total !== undefined && typeof page.total !== 'boolean' ||
          [page.before, page.after].some(token => token !== undefined && (typeof token !== 'string' || !token ||
            new TextEncoder().encode(token).byteLength > CONTENT_QUERY_LIMITS.cursorBytes))) fail('badPagination')
      } else {
        const limit = typeof page.limit === 'number' ? page.limit : 20
        if (Object.keys(page).some(key => !['mode', 'limit', 'page', 'total'].includes(key)) ||
          page.page !== undefined && !integer(page.page, 1, Math.floor(100_000 / limit) + 1) ||
          page.total !== undefined && typeof page.total !== 'boolean') fail('badPagination')
      }
    }
  }
  if (!record(input)) return fail('invalidQuery')
  if (!Object.hasOwn(input, 'queries')) { leaf(input, false); return }
  if (!record(input.queries) || Object.keys(input).some(key => !['queries', 'locale', 'draft'].includes(key))) return fail('invalidQuery')
  if (input.locale !== undefined && (typeof input.locale !== 'string' || !schema.locales.includes(input.locale))) fail('badLocale')
  if (input.draft !== undefined && typeof input.draft !== 'boolean') fail('invalidQuery')
  const entries = Object.entries(input.queries)
  if (entries.length < 1 || entries.length > CONTENT_QUERY_LIMITS.compositeQueries) fail('queryBudget')
  for (const [key, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(key)) fail('invalidQuery')
    leaf(value, true)
  }
}

function integer(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

export function examples(schema: PublicQuerySchema) {
  type Group = 'basic' | 'refine' | 'pagination' | 'composition'
  const choices: { group: Group; name: keyof typeof en.developer.queryPlayground.example; source: string; variables?: string }[] = []
  const add = (group: Group, name: typeof choices[number]['name'], value: unknown) => choices.push({ group, name, source: JSON.stringify(value, null, 2) })
  const collection = schema.models.find(model => !model.single)
  const singleton = schema.models.find(model => model.single)
  if (singleton) add('basic', 'singleton', { operation: 'single', model: singleton.id })
  if (!collection) return choices
  const listing = { model: collection.id, select: { id: true } }
  add('basic', 'listing', listing)
  add('pagination', 'page', { ...listing, pagination: { mode: 'page', page: 1, limit: 20, total: true } })
  if (schema.cursor) add('pagination', 'cursor', { ...listing, pagination: { mode: 'cursor', limit: 20 } })
  const lookup = collection.fields.find(field => field.name === 'slug' && field.filter.includes('equals'))
  if (lookup) {
    add('basic', 'lookup', { ...listing, operation: 'findOne', where: { [lookup.name]: { equals: 'nowosci' } } })
    add('refine', 'filter', { ...listing, where: { [lookup.name]: { equals: 'nowosci' } } })
  }
  const related = collection.fields.find(field => field.relationTo && !field.hasMany)
  if (related) add('refine', 'relationship', { ...listing, select: { id: true, [related.name]: { id: true } } })
  if (collection.search) add('refine', 'search', { ...listing, search: 'nowosci' })
  add('composition', 'composite', { queries: { list: listing, ...(singleton ? { settings: { operation: 'single', model: singleton.id } } : {}), total: { operation: 'count', model: collection.id } } })
  choices.push({ group: 'composition', name: 'variables', source: '{\n  model: ' + JSON.stringify(collection.id) + ',\n  pagination: { mode: "page", limit: $limit },\n  select: { id: true },\n}', variables: '{ limit: 20 }' })
  return choices
}

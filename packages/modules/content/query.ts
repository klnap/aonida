import { checkPredicateInput } from 'aonida/models/predicate-input'
import { coverageCondition } from 'aonida/contracts/dashboard'
import { measurementKey } from 'aonida/models/measurement'
import { convertWithFactors } from 'aonida/models/unit-conversion'
import { isDocumentId } from 'aonida/models/identity'
import { OperationError } from "aonida/errors"
import type { CompiledField, CompiledModel } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import type { DatabasePredicate, DatabasePredicateCondition, DatabaseSort, QueryOperator } from './persistence.js'
import type { FindInput, LocalDocument, Where } from './types.js'
import { compareDecimals, normalizeBigInteger, normalizeDecimal } from 'aonida/models/exact-number'

const operators = new Set<QueryOperator>(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'notIn', 'contains', 'notContains', 'startsWith', 'endsWith', 'containsInsensitive', 'isNull'])
const ordered = new Set<QueryOperator>(['gt', 'gte', 'lt', 'lte'])
type QueryableField = Pick<CompiledField, 'encrypted' | 'exact' | 'resolveOptions' | 'measurement' | 'path' | 'type' | 'dataType' | 'localized' | 'options' | 'min' | 'max' | 'precision' | 'scale' | 'roundingMode' | 'minValue' | 'maxValue'> | { path: undefined; type: 'system'; dataType: 'string' | 'datetime'; localized: false }

export function compileWhere(model: CompiledModel, where?: Where, stage?: FindInput['stage']): DatabasePredicate | undefined {
  return compileGroup(model, where, stage, 'grant', 'where')
}

// Negation is a document query operator. Record grants also have in-memory
// write evaluators and must not silently acquire different SQL semantics.
type ReferenceResolver = (owner: CompiledModel, field: CompiledField) => {
  model: CompiledModel
  visibility: import('./persistence.js').ReferencePredicate['visibility']
}

export function compileReadWhere(model: CompiledModel, where?: Where, stage?: FindInput['stage'], resolve?: ReferenceResolver) {
  return compileReadWhereInternal(model, where, stage, resolve, false)
}

function compileReadWhereInternal(model: CompiledModel, where: Where | undefined, stage: FindInput['stage'], resolve: ReferenceResolver | undefined, stored: boolean) {
  checkPredicateInput(where)
  return compileGroup(model, where, stage, model.fields.some(field => field.name === 'not') ? 'legacy' : 'read', 'where', resolve, 0, stored)
}

export function validateStoredPredicate(model: CompiledModel, value: unknown, resolve?: ReferenceResolver): Where {
  if (!isRecord(value)) throw queryError('A stored predicate must be an object.')
  if (!compileReadWhereInternal(model, value as Where, undefined, resolve, true))
    throw queryError('A stored predicate must contain at least one condition.')
  return value as Where
}

function compileGroup(model: CompiledModel, where: Where | undefined, stage: FindInput['stage'], mode: 'grant' | 'legacy' | 'read', path: string, resolve?: ReferenceResolver, depth = 0, stored = false): DatabasePredicate | undefined {
  if (where === undefined) return undefined
  if (!isRecord(where)) throw queryError('where must be an object')
  const predicates: DatabasePredicate[] = []
  for (const [key, value] of Object.entries(where)) {
    if (key === 'not' && mode === 'read') {
      if (!isRecord(value)) throw queryError(`${path}.not must be an object`)
      const child = compileGroup(model, value as Where, stage, mode, path + '.not', resolve, depth, stored)
      if (!child) throw queryError(`${path}.not cannot be empty`)
      predicates.push({ kind: 'not', predicates: [child] })
      continue
    }
    if (key === 'and' || key === 'or') {
      if (!Array.isArray(value) || value.length === 0) throw queryError(`${path}.${key} must be a non-empty array`)
      if (value.length > 128 && mode !== 'grant') throw queryError(`${path}.${key} exceeds 128 branches`)
      const nested = value.map((child, index) => {
        if (!isRecord(child)) throw queryError(`${path}.${key}[${index}] must be an object`)
        const compiled = compileGroup(model, child as Where, stage, mode, `${path}.${key}[${index}]`, resolve, depth, stored)
        if (!compiled) throw queryError(`${path}.${key}[${index}] cannot be empty`)
        return compiled
      })
      predicates.push({ kind: key, predicates: nested })
      continue
    }
    if (!isRecord(value)) throw queryError(`${path}.${key} must contain operator conditions`)
    if (key === '$publication' || key === '$translation') {
      if (depth) throw queryError(`Status filters are unavailable at ${path}.${key}`)
      const expected = 'eq' in value ? value.eq : undefined
      const available = key === '$publication'
        ? model.publishing && stage !== 'published' && ['draft', 'published', 'modified'].includes(String(expected))
        : model.localization !== 'none' && (['missing', 'exists'].includes(String(expected)) ||
          model.publishing && (['published', 'unpublished'].includes(String(expected)) || stage !== 'published' && coverageCondition(expected)))
      if (Object.keys(value).length !== 1 || typeof expected !== 'string' || !available) throw queryError(`Invalid filter for "${key}".`)
      predicates.push({ kind: 'condition', path: [key], localized: false, operator: 'eq', value: expected })
      continue
    }
    const relation = resolve || stored ? findField(model.fields, key) : undefined
    if (relation?.type === 'polymorphicRelationship') throw queryError(`Polymorphic reference filters are unsupported at ${path}.${key}`)
    if (resolve && relation?.type === 'relationship' &&
      (relation.hasMany || Object.keys(value).some(name => !operators.has(name as QueryOperator)))) {
      const location = `${path}.${key}`
      if (depth >= 3) throw queryError(`Reference depth exceeds 3 at ${location}`)
      if (relation.sensitive || relation.encrypted) throw queryError(`Protected reference at ${location}`)
      if (!relation.relationTo || relation.targets?.length) throw queryError(`Polymorphic reference filters are unsupported at ${location}`)
      const keys = Object.keys(value)
      const quantifier = relation.hasMany ? keys[0] : 'some'
      if ((relation.hasMany && keys.length !== 1) || (quantifier !== 'some' && quantifier !== 'none' && quantifier !== 'every'))
        throw queryError(`${location} requires exactly one of some, none or every`)
      const inner = relation.hasMany ? value[quantifier] : value
      const innerPath = relation.hasMany ? `${location}.${quantifier}` : location
      if (!isRecord(inner)) throw queryError(`${innerPath} must be an object`)
      const target = resolve(model, relation)
      if (stored && target.model.id !== relation.relationTo) throw queryError(`Unavailable reference target at ${location}`)
      const child = compileGroup(target.model, inner as Where, target.visibility.stage,
        target.model.fields.some(field => field.name === 'not') ? 'legacy' : 'read', innerPath, resolve, depth + 1, stored)
      if (!child) throw queryError(`${innerPath} cannot be empty`)
      predicates.push({ kind: 'reference', field: key, target: target.model.id, many: !!relation.hasMany,
        localized: !!relation.localized, quantifier, predicates: [child], visibility: target.visibility })
      continue
    }
    const field = resolveQueryableField(model, key, path)
    if (stored && relation?.type === 'relationship') {
      if (relation.encrypted || !relation.relationTo || !resolve || resolve(model, relation).model.id !== relation.relationTo)
        throw queryError(`Unavailable reference target at ${path}.${key}`)
    }
    const conditions: DatabasePredicate[] = []
    for (const [rawOperator, rawValue] of Object.entries(value)) {
      let operatorName = rawOperator
      let operand: unknown = rawValue
      if ('measurement' in field && field.measurement && operatorName !== 'isNull') {
        const config = field.measurement
        const aliases = new Map([['lessThan', 'lt'], ['lessThanOrEqual', 'lte'], ['greaterThan', 'gt'], ['greaterThanOrEqual', 'gte']])
        operatorName = aliases.get(rawOperator) ?? rawOperator
        try {
          operand = Array.isArray(rawValue) ? rawValue.map(item => measurementKey(item, config, false)) : measurementKey(rawValue, config, false)
        } catch { throw queryError('Expected a measurement with a configured unit.') }
      }
      if (!operators.has(operatorName as QueryOperator)) throw queryError(`unknown operator "${operatorName}" at ${path}.${key}`)
      const operator = operatorName as QueryOperator
      validateOperator(field, operator, operand, `${path}.${key}.${operator}`)
      if (stored && field.type === 'system' && key === 'id' && ['eq', 'ne', 'in', 'notIn'].includes(operator)) {
        const ids = Array.isArray(operand) ? operand : [operand]
        if (ids.some(id => !isDocumentId(id))) throw queryError(`${path}.${key}.${operator} must use valid document IDs`)
      }
      const condition: DatabasePredicateCondition = {
        kind: 'condition',
        path: field.path ? field.path.split('.') : [key],
        localized: field.localized ?? false,
        operator,
        value: operand as JsonValue | readonly JsonValue[],
      }
      conditions.push(condition)
    }
    if (conditions.length === 0) throw queryError(`${path}.${key} needs at least one operator`)
    if (conditions.length === 1) predicates.push(conditions[0]!)
    else predicates.push({ kind: 'and', predicates: conditions })
  }
  if (predicates.length === 0) return undefined
  if (predicates.length === 1) return predicates[0]
  return { kind: 'and', predicates }
}

function hasTranslation(condition: DatabasePredicate): boolean {
  if (condition.kind === 'reference') return false
  return 'predicates' in condition
    ? condition.predicates.some(hasTranslation)
    : condition.path[0] === '$translation'
}

export function includesMissingLocale(condition: DatabasePredicate | undefined): boolean {
  if (!condition || condition.kind === 'reference') return false
  if (condition.kind === 'not') {
    const child = condition.predicates[0]
    if (child.kind === 'not') return includesMissingLocale(child.predicates[0])
    // NOT (missing AND shared = X) can match missing translations through
    // the shared branch. Let SQL evaluate the entire group after the join.
    if ('predicates' in child) return hasTranslation(child)
    return child.path[0] === '$translation' &&
      (child.value === 'exists' || child.value === 'published' || Boolean(coverageCondition(child.value)))
  }
  if ('predicates' in condition) return condition.predicates.some(includesMissingLocale)
  return condition.path[0] === '$translation' &&
    (condition.value === 'missing' || condition.value === 'unpublished' || Boolean(coverageCondition(condition.value)))
}

export function compileSort(model: CompiledModel, sort?: string | readonly string[]): readonly DatabaseSort[] {
  const entries = typeof sort === 'string' ? [sort] : sort?.length ? sort : ['-createdAt']
  const result: DatabaseSort[] = []
  for (const value of entries) {
    if (typeof value !== 'string' || value.length < 1) throw queryError('sort fields must be non-empty strings')
    const direction = value.startsWith('-') ? 'desc' : 'asc'
    const nulls = value.endsWith(':nulls-first') ? 'first' : value.endsWith(':nulls-last') ? 'last' : undefined
    const name = value.replace(/^-/, '').replace(/:nulls-(first|last)$/, '')
    const field = resolveQueryableField(model, name)
    if ('encrypted' in field && field.encrypted) throw queryError('Cannot sort encrypted fields.')
    result.push({ path: field.path ? field.path.split('.') : [name], localized: field.localized ?? false, direction, ...(nulls ? { nulls } : {}) })
  }
  if (!result.some(entry => entry.path.length === 1 && entry.path[0] === 'id')) result.push({ path: ['id'], localized: false, direction: 'asc' })
  return result
}

export function validatePage(page: number | undefined, limit: number | undefined): { page: number; limit: number; offset: number } {
  const resolvedPage = page ?? 1
  const resolvedLimit = limit ?? 20
  if (!Number.isSafeInteger(resolvedPage) || resolvedPage < 1) throw queryError('page must be a positive integer')
  if (!Number.isInteger(resolvedLimit) || resolvedLimit < 1 || resolvedLimit > 100) throw queryError('limit must be an integer between 1 and 100')
  const offset = (resolvedPage - 1) * resolvedLimit
  if (!Number.isSafeInteger(offset)) throw queryError('pagination offset exceeds the supported range')
  return { page: resolvedPage, limit: resolvedLimit, offset }
}

export function validateFindInput(model: CompiledModel, input: FindInput): void {
  if ('page' in input || 'limit' in input) throw queryError('Use pagination to provide page and limit')
  if (input.publication !== undefined && (!model.publishing || input.stage === 'published' || !['draft', 'published', 'modified'].includes(input.publication))) {
    throw queryError('Publication filtering requires a valid working status on a publishing model')
  }
  checkPredicateInput(input.where)
  if (input.translation !== undefined && !['missing', 'exists', 'published', 'unpublished'].includes(input.translation)) throw queryError('Unsupported translation filter')
  if ((input.translation === 'published' || input.translation === 'unpublished') && !model.publishing) throw queryError('Publication filtering requires a publishing model')
  if ((input.locale !== undefined || input.allLocales || input.translation) && model.localization === 'none') throw new OperationError('INVALID_OPERATION', `Model "${model.id}" does not use localization; do not pass locale.`)
}

function resolveQueryableField(model: CompiledModel, path: string, group?: string): QueryableField {
  if (path === 'id') return { path: undefined, type: 'system', dataType: 'string', localized: false }
  if (path === 'createdAt' || path === 'updatedAt') return { path: undefined, type: 'system', dataType: 'datetime', localized: false }
  const field = findField(model.fields, path)
  if (!field) throw queryError(`unknown field "${path}" on model "${model.id}"${group ? ` at ${group}.${path}` : ''}`)
  if (field.sensitive) throw queryError('Sensitive fields cannot be filtered or sorted.')
  if (field.measurement) return { ...field, dataType: 'bigInteger', precision: 180 }
  if (field.type === 'computed' || field.type === 'group' || field.type === 'array' || field.type === 'blocks' || field.dataType === 'json' || field.dataType === 'richText' || (field.type === 'relationship' && field.hasMany)) {
    throw queryError(`field "${model.id}.${path}" cannot be queried at this stage`)
  }
  return field
}

function findField(fields: readonly CompiledField[], path: string): CompiledField | undefined {
  for (const field of fields) {
    if (field.path === path && !field.path.includes('[]') && !field.path.includes('{')) return field
    const nested = findField(field.fields ?? [], path)
    if (nested) return nested
  }
  return undefined
}

function validateOperator(field: QueryableField, operator: QueryOperator, value: unknown, path: string): void {
  if ('encrypted' in field && field.encrypted && operator !== 'isNull' && (!field.exact || !['eq','ne','in','notIn'].includes(operator))) throw queryError('Encrypted equality requires index or unique. Range and text matching are unavailable.')
  if (operator === 'isNull') {
    if (typeof value !== 'boolean') throw queryError(`${path} expects a boolean`)
    return
  }
  if (['contains', 'notContains', 'startsWith', 'endsWith', 'containsInsensitive'].includes(operator)) {
    if (field.dataType !== 'string' || typeof value !== 'string') throw queryError(`${path} is only supported for string fields`)
    return
  }
  if (ordered.has(operator) && !['string', 'number', 'bigInteger', 'decimal', 'date', 'datetime'].includes(field.dataType)) throw queryError(`${operator} is not supported for ${field.dataType} fields`)
  if (operator === 'in' || operator === 'notIn') {
    if (!Array.isArray(value) || value.length === 0) throw queryError(`${path} expects a non-empty array`)
    for (const item of value) {
      if (item === null) throw queryError(`${path} lists cannot contain null; use isNull`)
      validateValue(field, item, path)
    }
    return
  }
  validateValue(field, value, path)
}

function validateValue(field: QueryableField, value: unknown, path: string): void {
  if (value === null) {
    if (field.type !== 'system' && field.dataType === 'relationship') return
    throw queryError(`${path} cannot compare null; use isNull`)
  }
  const matches = field.dataType === 'string' || field.dataType === 'bigInteger' || field.dataType === 'decimal' ? typeof value === 'string'
    : field.dataType === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : field.dataType === 'boolean' ? typeof value === 'boolean'
        : field.dataType === 'date' ? typeof value === 'string' && isDate(value)
      : field.dataType === 'datetime' ? typeof value === 'string' && isDateTime(value)
            : field.dataType === 'relationship' ? isDocumentId(value)
              : false
  if (!matches) throw queryError(`${path} value does not match ${field.dataType}`)
  if (field.type === 'select' && !field.resolveOptions && typeof value === 'string' && !field.options?.some(option => option.value === value)) throw queryError(`${path} value is not a configured select option`)
  if (field.dataType === 'number' && typeof value === 'number') {
    if (field.min !== undefined && value < field.min) throw queryError(`${path} value is below the configured minimum`)
    if (field.max !== undefined && value > field.max) throw queryError(`${path} value exceeds the configured maximum`)
  }
  if (field.dataType === 'bigInteger' && typeof value === 'string') {
    const exact = normalizeBigInteger(value, field.precision ?? 1000)
    if (exact === undefined || field.minValue !== undefined && BigInt(exact) < BigInt(field.minValue) || field.maxValue !== undefined && BigInt(exact) > BigInt(field.maxValue)) throw queryError(`${path} is outside the configured integer range`)
  }
  if (field.dataType === 'decimal' && typeof value === 'string') {
    const exact = normalizeDecimal(value, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject')
    if (exact === undefined || field.minValue !== undefined && compareDecimals(exact, field.minValue) === -1 || field.maxValue !== undefined && compareDecimals(exact, field.maxValue) === 1) throw queryError(`${path} is outside the configured decimal range`)
  }
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}
function isDateTime(value: string): boolean { return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value)) }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function queryError(message: string): OperationError { return new OperationError('QUERY_VALIDATION_ERROR', message) }

export function measurementOutput(model: CompiledModel, units: FindInput['units']) {
  if (units === undefined) return
  if (!isRecord(units)) throw queryError('Expected a field-to-unit map.')
  const requests = Object.entries(units).map(([name, unit]) => {
    const field = model.fields.find(candidate => candidate.name === name)
    if (!field?.measurement?.units.includes(unit)) throw queryError('Unknown measurement or unsupported output unit.')
    return { name, unit, factors: field.measurement.factors, precision: field.precision ?? 32 }
  })
  return (document: LocalDocument): LocalDocument => {
    const output = { ...document }
    for (const { name, unit, factors, precision } of requests) {
      const current = document[name]
      if (isRecord(current) && typeof current.value === 'string' && typeof current.unit === 'string' && current.unit !== unit)
        output[name] = { value: convertWithFactors(current.value, current.unit, unit, factors, precision), unit }
    }
    return output
  }
}

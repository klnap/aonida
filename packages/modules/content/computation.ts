import { localExpression, serverOnly } from 'aonida/models/field-dependencies'
import { validDate, validDateTime } from 'aonida/models/validation'
import type { CompiledField, CompiledModel } from "aonida/models/schema"
import type { ComputationExpression } from 'aonida/models/types'
import type { JsonValue } from 'aonida/models'
import { addDecimals, compareDecimals, divideDecimals, multiplyDecimals, normalizeBigInteger, normalizeDecimal } from 'aonida/models/exact-number'
import { fail } from "aonida/errors"

export const COMPUTATION_LIMITS = Object.freeze({ nodes: 256, depth: 24, collectionItems: 1000, relationshipReads: 1000 })

export function validateComputationGraph(models: readonly CompiledModel[]): void {
  for (const model of models) validateComputationPlacement(model.fields, false, model.id)
  const modelMap = new Map(models.map(model => [model.id, model]))
  const computations = models.flatMap(model => collectComputations(model.fields).map(field => ({ model, field })))
  const nodes = new Map(computations.map(({ model, field }) => [`${model.id}.${field.path}`, { model, field }]))
  const edges = new Map<string, Set<string>>()
  for (const { model, field } of computations) {
    if (field.type === 'generated' && dependsOnExternalRecords(field.expression!, model, new Set())) {
      invalid(`Generated field "${model.id}.${field.path}" depends on another document and cannot be recomputed safely when that document changes.`)
    }
    let budget = 0
    const rootType = inspectExpression(field.expression!, model, field, modelMap, () => {
      budget++
      if (budget > COMPUTATION_LIMITS.nodes) invalid(`Expression at "${model.id}.${field.path}" exceeds ${COMPUTATION_LIMITS.nodes} nodes.`)
    }, 0, (dependencyModel, dependencyField) => {
      if (dependencyField.sensitive) invalid('Computations cannot derive values from sensitive fields.')
      if (dependencyField.encrypted) invalid('Computations cannot derive values from encrypted fields.')
      if (dependencyField.type === 'computed' || dependencyField.type === 'generated') {
        const from = `${model.id}.${field.path}`
        const to = `${dependencyModel.id}.${dependencyField.path}`
        const next = edges.get(from) ?? new Set<string>()
        next.add(to); edges.set(from, next)
      }
    })
    if (rootType !== field.resultType) invalid(`Expression result for "${model.id}.${field.path}" is ${rootType}, but resultType is ${field.resultType}.`)
    if (field.content?.public) validatePublicDependencies(model, field, modelMap)
  }
  const visiting = new Set<string>(), visited = new Set<string>()
  const visit = (node: string, stack: string[]) => {
    if (visiting.has(node)) invalid(`Computed dependency cycle: ${[...stack, node].join(' -> ')}.`)
    if (visited.has(node)) return
    visiting.add(node)
    for (const child of edges.get(node) ?? []) visit(child, [...stack, node])
    visiting.delete(node); visited.add(node)
  }
  for (const node of nodes.keys()) visit(node, [])
}

function dependsOnExternalRecords(expression: ComputationExpression, model: CompiledModel, seen: Set<string>): boolean {
  if (expression.op === 'lookup') return true
  if (expression.op === 'aggregate') {
    const relation = findFieldPath(model.fields, expression.relation)
    if (relation?.type === 'relationship') return true
    return false
  }
  if (expression.op === 'field') {
    const dependency = findFieldPath(model.fields, expression.path)
    if (!dependency || (dependency.type !== 'computed' && dependency.type !== 'generated') || seen.has(dependency.path)) return false
    seen.add(dependency.path)
    return dependsOnExternalRecords(dependency.expression!, model, seen)
  }
  if (expression.op === 'concat' || expression.op === 'coalesce' || expression.op === 'and' || expression.op === 'or') {
    return expression.values.some(value => dependsOnExternalRecords(value, model, seen))
  }
  if ('left' in expression) return dependsOnExternalRecords(expression.left, model, seen) || dependsOnExternalRecords(expression.right, model, seen)
  if (expression.op === 'not' || expression.op === 'uppercase') return dependsOnExternalRecords(expression.value, model, seen)
  if (expression.op === 'if') return dependsOnExternalRecords(expression.condition, model, seen) || dependsOnExternalRecords(expression.then, model, seen) || dependsOnExternalRecords(expression.else, model, seen)
  return false
}

function validateComputationPlacement(fields: readonly CompiledField[], repeated: boolean, model: string): void {
  for (const field of fields) {
    if (repeated && (field.type === 'computed' || field.type === 'generated')) invalid(`Computed field "${model}.${field.path}" cannot be placed inside a repeated array or block.`)
    const childRepeated = repeated || field.type === 'array' || field.type === 'blocks'
    validateComputationPlacement(field.fields ?? [], childRepeated, model)
    for (const block of field.blocks ?? []) validateComputationPlacement(block.fields, true, model)
  }
}

function inspectExpression(
  value: unknown, model: CompiledModel, owner: CompiledField, models: ReadonlyMap<string, CompiledModel>, count: () => void,
  depth: number, dependency: (model: CompiledModel, field: CompiledField) => void,
): import("aonida/models").ComputationResultType {
  count()
  if (depth > COMPUTATION_LIMITS.depth || !isRecord(value) || typeof value.op !== 'string') invalid(`Invalid or over-deep computation at "${model.id}.${owner.path}".`)
  const child = (expression: unknown) => inspectExpression(expression, model, owner, models, count, depth + 1, dependency)
  switch (value.op) {
    case 'literal': {
      exactKeys(value, ['op', 'value', 'valueType'], model, owner)
      const type = value.valueType
      if (!isValidLiteral(value.value, type)) invalid(`Invalid computation literal at "${model.id}.${owner.path}".`)
      return type as import("aonida/models").ComputationResultType
    }
    case 'field': {
      exactKeys(value, ['op', 'path'], model, owner)
      if (typeof value.path !== 'string') invalid(`Invalid field path at "${model.id}.${owner.path}".`)
      const source = findFieldPath(model.fields, value.path)
      if (!source || source.localized !== owner.localized || source.type === 'relationship' || source.type === 'polymorphicRelationship' || source.type === 'assetUsage') invalid(`Computation at "${model.id}.${owner.path}" references an unavailable or cross-scope field "${value.path}".`)
      dependency(model, source)
      return resultType(source)
    }
    case 'concat': case 'coalesce': {
      exactKeys(value, ['op', 'values'], model, owner)
      if (!Array.isArray(value.values) || !value.values.length || value.values.length > 32) invalid(`Computation "${value.op}" at "${model.id}.${owner.path}" needs 1 to 32 operands.`)
      const types = value.values.map(child)
      if (value.op === 'concat') {
        if (types.some(type => !['string', 'number', 'bigInteger', 'decimal', 'boolean'].includes(type))) invalid(`Concat at "${model.id}.${owner.path}" only accepts scalar values.`)
        return 'string'
      }
      if (types.some(type => type !== types[0])) invalid(`Coalesce at "${model.id}.${owner.path}" requires matching operand types.`)
      return types[0]!
    }
    case 'add': case 'subtract': case 'multiply': case 'divide': {
      exactKeys(value, ['op', 'left', 'right'], model, owner)
      const left = child(value.left), right = child(value.right)
      if (left === 'number' && right === 'number') return 'number'
      if (left === 'money' && right === 'money' && ['add', 'subtract'].includes(value.op)) return 'money'
      if (!['bigInteger', 'decimal'].includes(left) || !['bigInteger', 'decimal'].includes(right)) invalid(`Arithmetic at "${model.id}.${owner.path}" requires compatible numeric operands.`)
      return left === 'bigInteger' && right === 'bigInteger' && value.op !== 'divide' ? 'bigInteger' : 'decimal'
    }
    case 'equal': case 'notEqual': case 'lessThan': case 'lessThanOrEqual': case 'greaterThan': case 'greaterThanOrEqual': {
      exactKeys(value, ['op', 'left', 'right'], model, owner)
      const left = child(value.left), right = child(value.right)
      if (left !== right || ['json'].includes(left) || (['lessThan', 'lessThanOrEqual', 'greaterThan', 'greaterThanOrEqual'].includes(value.op) && !['number', 'bigInteger', 'decimal', 'string', 'date', 'datetime'].includes(left))) invalid(`Comparison at "${model.id}.${owner.path}" requires compatible scalar operands.`)
      return 'boolean'
    }
    case 'and': case 'or': {
      exactKeys(value, ['op', 'values'], model, owner)
      if (!Array.isArray(value.values) || value.values.length < 2 || value.values.length > 32 || value.values.some(item => child(item) !== 'boolean')) invalid(`Boolean ${value.op} at "${model.id}.${owner.path}" requires 2 to 32 boolean operands.`)
      return 'boolean'
    }
    case 'uppercase': {
      exactKeys(value, ['op', 'value'], model, owner)
      if (child(value.value) !== 'string') invalid('Uppercase requires a string field.')
      return 'string'
    }
    case 'not': {
      exactKeys(value, ['op', 'value'], model, owner)
      if (child(value.value) !== 'boolean') invalid(`Boolean NOT at "${model.id}.${owner.path}" requires a boolean operand.`)
      return 'boolean'
    }
    case 'if': {
      exactKeys(value, ['op', 'condition', 'then', 'else'], model, owner)
      if (child(value.condition) !== 'boolean') invalid(`Conditional at "${model.id}.${owner.path}" requires a boolean condition.`)
      const thenType = child(value.then), elseType = child(value.else)
      if (thenType !== elseType) invalid(`Conditional at "${model.id}.${owner.path}" requires matching result types.`)
      return thenType
    }
    case 'lookup': case 'aggregate': {
      const allowed = value.op === 'lookup' ? ['op', 'relation', 'field'] : ['op', 'relation', 'field', 'operation']
      exactKeys(value, allowed, model, owner)
      if (typeof value.relation !== 'string' || typeof value.field === 'undefined' && value.op === 'lookup' || value.field !== undefined && typeof value.field !== 'string') invalid(`Invalid relationship path at "${model.id}.${owner.path}".`)
      const relation = findFieldPath(model.fields, value.relation)
      if (value.op === 'lookup') {
        if (!relation || relation.type !== 'relationship' || !relation.relationTo || relation.hasMany || relation.localized !== owner.localized) invalid(`Lookup at "${model.id}.${owner.path}" requires a same-scope to-one relationship.`)
        if (owner.type === 'generated') invalid(`Generated field "${model.id}.${owner.path}" cannot depend on another document; target changes cannot be recomputed safely.`)
        const target = models.get(relation.relationTo)
        const targetField = target && findFieldPath(target.fields, value.field as string)
        if (!targetField || !isComputationScalar(targetField)) invalid(`Lookup at "${model.id}.${owner.path}" requires a scalar target field.`)
        dependency(target!, targetField)
        return resultType(targetField)
      }
      if (!relation || relation.localized !== owner.localized) invalid(`Aggregate at "${model.id}.${owner.path}" requires a same-scope collection or relationship.`)
      const operation = value.operation
      if (!['count', 'sum', 'average', 'min', 'max'].includes(String(operation))) invalid(`Invalid aggregate at "${model.id}.${owner.path}".`)
      if (relation.type === 'primitiveList' && value.field !== undefined) invalid(`Primitive-list aggregate at "${model.id}.${owner.path}" does not accept a field path.`)
      const relationship = relation.type === 'relationship'
      if (owner.type === 'generated' && relationship) invalid(`Generated field "${model.id}.${owner.path}" cannot depend on another document; target changes cannot be recomputed safely.`)
      const target = relationship && relation.relationTo ? models.get(relation.relationTo) : undefined
      if (relationship && !target) invalid(`Aggregate at "${model.id}.${owner.path}" targets an unavailable model.`)
      if (!relationship && !['array', 'primitiveList'].includes(relation.type)) invalid(`Aggregate at "${model.id}.${owner.path}" requires a many relationship or typed list.`)
      const targetField = relationship && value.field ? target && findFieldPath(target.fields, value.field) : undefined
      const source = relationship ? targetField : relation.type === 'primitiveList'
        ? ({ ...relation, dataType: relation.itemType ?? 'string' } as CompiledField)
        : value.field ? findFieldPath(relation.fields ?? [], value.field) : undefined
      if (value.field !== undefined && !source) invalid(`Aggregate at "${model.id}.${owner.path}" references an unknown field "${value.field}".`)
      if (operation !== 'count' && !value.field && relation.type !== 'primitiveList') invalid(`Aggregate ${String(operation)} at "${model.id}.${owner.path}" requires a field.`)
      if (relationship && value.field && (!targetField || !isComputationScalar(targetField))) invalid(`Relationship aggregate at "${model.id}.${owner.path}" requires a scalar target field.`)
      if (operation !== 'count' && (!source || source.type !== 'money' && !isComputationScalar(source))) invalid(`Aggregate at "${model.id}.${owner.path}" requires a scalar source.`)
      if (relationship && targetField) dependency(target!, targetField)
      const scalar = source ? resultType(source) : 'number'
      if (operation === 'count') return 'number'
      if (operation === 'sum' || operation === 'average') {
        if (!['number', 'bigInteger', 'decimal', 'money'].includes(scalar)) invalid(`Aggregate ${String(operation)} at "${model.id}.${owner.path}" requires numeric values.`)
        return scalar === 'bigInteger' && operation === 'average' ? 'decimal' : scalar
      }
      if (!['number', 'bigInteger', 'decimal', 'string', 'date', 'datetime', 'money'].includes(scalar)) invalid(`Aggregate ${String(operation)} at "${model.id}.${owner.path}" requires ordered scalar values.`)
      return scalar
    }
    default: invalid(`Unknown computation operator at "${model.id}.${owner.path}".`)
  }
}

function validatePublicDependencies(model: CompiledModel, owner: CompiledField, models: ReadonlyMap<string, CompiledModel>): void {
  const visit = (expression: import("aonida/models").ComputationExpression) => {
    if (expression.op === 'field') {
      const field = findFieldPath(model.fields, expression.path)
      if (!field?.content?.public) invalid(`Public computed field "${model.id}.${owner.path}" depends on non-public field "${expression.path}".`)
    } else if (expression.op === 'lookup' || expression.op === 'aggregate') {
      const relation = findFieldPath(model.fields, expression.relation)
      if (expression.op === 'lookup' || relation?.type === 'relationship') invalid(`Public computed field "${model.id}.${owner.path}" cannot evaluate cross-document dependencies without a visibility-scoped target read.`)
      const target = relation?.relationTo ? models.get(relation.relationTo) : undefined
      const targetField = target && expression.field ? findFieldPath(target.fields, expression.field) : undefined
      const localField = relation && expression.field ? findFieldPath(relation.fields ?? [], expression.field) : undefined
      if (!relation?.content?.public) invalid(`Public computed field "${model.id}.${owner.path}" depends on a non-public relationship or collection.`)
      if (relation.type === 'relationship') {
        if (!target?.contentPublic || expression.field && !targetField?.content?.public) invalid(`Public computed field "${model.id}.${owner.path}" traverses a non-public relationship or target field.`)
      } else if (expression.op !== 'aggregate' || expression.field && !localField?.content?.public) invalid(`Public computed field "${model.id}.${owner.path}" depends on a non-public collection field.`)
    } else if (expression.op === 'concat' || expression.op === 'coalesce' || expression.op === 'and' || expression.op === 'or') expression.values.forEach(visit)
    else if (expression.op === 'add' || expression.op === 'subtract' || expression.op === 'multiply' || expression.op === 'divide') { visit(expression.left); visit(expression.right) }
    else if (expression.op === 'equal' || expression.op === 'notEqual' || expression.op === 'lessThan' || expression.op === 'lessThanOrEqual' || expression.op === 'greaterThan' || expression.op === 'greaterThanOrEqual') { visit(expression.left); visit(expression.right) }
    else if (expression.op === 'not' || expression.op === 'uppercase') visit(expression.value)
    else if (expression.op === 'if') { visit(expression.condition); visit(expression.then); visit(expression.else) }
  }
  visit(owner.expression!)
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], model: CompiledModel, field: CompiledField): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid(`Unsupported computation property at "${model.id}.${field.path}".`)
}
function isValidLiteral(value: unknown, type: unknown): boolean {
  if (!['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime'].includes(String(type))) return false
  if (value === null) return true
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'boolean') return typeof value === 'boolean'
  if (typeof value !== 'string') return false
  if (type === 'bigInteger') return /^[+-]?\d+$/.test(value)
  if (type === 'decimal') return /^[+-]?\d+(?:\.\d+)?$/.test(value)
  if (type === 'date') {
    return validDate(value)
  }
  if (type === 'datetime') return validDateTime(value)
  return true
}
function isComputationScalar(field: CompiledField): boolean { return ['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime'].includes(field.dataType) && field.type !== 'money' }
function resultType(field: CompiledField): import("aonida/models").ComputationResultType {
  if (field.type === 'money') return 'money'
  if (field.type === 'computed' || field.type === 'generated') return field.resultType ?? 'json'
  return field.dataType === 'richText' || field.dataType === 'group' || field.dataType === 'array' || field.dataType === 'blocks' || field.dataType === 'relationship' ? 'json' : field.dataType
}
function findFieldPath(fields: readonly CompiledField[], path: string): CompiledField | undefined {
  let candidates = fields, result: CompiledField | undefined
  for (const part of path.split('.')) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(part)) return
    result = candidates.find(field => field.name === part)
    if (!result) return
    candidates = result.fields ?? []
  }
  return result
}
function collectComputations(fields: readonly CompiledField[]): CompiledField[] {
  return fields.flatMap(field => [...((field.type === 'computed' || field.type === 'generated') ? [field] : []), ...collectComputations(field.fields ?? [])])
}
function invalid(message: string): never { fail('INVALID_FIELD', message) }

export interface ComputationReferenceResolver {
  /** Resolve one authorized target field under the same locale and publication perspective as the source. */
  read(input: { readonly relation: CompiledField; readonly reference: JsonValue; readonly field: string; readonly locale?: string; readonly stage: 'draft' | 'published' }): Promise<JsonValue | null>
  /** Check target-record visibility when a relationship aggregate counts records without reading a field. */
  visible?(input: { readonly relation: CompiledField; readonly reference: JsonValue; readonly locale?: string; readonly stage: 'draft' | 'published' }): Promise<boolean>
}

export interface ComputationContext {
  readonly model: CompiledModel
  readonly models?: ReadonlyMap<string, CompiledModel>
  readonly locale?: string
  readonly stage: 'draft' | 'published'
  readonly resolver?: ComputationReferenceResolver
  readonly precision?: number
  readonly scale?: number
  readonly roundingMode?: import("aonida/models").ExactRoundingMode
}

export async function evaluateComputedFields(
  context: ComputationContext,
  source: Readonly<Record<string, JsonValue>>,
  include: 'virtual' | 'generated' | 'all' = 'all',
  onlyPaths?: readonly string[],
): Promise<Record<string, JsonValue>> {
  const data: Record<string, JsonValue> = { ...source }
  const fields = computationOrder(context.model.fields, include, onlyPaths)
  let reads = 0
  const chargeRead = () => {
    if (++reads > COMPUTATION_LIMITS.relationshipReads) throw new RangeError('Computed relationship read limit exceeded.')
  }
  for (const field of fields) {
    if (field.type === 'generated' && include === 'all' && Object.hasOwn(source, field.name)) continue
    const budget = { nodes: 0, chargeRead }
    const local = localExpression(field.expression!, path => readPath(data, path))
    const result = local !== serverOnly ? local : await evaluate(field.expression!, { ...context, ...(field.precision !== undefined ? { precision: field.precision } : {}), ...(field.scale !== undefined ? { scale: field.scale } : {}), ...(field.roundingMode !== undefined ? { roundingMode: field.roundingMode } : {}) }, data, budget, async (relation, reference, targetField) => {
      chargeRead()
      if (!context.resolver) throw new RangeError(`Computed field "${field.name}" requires relationship access.`)
      return context.resolver.read({ relation, reference, field: targetField, ...(field.localized && context.locale ? { locale: context.locale } : {}), stage: context.stage })
    })
    setPath(data, field.path.split('.'), normalizeResult(field, result))
  }
  return data
}

function computationOrder(fields: readonly CompiledField[], include: 'virtual' | 'generated' | 'all', onlyPaths?: readonly string[]): CompiledField[] {
  const candidates = fields.flatMap(field => [
    ...((field.type === 'computed' && include !== 'generated' || field.type === 'generated' && include !== 'virtual') ? [field] : []),
    ...computationOrder(field.fields ?? [], include),
  ])
  const byPath = new Map(candidates.map(field => [field.path, field]))
  const needed = new Set<string>()
  const require = (path: string) => {
    const field = byPath.get(path)
    if (!field || needed.has(path)) return
    needed.add(path)
    for (const dependency of expressionPaths(field.expression!)) require(dependency)
  }
  onlyPaths?.forEach(require)
  const ordered: CompiledField[] = [], visiting = new Set<string>(), visited = new Set<string>()
  const visit = (field: CompiledField) => {
    if (onlyPaths && !needed.has(field.path)) return
    if (visited.has(field.path) || visiting.has(field.path)) return
    visiting.add(field.path)
    for (const path of expressionPaths(field.expression!)) {
      const dependency = byPath.get(path)
      if (dependency) visit(dependency)
    }
    visiting.delete(field.path); visited.add(field.path); ordered.push(field)
  }
  for (const field of candidates) visit(field)
  return ordered
}

export function expressionFieldPaths(expression: ComputationExpression): string[] {
  switch (expression.op) {
    case 'field': return [expression.path]
    case 'lookup': case 'aggregate': return [expression.relation]
    case 'concat': case 'coalesce': case 'and': case 'or': return expression.values.flatMap(expressionFieldPaths)
    case 'add': case 'subtract': case 'multiply': case 'divide': case 'equal': case 'notEqual': case 'lessThan': case 'lessThanOrEqual': case 'greaterThan': case 'greaterThanOrEqual': return [...expressionFieldPaths(expression.left), ...expressionFieldPaths(expression.right)]
    case 'uppercase': case 'not': return expressionFieldPaths(expression.value)
    case 'if': return [...expressionFieldPaths(expression.condition), ...expressionFieldPaths(expression.then), ...expressionFieldPaths(expression.else)]
    default: return []
  }
}

/** Checks the complete local dependency chain before granting a derived field. */
export function canReadLocalComputation(fields: readonly CompiledField[], field: CompiledField, canReadField: (path: string) => boolean): boolean {
  const visited = new Set<string>()
  const check = (candidate: CompiledField): boolean => {
    if (!candidate.expression || visited.has(candidate.path)) return true
    visited.add(candidate.path)
    return expressionFieldPaths(candidate.expression).every(path => {
      const dependency = findFieldPath(fields, path)
      // Related records need a separate model, field and record decision.
      return dependency !== undefined && dependency.type !== 'relationship' && canReadField(path) &&
        (dependency.type !== 'array' && dependency.type !== 'blocks') && check(dependency)
    })
  }
  return check(field)
}

const expressionPaths = expressionFieldPaths

async function evaluate(
  expression: ComputationExpression,
  context: ComputationContext,
  data: Readonly<Record<string, JsonValue>>,
  budget: { nodes: number; chargeRead(): void },
  lookup: (relation: CompiledField, reference: JsonValue, targetField: string) => Promise<JsonValue | null>,
  depth = 0,
): Promise<unknown> {
  budget.nodes++
  if (budget.nodes > COMPUTATION_LIMITS.nodes || depth > COMPUTATION_LIMITS.depth) throw new RangeError('Computed expression limit exceeded.')
  try {
    switch (expression.op) {
      case 'literal': return expression.value
      case 'field': return readPath(data, expression.path)
      case 'concat': {
        const values = await Promise.all(expression.values.map(value => evaluate(value, context, data, budget, lookup, depth + 1)))
        return values.map(value => value == null ? '' : String(value)).join('')
      }
      case 'coalesce': {
        for (const child of expression.values) {
          const value = await evaluate(child, context, data, budget, lookup, depth + 1)
          if (value !== null && value !== undefined && value !== '') return value
        }
        return null
      }
      case 'add': case 'subtract': case 'multiply': case 'divide': {
        const [left, right] = await Promise.all([
          evaluate(expression.left, context, data, budget, lookup, depth + 1), evaluate(expression.right, context, data, budget, lookup, depth + 1),
        ])
        return exactOperation(expression.op, left, right, context)
      }
      case 'equal': case 'notEqual': case 'lessThan': case 'lessThanOrEqual': case 'greaterThan': case 'greaterThanOrEqual': {
        const [left, right] = await Promise.all([evaluate(expression.left, context, data, budget, lookup, depth + 1), evaluate(expression.right, context, data, budget, lookup, depth + 1)])
        if (left == null || right == null) return null
        const comparison = compareValues(left, right, expressionType(context, expression.left))
        if (comparison === undefined) return null
        return expression.op === 'equal' ? comparison === 0 : expression.op === 'notEqual' ? comparison !== 0 : expression.op === 'lessThan' ? comparison < 0 : expression.op === 'lessThanOrEqual' ? comparison <= 0 : expression.op === 'greaterThan' ? comparison > 0 : comparison >= 0
      }
      case 'and': case 'or': {
        let sawNull = false
        for (const child of expression.values) {
          const value = await evaluate(child, context, data, budget, lookup, depth + 1)
          if (expression.op === 'and' && value === false) return false
          if (expression.op === 'or' && value === true) return true
          if (value == null) sawNull = true
        }
        if (sawNull) return null
        return expression.op === 'and' ? true : false
      }
      case 'uppercase': {
        const value = await evaluate(expression.value, context, data, budget, lookup, depth + 1)
        return typeof value === 'string' ? value.toUpperCase() : ''
      }
      case 'not': {
        const value = await evaluate(expression.value, context, data, budget, lookup, depth + 1)
        return typeof value === 'boolean' ? !value : null
      }
      case 'if': {
        const condition = await evaluate(expression.condition, context, data, budget, lookup, depth + 1)
        return evaluate(condition === true ? expression.then : expression.else, context, data, budget, lookup, depth + 1)
      }
      case 'lookup': {
        const relation = findField(context.model.fields, expression.relation)
        const reference = readPath(data, expression.relation)
        if (!relation || relation.type !== 'relationship' || relation.hasMany || reference == null) return null
        return isJson(reference) ? lookup(relation, reference, expression.field) : null
      }
      case 'aggregate': {
        const relation = findField(context.model.fields, expression.relation)
        const target = relation?.type === 'relationship' && relation.relationTo ? context.models?.get(relation.relationTo) : undefined
        const sourceField = relation?.type === 'primitiveList' ? relation
          : relation?.type === 'relationship' ? expression.field && target ? findFieldPath(target.fields, expression.field) : undefined
            : expression.field ? findFieldPath(relation?.fields ?? [], expression.field) : relation
        const sourceType = relation?.type === 'primitiveList' ? relation.itemType : sourceField ? resultType(sourceField) : undefined
        const value = readPath(data, expression.relation)
        if (value == null) return expression.operation === 'count' ? 0 : null
        if (Array.isArray(value) && relation?.type !== 'relationship') {
          if (value.length > COMPUTATION_LIMITS.collectionItems) throw new RangeError('Computed aggregate collection limit exceeded.')
          const values = expression.operation === 'count' && !expression.field ? value : value.map(item => expression.field ? readPath(isRecord(item) ? item : {}, expression.field) : item)
          return aggregate(expression.operation, values, context, sourceType)
        }
        if (relation?.type === 'relationship') {
          const references = relation.hasMany ? value : [value]
          if (!Array.isArray(references) || references.length > COMPUTATION_LIMITS.collectionItems) throw new RangeError('Computed relationship aggregate limit exceeded.')
          if (expression.operation === 'count' && !expression.field) {
            if (!context.resolver?.visible) return 0
            const visible = await Promise.all(references.map(async reference => {
              if (!isJson(reference)) return false
              budget.chargeRead()
              return context.resolver!.visible!({ relation, reference, ...(relation.localized && context.locale ? { locale: context.locale } : {}), stage: context.stage })
            }))
            return visible.filter(Boolean).length
          }
          const values = await Promise.all(references.map(reference => isJson(reference) ? lookup(relation, reference, expression.field!) : Promise.resolve(null)))
          return aggregate(expression.operation, values, context, sourceType)
        }
        return aggregate(expression.operation, [expression.field ? readPath(isRecord(value) ? value : {}, expression.field) : value], context, sourceType)
      }
    }
  } finally { /* The immutable depth argument bounds each branch. */ }
}

function expressionType(context: ComputationContext, expression: ComputationExpression): import("../../aonida/src/models/types.js").ComputationResultType | undefined {
  const { model } = context
  if (expression.op === 'lookup' || expression.op === 'aggregate') {
    if (expression.op === 'aggregate' && expression.operation === 'count') return 'number'
    const relation = findFieldPath(model.fields, expression.relation)
    const fields = relation?.relationTo ? context.models?.get(relation.relationTo)?.fields : relation?.fields
    const source = fields && expression.field ? findFieldPath(fields, expression.field) : undefined
    const scalar = source ? resultType(source) : relation?.itemType
    return expression.op === 'aggregate' && expression.operation === 'average' && scalar === 'bigInteger' ? 'decimal' : scalar
  }
  if (expression.op === 'uppercase') return 'string'
  if (expression.op === 'literal') return expression.valueType
  if (expression.op === 'field') {
    const field = findFieldPath(model.fields, expression.path)
    return field ? resultType(field) : undefined
  }
  if (expression.op === 'coalesce') return expression.values[0] ? expressionType(context, expression.values[0]) : undefined
  if (expression.op === 'if') return expressionType(context, expression.then)
  if (expression.op === 'add' || expression.op === 'subtract' || expression.op === 'multiply' || expression.op === 'divide') {
    const left = expressionType(context, expression.left), right = expressionType(context, expression.right)
    if (left === 'number' && right === 'number') return 'number'
    if (left === 'money' && right === 'money' && (expression.op === 'add' || expression.op === 'subtract')) return 'money'
    return left === 'bigInteger' && right === 'bigInteger' && expression.op !== 'divide' ? 'bigInteger' : 'decimal'
  }
  return undefined
}

function compareValues(left: unknown, right: unknown, type?: import("../../aonida/src/models/types.js").ComputationResultType): -1 | 0 | 1 | undefined {
  if (typeof left === 'number' && typeof right === 'number' && Number.isFinite(left) && Number.isFinite(right)) return left < right ? -1 : left > right ? 1 : 0
  if (typeof left === 'string' && typeof right === 'string') {
    if ((type === 'bigInteger' || type === 'decimal') && /^[+-]?\d+(?:\.\d+)?$/.test(left) && /^[+-]?\d+(?:\.\d+)?$/.test(right)) return compareDecimals(left, right)
    if (type === 'datetime') {
      const a = Date.parse(left), b = Date.parse(right)
      if (!Number.isNaN(a) && !Number.isNaN(b)) return a < b ? -1 : a > b ? 1 : 0
    }
    return left < right ? -1 : left > right ? 1 : 0
  }
  if (type === 'money' && isMoney(left) && isMoney(right) && left.currency === right.currency) return compareDecimals(left.amount, right.amount)
  if (typeof left === 'boolean' && typeof right === 'boolean') return left === right ? 0 : left ? 1 : -1
  return undefined
}

function exactOperation(operation: 'add' | 'subtract' | 'multiply' | 'divide', left: unknown, right: unknown, context: ComputationContext): JsonValue {
  if (typeof left === 'number' && typeof right === 'number') {
    if (!Number.isFinite(left) || !Number.isFinite(right)) return null
    const value = operation === 'add' ? left + right : operation === 'subtract' ? left - right : operation === 'multiply' ? left * right : right === 0 ? NaN : left / right
    return Number.isFinite(value) ? value : null
  }
  if (isMoney(left) && isMoney(right)) {
    if (left.currency !== right.currency || operation === 'divide' && right.amount === '0') return null
    const amount = exactOperation(operation, left.amount, right.amount, context)
    return typeof amount === 'string' ? { amount, currency: left.currency } : null
  }
  const a = typeof left === 'string' ? left : undefined
  const b = typeof right === 'string' ? right : undefined
  if (a === undefined || b === undefined) return null
  if (/^[+-]?\d+$/.test(a) && /^[+-]?\d+$/.test(b) && operation !== 'divide') {
    const x = BigInt(a), y = BigInt(b)
    return (operation === 'add' ? x + y : operation === 'subtract' ? x - y : x * y).toString()
  }
  const precision = context.precision ?? 38, scale = context.scale ?? 18, rounding = context.roundingMode ?? 'reject'
  if (operation === 'add') return addDecimals(a, b, precision, scale, rounding) ?? null
  if (operation === 'subtract') return addDecimals(a, b.startsWith('-') ? b.slice(1) : b.startsWith('+') ? `-${b.slice(1)}` : `-${b}`, precision, scale, rounding) ?? null
  if (operation === 'multiply') return multiplyDecimals(a, b, precision, scale, rounding) ?? null
  return divideDecimals(a, b, precision, scale, rounding) ?? null
}

function aggregate(operation: 'count' | 'sum' | 'average' | 'min' | 'max', items: readonly unknown[], context: ComputationContext,
  sourceType?: import("../../aonida/src/models/types.js").ComputationResultType): JsonValue {
  const values = items.filter(value => value !== null && value !== undefined)
  if (operation === 'count') return values.length
  if (!values.length) return null
  if (operation === 'sum' || operation === 'average') {
    if (values.every(isMoney)) {
      const currency = (values[0] as { currency: string }).currency
      if (values.some(value => (value as { currency: string }).currency !== currency)) return null
      const amounts = values as { amount: string; currency: string }[]
      const total = sumExactDecimals(amounts.map(value => value.amount))
      if (total === undefined) return null
      const amount = operation === 'sum' ? total : divideDecimals(total, String(amounts.length), context.precision ?? 38, context.scale ?? 2, context.roundingMode ?? 'reject')
      return amount === undefined ? null : { amount, currency }
    }
    if (values.every(value => typeof value === 'number' && Number.isFinite(value))) {
      const total = (values as number[]).reduce((sum, value) => sum + value, 0)
      return Number.isFinite(total) ? operation === 'average' ? total / values.length : total : null
    }
    if (values.every(value => typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value))) {
      const total = sumExactDecimals(values as string[])
      if (total === undefined) return null
      return operation === 'sum' ? total : divideDecimals(total, String(values.length), context.precision ?? 38, context.scale ?? 18, context.roundingMode ?? 'reject') ?? null
    }
    return null
  }
  if (values.every(isMoney)) {
    const currency = (values[0] as { currency: string }).currency
    if (values.some(value => (value as { currency: string }).currency !== currency)) return null
    const moneyValues = values as { amount: string; currency: string }[]
    const result = moneyValues.reduce((best, value) => {
      const comparison = compareDecimals(value.amount, best.amount)
      return operation === 'min' ? comparison === -1 ? value : best : comparison === 1 ? value : best
    })
    return result
  }
  if ((sourceType === 'bigInteger' || sourceType === 'decimal') && values.every(value => typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value))) return values.reduce((best, value) => {
    const comparison = compareDecimals(String(value), String(best))
    return operation === 'min' ? comparison === -1 ? value : best : comparison === 1 ? value : best
  }) as JsonValue
  if (sourceType === 'datetime' && values.every(value => typeof value === 'string' && !Number.isNaN(Date.parse(value)))) return values.reduce((best, value) => {
    const comparison = Date.parse(String(value)) - Date.parse(String(best))
    return operation === 'min' ? comparison < 0 ? value : best : comparison > 0 ? value : best
  }) as JsonValue
  if (values.every(value => typeof value === 'string')) return values.reduce((best, value) => {
    const comparison = String(value) < String(best) ? -1 : String(value) > String(best) ? 1 : 0
    return operation === 'min' ? comparison < 0 ? value : best : comparison > 0 ? value : best
  }) as JsonValue
  if (values.every(value => typeof value === 'number' && Number.isFinite(value))) return (operation === 'min' ? Math.min : Math.max)(...(values as number[]))
  return null
}

function sumExactDecimals(values: readonly string[]): string | undefined {
  if (!values.length) return undefined
  let scale = 0, integerDigits = 1
  for (const value of values) {
    const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value)
    if (!match) return
    scale = Math.max(scale, match[3]?.length ?? 0)
    integerDigits = Math.max(integerDigits, match[2]!.replace(/^0+(?=\d)/, '').length + 1)
  }
  const precision = integerDigits + scale
  if (precision > 1000 || scale > 999) return
  return values.reduce<string | undefined>((sum, value) => sum === undefined ? value : addDecimals(sum, value, precision, scale, 'reject'), undefined)
}

function normalizeResult(field: CompiledField, value: unknown): JsonValue {
  if (value === null || value === undefined) return null
  switch (field.resultType) {
    case 'string': if (typeof value === 'string') return value; break
    case 'date': if (typeof value === 'string' && validDate(value)) return value; break
    case 'datetime': if (typeof value === 'string' && validDateTime(value)) return value; break
    case 'number': if (typeof value === 'number' && Number.isFinite(value)) return value; break
    case 'boolean': if (typeof value === 'boolean') return value; break
    case 'bigInteger': if (typeof value === 'string') return normalizeBigInteger(value, field.precision ?? 1000) ?? null; break
    case 'decimal': if (typeof value === 'string') return normalizeDecimal(value, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject') ?? null; break
    case 'money': if (isMoney(value)) {
      const amount = normalizeDecimal(value.amount, field.precision ?? 38, field.scale ?? 2, field.roundingMode ?? 'reject')
      return amount && /^[A-Z]{3}$/.test(value.currency) ? { amount, currency: value.currency } : null
    } break
    case 'json': if (isJson(value)) return value; break
  }
  return null
}

function findField(fields: readonly CompiledField[], path: string): CompiledField | undefined {
  const parts = path.split('.')
  let current = fields
  let field: CompiledField | undefined
  for (const part of parts) {
    field = current.find(candidate => candidate.name === part)
    if (!field) return
    current = field.fields ?? []
  }
  return field
}

function readPath(value: unknown, path: string): unknown {
  let current = value
  for (const segment of path.split('.')) {
    if (!isRecord(current) || !Object.hasOwn(current, segment)) return null
    current = current[segment]
  }
  return current
}

function setPath(value: Record<string, JsonValue>, path: readonly string[], result: JsonValue): void {
  const [head, ...tail] = path
  if (!head) return
  if (!tail.length) { value[head] = result; return }
  const current = value[head]
  const nested: Record<string, JsonValue> = isRecord(current) ? { ...current } as Record<string, JsonValue> : {}
  setPath(nested, tail, result)
  value[head] = nested
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function isMoney(value: unknown): value is { amount: string; currency: string } { return isRecord(value) && typeof value.amount === 'string' && typeof value.currency === 'string' }
function isJson(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  return isRecord(value) && Object.values(value).every(isJson)
}

import type { CompiledModel } from 'aonida/models/schema'
import { isRoleQueryablePath, roleFieldScope } from './field-access.js'
import type { FieldCondition, LocalDocument, OperationContext, Where } from '../content/types.js'

// Human target filters inherit the model's field scope. Machine grants are already scoped.
export function canQueryRecordField(model: CompiledModel, path: string, permissions: readonly string[],
  reference: boolean, roleModels?: readonly CompiledModel[]): boolean {
  const grants = roleModels ? roleFieldScope(model, roleModels, permissions) : permissions
  return isRoleQueryablePath(model.id, model.fields, path, grants, reference)
}

export type RecordAccessOperation = 'read' | 'create' | 'update' | 'delete' | 'restore' | 'publish' | 'unpublish' | 'revision'

export interface RecordAccessUser {
  readonly id: string
  readonly roles: readonly string[]
  readonly permissions: readonly string[]
  readonly superAdmin: boolean
}

export interface RecordAccessContext {
  readonly operation: RecordAccessOperation
  readonly model: string
  readonly user: RecordAccessUser | null
  readonly locale?: string
  readonly stage?: 'draft' | 'published'
  readonly document?: Readonly<Record<string, unknown>>
  readonly data?: Readonly<Record<string, unknown>>
}

export type RecordAccessResult = boolean | Where
export type RecordAccessRule = RecordAccessResult | ((context: RecordAccessContext) => RecordAccessResult)
export type ModelRecordAccess = Partial<Record<RecordAccessOperation, RecordAccessRule>>

/** Compose conditions while preserving the unrestricted behavior of operations without a rule. */
export function andRecordAccess(...rules: readonly RecordAccessRule[]): RecordAccessRule {
  return context => {
    const results = rules.map(rule => resolveRecordAccessRule(rule, context))
    if (results.includes(false)) return false
    const constraints = results.filter((result): result is Where => typeof result !== 'boolean')
    return constraints.length ? { and: constraints } : true
  }
}

export function orRecordAccess(...rules: readonly RecordAccessRule[]): RecordAccessRule {
  return context => {
    const results = rules.map(rule => resolveRecordAccessRule(rule, context))
    if (results.includes(true)) return true
    const constraints = results.filter((result): result is Where => typeof result !== 'boolean')
    return constraints.length ? { or: constraints } : false
  }
}

export function resolveRecordAccessRule(rule: RecordAccessRule | undefined, context: RecordAccessContext): RecordAccessResult {
  if (context.user?.superAdmin) return true
  if (rule === undefined) return true
  return typeof rule === 'function' ? rule(context) : rule
}

/** Evaluate a query condition against already validated candidate data for create/update checks. */
export function matchesRecordCondition(value: Readonly<Record<string, unknown>>, where: Where): boolean {
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'and') {
      if (!Array.isArray(condition) || !condition.every(item => matchesRecordCondition(value, item))) return false
      continue
    }
    if (key === 'or') {
      if (!Array.isArray(condition) || !condition.some(item => matchesRecordCondition(value, item))) return false
      continue
    }
    if (!condition || Array.isArray(condition) || typeof condition !== 'object' ||
      !matchesFieldCondition(readPath(value, key), condition as FieldCondition)) return false
  }
  return true
}

export function mergeRecordPatch<T extends Readonly<Record<string, unknown>>>(current: T, patch: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    const previous = result[key]
    result[key] = value && previous && typeof value === 'object' && typeof previous === 'object' &&
      !Array.isArray(value) && !Array.isArray(previous)
      ? mergeRecordPatch(previous as Readonly<Record<string, unknown>>, value as Readonly<Record<string, unknown>>)
      : value
  }
  return result
}

function readPath(value: Readonly<Record<string, unknown>>, path: string): unknown {
  let current: unknown = value
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function matchesFieldCondition(actual: unknown, condition: FieldCondition): boolean {
  return Object.entries(condition).every(([operator, expected]) => {
    switch (operator) {
      case 'eq': return actual === expected
      case 'ne': return actual !== expected
      case 'gt': return compare(actual, expected) > 0
      case 'gte': return compare(actual, expected) >= 0
      case 'lt': return compare(actual, expected) < 0
      case 'lte': return compare(actual, expected) <= 0
      case 'in': return Array.isArray(expected) && expected.includes(actual as never)
      case 'notIn': return Array.isArray(expected) && !expected.includes(actual as never)
      case 'contains': return typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected)
      case 'notContains': return typeof actual === 'string' && typeof expected === 'string' && !actual.includes(expected)
      case 'containsInsensitive': return typeof actual === 'string' && typeof expected === 'string' && actual.toLocaleLowerCase().includes(expected.toLocaleLowerCase())
      case 'startsWith': return typeof actual === 'string' && typeof expected === 'string' && actual.startsWith(expected)
      case 'endsWith': return typeof actual === 'string' && typeof expected === 'string' && actual.endsWith(expected)
      case 'isNull': return expected ? actual == null : actual != null
      default: return false
    }
  })
}

function compare(actual: unknown, expected: unknown): number {
  if ((typeof actual === 'number' && typeof expected === 'number') || (typeof actual === 'string' && typeof expected === 'string')) {
    return actual < expected ? -1 : actual > expected ? 1 : 0
  }
  return Number.NaN
}

export function recordAccessContext(input: {
  operation: RecordAccessOperation
  model: string
  context?: OperationContext | undefined
  locale?: string | undefined
  stage?: 'draft' | 'published' | undefined
  document?: LocalDocument | Readonly<Record<string, unknown>> | undefined
  data?: Readonly<Record<string, unknown>> | undefined
}): RecordAccessContext {
  const actor = input.context?.actor
  const permissions = input.context?.authorization?.permissions ?? []
  const roles = input.context?.authorization?.roles ?? []
  return {
    operation: input.operation,
    model: input.model,
    user: actor?.type === 'user' && actor.id
      ? { id: actor.id.replace(/^user:/, ''), roles, permissions, superAdmin: input.context?.authorization?.superAdmin === true }
      : null,
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.stage ? { stage: input.stage } : {}),
    ...(input.document ? { document: input.document } : {}),
    ...(input.data ? { data: input.data } : {}),
  }
}

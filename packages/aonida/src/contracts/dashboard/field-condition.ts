import type { FieldCondition, FieldComparison, JsonValue } from '../../models/types.js'
import { equalContent } from './compare-values.js'

export function conditionValue(condition: FieldComparison, group: unknown, root: unknown): unknown {
  const rootRelative = condition.field.startsWith('$root.')
  const reference = rootRelative ? condition.field.slice(6) : condition.field
  return reference.split('.').reduce<unknown>((current, key) => {
    return current && typeof current === 'object' && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined
  }, rootRelative ? root : group)
}

export function matchesCondition(actual: unknown, condition: FieldComparison): boolean {
  const equal = (value: JsonValue) => equalContent(actual, value)
  if (condition.equals !== undefined) return equal(condition.equals)
  if (condition.notEquals !== undefined) return !equal(condition.notEquals)
  if (condition.in) return condition.in.some(equal)
  if (condition.notIn) return !condition.notIn.some(equal)
  if (condition.exists !== undefined) return (actual != null) === condition.exists
  if (condition.contains !== undefined) return typeof actual === 'string' && actual.includes(condition.contains)
  if (typeof actual !== 'number') return false
  if (condition.greaterThan !== undefined) return actual > condition.greaterThan
  if (condition.greaterThanOrEqual !== undefined) return actual >= condition.greaterThanOrEqual
  if (condition.lessThan !== undefined) return actual < condition.lessThan
  if (condition.lessThanOrEqual !== undefined) return actual <= condition.lessThanOrEqual
  return false
}

export function comparisons(condition: FieldCondition): FieldComparison[] {
  if ('field' in condition) return [condition]
  if ('not' in condition) return comparisons(condition.not)
  return ('and' in condition ? condition.and : condition.or).flatMap(comparisons)
}

export function evaluateCondition(condition: FieldCondition, read: (leaf: FieldComparison) => unknown): boolean {
  if ('field' in condition) return matchesCondition(read(condition), condition)
  if ('not' in condition) return !evaluateCondition(condition.not, read)
  if ('and' in condition) return condition.and.every(item => evaluateCondition(item, read))
  return condition.or.some(item => evaluateCondition(item, read))
}

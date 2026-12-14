import type { FieldAdminConfig } from '../../models/types.js'
import type { JsonValue } from '../../models/types.js'

type Condition = NonNullable<FieldAdminConfig['condition']>

export function conditionValue(condition: Condition, group: unknown, root: unknown): unknown {
  const rootRelative = condition.field.startsWith('$root.')
  const reference = rootRelative ? condition.field.slice(6) : condition.field
  return reference.split('.').reduce<unknown>((current, key) => {
    return current && typeof current === 'object' && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined
  }, rootRelative ? root : group)
}

export function matchesCondition(actual: unknown, condition: Condition): boolean {
  const equal = (value: JsonValue) => {
    return Object.is(actual, value) || (actual !== null && typeof actual === 'object' && JSON.stringify(actual) === JSON.stringify(value))
  }
  if (condition.equals !== undefined) return equal(condition.equals)
  if (condition.notEquals !== undefined) return !equal(condition.notEquals)
  if (condition.in) return condition.in.some(equal)
  if (condition.notIn) return !condition.notIn.some(equal)
  return true
}

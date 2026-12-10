import type { FieldCondition } from '../../modules/native/content/types.js'

export const textOperators = ['contains', 'notContains', 'eq', 'ne', 'startsWith', 'endsWith', 'isEmpty', 'isNotEmpty'] as const
export const orderedOperators = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'] as const
export const choiceOperators = ['eq', 'ne', 'in', 'notIn'] as const
export const booleanOperators = ['isTrue', 'isFalse'] as const
const allOperators = [...textOperators, ...orderedOperators, ...choiceOperators, ...booleanOperators] as const

export type FilterOperator = typeof allOperators[number]
export type FilterOperand = string | readonly string[]
export interface FilterCondition {
  readonly field: string
  readonly operator: FilterOperator
  readonly value?: FilterOperand
  readonly join?: 'or'
}
export type FilterExpression = readonly FilterCondition[]
export const filterConditionLimit = 24
export const filterExpressionLimit = 8_000

export function isFilterOperator(value: unknown): value is FilterOperator {
  return allOperators.some(operator => operator === value)
}

export function filterOperandKind(operator: string): 'none' | 'range' | 'list' | 'single' {
  if (operator === 'isTrue' || operator === 'isFalse' || operator === 'isEmpty' || operator === 'isNotEmpty') return 'none'
  if (operator === 'between') return 'range'
  if (operator === 'in' || operator === 'notIn') return 'list'
  return 'single'
}

export function parseFilterExpression(input: unknown): FilterExpression | undefined {
  if (!Array.isArray(input) || input.length > filterConditionLimit) return
  const conditions: FilterCondition[] = []
  for (const [index, raw] of input.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const { field, operator, value, join } = raw as Record<string, unknown>
    if (typeof field !== 'string' || !/^(?:[A-Za-z][A-Za-z0-9]{0,127}|\$publication|\$translation)$/.test(field) || !isFilterOperator(operator) ||
      (join !== undefined && (join !== 'or' || index === 0)) ||
      Object.keys(raw).some(key => !['field', 'operator', 'value', 'join'].includes(key))) return
    const kind = filterOperandKind(operator)
    const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 1_000 && Boolean(value.trim()) && !value.includes('\0')
    if (kind === 'none' ? value !== undefined
      : kind === 'single' ? !text(value)
      : !Array.isArray(value) || !value.every(text) || (kind === 'range' ? value.length !== 2 : !value.length || value.length > 50)) return
    conditions.push({ field, operator, ...(value === undefined ? {} : { value: value as FilterOperand }), ...(join === 'or' ? { join } : {}) })
  }
  if (JSON.stringify(conditions).length <= filterExpressionLimit) return conditions
}

/** AND has precedence. Each OR begins a new conjunction. */
export function filterGroups<T extends { readonly join?: 'or' }>(conditions: readonly T[]): T[][] {
  const groups: T[][] = []
  for (const condition of conditions) {
    if (!groups.length || condition.join === 'or') groups.push([])
    groups.at(-1)!.push(condition)
  }
  return groups
}

/** Convert an old conjunction plus a new expression without changing either query. */
export function prependFilterConditions(fixed: FilterExpression, expression: FilterExpression): FilterExpression {
  if (!fixed.length) return expression
  return [...fixed, ...expression.flatMap(({ join, ...condition }) => join
    ? [{ ...fixed[0]!, join: 'or' as const }, ...fixed.slice(1), condition] : [condition])]
}

export function comparisonForFilter(condition: FilterCondition, operand: (value: string) => string | number | undefined,
  sortValue: (value: string | number) => string | number = value => value): FieldCondition | undefined {
  const { operator, value } = condition
  switch (operator) {
    case 'isTrue': return { eq: true }
    case 'isFalse': return { eq: false }
    case 'isEmpty': return
    case 'isNotEmpty': return { isNull: false, ne: '' }
    case 'between': {
      if (!Array.isArray(value) || value.length !== 2) return
      const start = operand(value[0]!)
      const end = operand(value[1]!)
      if (start === undefined || end === undefined || sortValue(start) > sortValue(end)) return
      return { gte: start, lte: end }
    }
    case 'in':
    case 'notIn': {
      if (!Array.isArray(value) || !value.length) return
      const values = value.map(operand)
      if (values.every(item => item !== undefined)) return { [operator]: values }
      return
    }
    default: {
      if (typeof value !== 'string') return
      const parsed = operand(value)
      if (parsed !== undefined) return { [operator]: parsed }
    }
  }
}

import { choiceOperators, comparisonForFilter, orderedOperators, parseFilterExpression } from '../filter-expression.js'
import type { FilterCondition, FilterExpression, FilterOperator } from '../filter-expression.js'
import type { FieldCondition } from '../../../../modules/content/types.js'

export const mediaKinds = ['image', 'video', 'audio', 'file'] as const
export const mediaSorts = ['-createdAt', 'createdAt', 'filename', '-filename', 'size', '-size'] as const

export function mediaFilterOperators(field: string): readonly FilterOperator[] {
  if (field === 'collection' || field === 'kind') return choiceOperators
  if (field === 'createdAt' || field === 'size') return orderedOperators
  return []
}

export function mediaFilterComparison(condition: FilterCondition): FieldCondition | undefined {
  if (!mediaFilterOperators(condition.field).includes(condition.operator)) return
  return comparisonForFilter(condition, value => {
    if (condition.field === 'collection') return /^[a-z][a-z0-9-]{0,62}$/.test(value) ? value : undefined
    if (condition.field === 'kind') return mediaKinds.some(kind => kind === value) ? value : undefined
    if (condition.field === 'size') return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    const date = new Date(value)
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return value
  })
}

export function parseMediaFilterExpression(input: unknown): FilterExpression | undefined {
  const expression = parseFilterExpression(input)
  if (expression?.every(condition => mediaFilterComparison(condition))) return expression
}

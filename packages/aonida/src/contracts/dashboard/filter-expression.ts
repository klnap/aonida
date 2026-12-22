import { isDocumentId } from "../../models/identity.js"
import type { FieldCondition, Where } from "../../../../modules/content/types.js"
import { canFilterCollectionField, isNumericCollectionField, isCollectionFilterValue, readNumericCollectionFilter } from './collection.js'
import type { DashboardField } from './types.js'

export { filterConditionLimit, filterExpressionLimit, filterGroups, filterOperandKind, isFilterOperator, parseFilterExpression, prependFilterConditions } from "../filter-expression.js"
export type { FilterCondition, FilterExpression, FilterOperand, FilterOperator } from "../filter-expression.js"
import { booleanOperators, choiceOperators, comparisonForFilter, orderedOperators, textOperators } from "../filter-expression.js"
import type { FilterCondition, FilterOperator } from "../filter-expression.js"

export function filterOperators(field: DashboardField): readonly FilterOperator[] {
  if (!canFilterCollectionField(field)) return []
  if (field.type === 'checkbox') return booleanOperators
  if (field.type === 'select' || field.type === 'relationship') return choiceOperators
  if (isNumericCollectionField(field) || field.type === 'date' || field.type === 'datetime') return orderedOperators
  return textOperators
}

export function legacyFilterCondition(field: DashboardField, raw: string): FilterCondition | undefined {
  if (isNumericCollectionField(field)) {
    const numeric = readNumericCollectionFilter(raw, field)
    if (numeric) return { field: field.name, operator: numeric.operator, value: field.type === 'duration' ? raw.slice(raw.indexOf(':') + 1) : String(numeric.value) }
    return
  }
  if (field.type === 'checkbox') return raw === 'true' || raw === 'false'
    ? { field: field.name, operator: raw === 'true' ? 'isTrue' : 'isFalse' } : undefined
  return { field: field.name, operator: filterOperators(field)[0] === 'contains' ? 'contains' : 'eq', value: raw }
}

function operand(field: DashboardField, value: string): string | number | undefined {
  if (!value.trim() || value.includes('\0')) return
  if (isNumericCollectionField(field)) return readNumericCollectionFilter(`eq:${value}`, field)?.value
  if (field.type === 'relationship') return isDocumentId(value) ? value : undefined
  return isCollectionFilterValue(field, value) ? value : undefined
}

export const coverageStates = ['missing', 'partial', 'complete', 'outdated', 'pending', 'reviewed'] as const
export function coverageCondition(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('coverage:')) return
  const parts = value.split(':')
  const state = coverageStates.find(item => item === parts[1])
  if (parts.length === 3 && state && parts[2] && /^[a-zA-Z0-9_-]{1,64}$/.test(parts[2])) return { state, locale: parts[2] }
}

export function statusFilterWhere(condition: FilterCondition): Where | undefined {
  const { field, operator, value } = condition
  if (operator !== 'eq' || typeof value !== 'string') return
  const allowed = field === '$publication' ? ['draft', 'published', 'modified']
    : field === '$translation' ? ['missing', 'exists', 'published', 'unpublished'] : []
  if (allowed.includes(value) || field === '$translation' && coverageCondition(value)) return { [field]: { eq: value } }
}

export function collectionFilterWhere(field: DashboardField, condition: FilterCondition): Where | undefined {
  const { operator } = condition
  if (!filterOperators(field).includes(operator)) return
  const leaf = (expression: FieldCondition): Where => ({ [field.name]: expression })
  if (operator === 'isEmpty') return { or: [leaf({ isNull: true }), leaf({ eq: '' })] }
  const comparison = comparisonForFilter(condition, value => operand(field, value),
    field.type === 'datetime' ? value => Date.parse(String(value)) : undefined)
  if (comparison) return leaf(comparison)
}

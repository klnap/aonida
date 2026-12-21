import { OperationError } from '../../errors.js'
import type { DatabasePredicateCondition } from 'aonida/database'
import { sql } from './orm/index.js'
import type { SQL } from './orm/index.js'

export function filterConditionSql(column: SQL, operator: DatabasePredicateCondition['operator'], value: DatabasePredicateCondition['value'] | Buffer | (Buffer | null)[]): SQL {
  if (operator === 'isNull') return value === true ? sql`${column} IS NULL` : sql`${column} IS NOT NULL`
  if (operator === 'contains') return sql`POSITION(${value as string} IN ${column}) > 0`
  if (operator === 'notContains') return sql`POSITION(${value as string} IN ${column}) = 0`
  if (operator === 'startsWith') return sql`starts_with(${column}, ${value as string})`
  if (operator === 'endsWith') return sql`right(${column}, char_length(${value as string})) = ${value as string}`
  if (operator === 'containsInsensitive') return sql`POSITION(LOWER(${value as string}) IN LOWER(${column})) > 0`
  if (operator === 'in' || operator === 'notIn') {
    if (!Array.isArray(value) || value.length === 0) throw new OperationError('DATABASE_OPERATION_ERROR', `${operator} requires a non-empty list.`)
    const values = sql.join(value.map(item => sql`${item}`), sql`, `)
    return operator === 'in' ? sql`${column} IN (${values})` : sql`${column} NOT IN (${values})`
  }
  if (value === null) return operator === 'eq' ? sql`${column} IS NULL` : operator === 'ne' ? sql`${column} IS NOT NULL` : invalidQueryValue(operator)
  switch (operator) {
    case 'eq': return sql`${column} = ${value}`
    case 'ne': return sql`${column} <> ${value}`
    case 'gt': return sql`${column} > ${value}`
    case 'gte': return sql`${column} >= ${value}`
    case 'lt': return sql`${column} < ${value}`
    case 'lte': return sql`${column} <= ${value}`
    default: return invalidQueryValue(operator)
  }
}

function invalidQueryValue(operator: string): never {
  throw new OperationError('DATABASE_OPERATION_ERROR', `Operator "${operator}" cannot compare a null value.`)
}

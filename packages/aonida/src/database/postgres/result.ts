import { isOperationError, OperationError } from "../../errors.js"

export function firstRow(result: unknown): Record<string, unknown> | null { return rowsOf(result)[0] ?? null }
export function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result.filter(isRecord)
  if (isRecord(result) && Array.isArray(result.rows)) return result.rows.filter(isRecord)
  return []
}
export function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

export function databaseError(error: unknown, action: string): OperationError {
  if (isOperationError(error)) return error
  const code = isRecord(error) && typeof error.code === 'string' ? error.code : undefined
  const constraint = isRecord(error) && typeof error.constraint === 'string' ? error.constraint : ''
  if (code === '42P01' || code === '42703') return new OperationError('DATABASE_MIGRATION_ERROR',
    `The PostgreSQL schema is missing a required table or column while attempting to ${action}; review and apply the application migrations.`, { cause: error })
  if (code === '23505' && constraint.startsWith('uqf_')) return new OperationError('UNIQUE_CONFLICT', 'The indexed field combination is already in use.')
  if (code === '23505' && constraint.includes('parent_locale')) return new OperationError('DUPLICATE_DOCUMENT_LOCALE', 'A document already has a localized record for this locale.', { cause: error })
  if (code === '23505' && constraint.includes('singleton')) return new OperationError('SINGLETON_CONFLICT', 'A singleton model already has its single document.', { cause: error })
  if (code === '23505') return new OperationError('UNIQUE_CONFLICT', `PostgreSQL rejected a duplicate value while attempting to ${action}.`, { cause: error })
  if (code === '23503') return new OperationError('RELATIONSHIP_CONFLICT', `PostgreSQL rejected a relationship or delete because it would violate referential integrity while attempting to ${action}.`, { cause: error })
  const isConnectionError = code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'CONNECTION_ENDED'
  const errorCode = action === 'transaction' ? 'DATABASE_TRANSACTION_ERROR' : isConnectionError || action === 'close connection' ? 'DATABASE_CONNECTION_ERROR' : 'DATABASE_OPERATION_ERROR'
  return new OperationError(errorCode, `PostgreSQL could not ${action}${code ? ` (code ${code})` : ''}.`, { cause: error })
}

export async function safeOperation<T>(action: string, operation: () => Promise<T>): Promise<T> {
  try { return await operation() }
  catch (error) { throw databaseError(error, action) }
}

export function timestampValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.valueOf())) return parsed.toISOString()
  }
  throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL returned an invalid system timestamp.')
}
export { exactToken, openField, sealField, transformSnapshot } from './protected-value.js'

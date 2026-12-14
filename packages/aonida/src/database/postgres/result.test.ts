import { describe, expect, test } from 'vite-plus/test'
import { isOperationError, OperationError } from '../../errors.js'
import { databaseError } from './result.js'

describe('PostgreSQL error normalization', () => {
  test('preserves framework operation errors from a second module identity', () => {
    const error = new Error('[CONCURRENCY_CONFLICT] Document changed.')
    error.name = 'OperationError'
    Object.assign(error, { code: 'CONCURRENCY_CONFLICT' })
    Object.defineProperty(error, Symbol.for('aonida.OperationError'), { value: true })

    expect(isOperationError(error)).toBe(true)
    expect(databaseError(error, 'transaction')).toBe(error)
    expect((databaseError(error, 'transaction') as OperationError).message).toContain('CONCURRENCY_CONFLICT')
  })
})

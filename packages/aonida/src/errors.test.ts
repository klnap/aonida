import { expect, test } from 'vite-plus/test'
import { errorCategory, validationIssuesFrom } from './errors.js'

test.each([
  ['API_KEY_REQUIRED', 'authentication'],
  ['CONTENT_KEY_FORBIDDEN', 'authorization'],
  ['TRANSFER_ACCESS_DENIED', 'authorization'],
  ['UNIQUE_CONFLICT', 'integrity'],
  ['RELATIONSHIP_CONFLICT', 'integrity'],
  ['VERSION_CONFLICT', 'conflict'],
  ['INVALID_OPERATION_OUTPUT', 'unexpected'],
  ['INVALID_REQUEST', 'invalid_input'],
  ['DATABASE_MIGRATION_ERROR', 'migration'],
  ['DATABASE_CONNECTION_ERROR', 'unavailable'],
  ['DATABASE_OPERATION_ERROR', 'persistence'],
  ['OUTCOME_UNKNOWN', 'unknown_outcome'],
  ['module.unrecognized', 'unexpected'],
])('classifies %s as %s', (code, category) => {
  expect(errorCategory(code)).toBe(category)
})

test('normalizes indexed issue paths and drops internal metadata and malformed entries', () => {
  expect(validationIssuesFrom({ issues: [
    null, { path: 'title', code: 'invalid_type', message: 'Invalid' },
    { path: ['items', 2, 'title'], code: 'invalid_type', message: 'Expected text', input: 'private', secret: true },
  ] })).toEqual([{ path: 'items[2].title', code: 'invalid_type', message: 'Expected text' }])
  expect(validationIssuesFrom(null)).toEqual([])
})

test('bounds the number of input issues examined', () => {
  const issues = Array.from({ length: 60 }, (_, i) => ({ path: [i], code: 'invalid', message: 'Invalid' }))
  const result = validationIssuesFrom({ issues })
  expect(result).toHaveLength(50)
  expect(result.at(-1)?.path).toBe('[49]')
})

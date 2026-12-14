import { expect, test } from 'vite-plus/test'
import { validatePage } from './query.js'

test('resolves default and boundary pagination inputs', () => {
  expect(validatePage(undefined, undefined)).toEqual({ page: 1, limit: 20, offset: 0 })
  expect(validatePage(3, 100)).toEqual({ page: 3, limit: 100, offset: 200 })
  expect(validatePage(Number.MAX_SAFE_INTEGER, 1)).toEqual({
    page: Number.MAX_SAFE_INTEGER, limit: 1, offset: Number.MAX_SAFE_INTEGER - 1,
  })
})

test.each([[0, 20], [1.5, 20], [NaN, 20], [1, 0], [1, 101], [1, 1.5], [Number.MAX_SAFE_INTEGER, 2]])(
  'rejects invalid pagination (%s, %s)', (page, limit) => {
    expect(() => validatePage(page, limit)).toThrow()
  },
)

test('rejects an unsafe page even when subtracting one produces a safe offset', () => {
  expect(() => validatePage(Number.MAX_SAFE_INTEGER + 1, 1)).toThrow('page must be a positive integer')
})

test('reports the supported-range failure when only the offset overflows', () => {
  expect(() => validatePage(Number.MAX_SAFE_INTEGER, 2)).toThrow('pagination offset exceeds the supported range')
})

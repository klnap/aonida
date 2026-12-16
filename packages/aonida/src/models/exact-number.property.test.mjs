import { expect, test } from 'vite-plus/test'
import fc from 'fast-check'
import {
  addDecimals,
  compareDecimals,
  multiplyDecimals,
  normalizeDecimal,
  normalizeBigInteger,
} from './exact-number.js'

const integer = fc.bigInt({ min: -(10n ** 40n), max: 10n ** 40n })
test('decimal arithmetic preserves integer values beyond safe floating-point precision', () => {
  fc.assert(
    fc.property(integer, integer, (a, b) => {
      const x = String(a),
        y = String(b)
      expect(normalizeBigInteger(x)).toBe(x)
      expect(addDecimals(x, y, 82, 0)).toBe(String(a + b))
      expect(multiplyDecimals(x, y, 82, 0)).toBe(String(a * b))
      expect(compareDecimals(x, y)).toBe(a === b ? 0 : a < b ? -1 : 1)
    }),
    { seed: 15301, numRuns: 400 },
  )
})
test('half-even ties choose the nearest even integer and never produce signed zero', () => {
  fc.assert(
    fc.property(integer, (value) => {
      const expected = value % 2n === 0n ? value : value + (value < 0n ? -1n : 1n)
      expect(normalizeDecimal(value + '.5', 42, 0, 'half-even')).toBe(String(expected))
    }),
    { seed: 15302, numRuns: 400 },
  )
})

test('rounding decisions depend on the retained digit, full remainder and tie mode', () => {
  expect(normalizeDecimal('1.35', 4, 1, 'half-even')).toBe('1.4')
  expect(normalizeDecimal('1.134', 4, 2, 'half-even')).toBe('1.13')
  expect(normalizeDecimal('102.5', 4, 0, 'half-even')).toBe('102')
  expect(normalizeDecimal('1.125', 4, 2, 'half-even')).toBe('1.12')
  expect(normalizeDecimal('1.124', 4, 2, 'half-up')).toBe('1.12')
  expect(normalizeDecimal('1.126', 4, 2, 'half-even')).toBe('1.13')
  expect(normalizeDecimal('1.123', 4, 2, 'half-even')).toBe('1.12')
})

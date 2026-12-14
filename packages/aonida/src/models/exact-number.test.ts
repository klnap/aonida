import { expect, test } from 'vite-plus/test'
import { addDecimals, compareDecimals, divideDecimals, multiplyDecimals, normalizeBigInteger, normalizeDecimal } from './exact-number.js'

test('rounds purely fractional decimals without admitting integer overflow', () => {
  expect(normalizeDecimal('0.125', 2, 2, 'half-up')).toBe('0.13')
  expect(normalizeDecimal('-0.125', 2, 2, 'half-up')).toBe('-0.13')
  expect(normalizeDecimal('0.995', 2, 2, 'half-up')).toBeUndefined()
})

test('applies explicit rounding, preserves precision and serializes signed zero canonically', () => {
  expect(normalizeDecimal('1.2450', 4, 2, 'half-even')).toBe('1.24')
  expect(normalizeDecimal('1.2550', 4, 2, 'half-even')).toBe('1.26')
  expect(normalizeDecimal('-0.009', 4, 2, 'toward-zero')).toBe('0.00')
  expect(normalizeDecimal('1.001', 4, 2)).toBeUndefined()
  expect(normalizeDecimal('1e2', 4, 2)).toBeUndefined()
  expect(normalizeBigInteger('-0001', 1)).toBe('-1')
  expect(normalizeBigInteger('10', 1)).toBeUndefined()
})

test('calculates on decimal strings without floating-point coercion', () => {
  expect(addDecimals('9007199254740992.01', '0.09', 20, 2)).toBe('9007199254740992.10')
  expect(compareDecimals('9007199254740992.01', '9007199254740992.02')).toBe(-1)
  expect(compareDecimals('-1.00', '-1')).toBe(0)
  expect(multiplyDecimals('-0.25', '1.2', 2, 2)).toBe('-0.30')
  expect(divideDecimals('1', '8', 2, 2, 'half-even')).toBe('0.12')
  expect(divideDecimals('3', '8', 2, 2, 'half-even')).toBe('0.38')
  expect(divideDecimals('1', '3', 2, 2)).toBeUndefined()
  expect(divideDecimals('1', '0', 2, 2)).toBeUndefined()
})

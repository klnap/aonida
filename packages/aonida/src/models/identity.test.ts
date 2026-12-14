import { describe, expect, it } from 'vite-plus/test'
import { createDocumentId, defaultDocumentIdPrefix, isDocumentId, validateDocumentIdPrefix } from './identity.js'

describe('document TypeIDs', () => {
  it('derives deterministic snake_case prefixes and preserves valid prefixes', () => {
    expect(defaultDocumentIdPrefix('productVariant')).toBe('product_variant')
    expect(createDocumentId('prd')).toMatch(/^prd_[0-9a-hjkmnp-tv-z]{26}$/)
    expect(createDocumentId('product_variant')).toMatch(/^product_variant_[0-9a-hjkmnp-tv-z]{26}$/)
  })

  it('accepts legacy and model-specific document IDs', () => {
    expect(isDocumentId('doc_aaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(true)
    expect(isDocumentId('product_variant_aaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(true)
    expect(isDocumentId('1product_aaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(false)
    expect(isDocumentId('product_aaaaaaaaaaaaaaaaaaaaaaaaa!')).toBe(false)
  })

  it('encodes ordered UUIDv7 values with canonical padding and variant bits', () => {
    const ids = Array.from({ length: 256 }, () => createDocumentId('product_variant'))
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort()).toEqual(ids)
    for (const id of ids) {
      const suffix = id.slice('product_variant_'.length)
      expect(suffix).toMatch(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/)
      const value = [...suffix].reduce((n, c) => n * 32n + BigInt('0123456789abcdefghjkmnpqrstvwxyz'.indexOf(c)), 0n)
      expect((value >> 76n) & 15n).toBe(7n)
      expect((value >> 62n) & 3n).toBe(2n)
    }
  })

  it('rejects invalid prefixes', () => {
    for (const prefix of ['', 'Product', '1x', 'x1', 'x_', 'bad-prefix', `${'a'.repeat(64)}`]) {
      expect(() => validateDocumentIdPrefix(prefix)).toThrow(TypeError)
    }
  })
})

it('checks the complete unboxed identifier without coercing an object', () => {
  const suffix = '0'.repeat(26)
  const id = `a_${suffix}`
  expect(isDocumentId(id)).toBe(true)
  expect(isDocumentId(`${'a'.repeat(63)}_${suffix}`)).toBe(true)
  expect(isDocumentId(`${'a'.repeat(64)}_${suffix}`)).toBe(false)
  expect(isDocumentId(`${id}tail`)).toBe(false)
  expect(isDocumentId({ toString: () => id })).toBe(false)
})

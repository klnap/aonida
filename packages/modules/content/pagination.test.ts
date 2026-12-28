import { expect, test } from 'vite-plus/test'
import { normalizePagination, pageMetadata, paginationLimits } from 'aonida/models/pagination'
import { cursorContext, decodeCursor, encodeCursor } from 'aonida/execution/pagination-cursor'

test('defaults, independent endpoint caps and invalid configuration', () => {
  expect(paginationLimits()).toEqual({ defaultLimit: 20, maxLimit: 100, maxUnpaginatedItems: 1000 })
  expect(normalizePagination(true)).toEqual(normalizePagination(undefined))
  expect(normalizePagination(false).limit).toBe(1000)
  expect(normalizePagination(false, { maxUnpaginatedItems: 5 }, 4).limit).toBe(4)
  expect(normalizePagination(true, { defaultLimit: 35 }, 15).limit).toBe(15)
  for (const config of [{ defaultLimit: 101 }, { maxLimit: 0 }, { maxUnpaginatedItems: 0.1 }, { maxLimit: 2 ** 53 }])
    expect(() => paginationLimits(config)).toThrow()
  for (const input of [null, [], 0, { page: 0 }, { page: -1 }, { limit: 0 }, { limit: 101 }, { total: 1 },
    { page: Number.MAX_SAFE_INTEGER }, { page: 1.5 }, { offset: 1 }, { mode: 'x' }, { after: 'x' },
    { mode: 'cursor', page: 1 }, { mode: 'cursor', after: '' }, { mode: 'cursor', after: 'a', before: 'b' }])
    expect(() => normalizePagination(input)).toThrow()
})

test('page navigation uses observed results and evidence for the preceding page', () => {
  const page = (page: number, size: number, total?: number, prev = false, next = false) =>
    pageMetadata(normalizePagination({ page, total: total !== undefined }), size, { prev, next, ...(total !== undefined && { total }) })
  expect(page(1, 0, 0)).toEqual({ mode: 'page', limit: 20, page: 1, range: { from: 0, to: 0 },
    total: { items: 0, pages: 0 }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } })
  expect(page(2, 20, undefined, true, true)).toEqual({ mode: 'page', limit: 20, page: 2, range: { from: 21, to: 40 },
    nav: { has: { prev: true, next: true }, pages: { prev: 1, next: 3 } } })
  expect(page(13, 7, 247)).toMatchObject({ range: { from: 241, to: 247 }, total: { items: 247, pages: 13 }, nav: { pages: { prev: 12, next: null } } })
  for (const total of [undefined, 247]) {
    expect(page(14, 0, total, true)).toMatchObject({ range: { from: 0, to: 0 }, nav: { pages: { prev: 13, next: null } } })
    expect(page(15, 0, total)).toMatchObject({ page: 15, nav: { pages: { prev: null, next: null } } })
  }
  expect(() => pageMetadata(normalizePagination(false), 1000, { prev: false, next: true })).toThrow()
})

test('encrypted boundaries preserve exact values and bind canonical query semantics', () => {
  const secret = 'a'.repeat(32)
  const keys = [null, '2026-03-01 01:02:03.123456+00', '9223372036854775807', '1.000000000000000000001', 'private']
  const context = cursorContext({ model: 'post', actor: 'owner' })
  const token = encodeCursor(secret, context, keys)
  expect(token).not.toContain('private')
  expect(decodeCursor(secret, cursorContext({ actor: 'owner', model: 'post' }), token, keys.length)).toEqual(keys)
  expect(decodeCursor(secret, cursorContext({ actor: 'reader', model: 'post' }), token, keys.length)).toBeUndefined()
  for (const bad of [token + 'x', token.slice(0, -2), token.replace('v2.', 'v1.'), ''])
    expect(decodeCursor(secret, context, bad, keys.length)).toBeUndefined()
})

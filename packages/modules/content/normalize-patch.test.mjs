import { expect, test } from 'vite-plus/test'
import { normalizePatch } from './normalize-patch.js'

test('normalizes only named text inside submitted group, block and array rows', () => {
  const title = { name: 'title', type: 'text', normalize: value => value.trim() }
  const fields = [{ name: 'rows', type: 'array', fields: [{ name: 'group', type: 'group', fields: [
    { name: 'body', type: 'blocks', blocks: [{ id: 'hero', fields: [title] }] },
  ] }] }]
  const input = { rows: [{ id: 'row', group: { body: [{ id: 'block', type: 'hero', title: ' X ' }] } }] }
  expect(normalizePatch(fields, input).rows[0].group.body[0]).toEqual({ id: 'block', type: 'hero', title: 'X' })
  expect(input.rows[0].group.body[0].title).toBe(' X ')
  expect(normalizePatch([title], { title: null })).toEqual({ title: null })
  expect(normalizePatch([], input)).toBe(input)
})

test('normalization fails closed without leaking callback details', () => {
  for (const normalize of [() => 3, () => { throw new Error('confidential') }]) {
    expect(() => normalizePatch([{ name: 'title', normalize }], { title: 'X' })).toThrow(
      expect.objectContaining({ message: "[VALIDATION_FAILED] Text normalization failed.", validation: { path: 'document.title', reason: 'invalid' } }),
    )
  }
})

import { expect, test } from 'vite-plus/test'
import type { CompiledField } from 'aonida/models/schema'
import { mergePublication } from './snapshot.js'

const fields = [
  { name: 'title', type: 'text', localized: true },
  { name: 'cover', type: 'relationship' },
  { name: 'authors', type: 'relationship', hasMany: true },
  { name: 'info', type: 'group', fields: [{ name: 'name', type: 'text', localized: true }, { name: 'year', type: 'number' }] },
] as unknown as CompiledField[]
const base = { title: 'Art', cover: 'old', authors: ['a', 'b'], info: { name: 'Museum', year: 1900 } }

test('a later English publication keeps a Polish shared change, including mixed groups', () => {
  const pl = { ...base, title: 'Sztuka' }
  const published = mergePublication(fields, pl, { ...pl, cover: 'new', info: { ...pl.info, year: 1910 } }, pl)
  const en = { ...base, title: 'Arts', info: { ...base.info, name: 'Gallery' } }
  expect(mergePublication(fields, base, en, { ...published, title: base.title })).toEqual({
    ...en, cover: 'new', info: { name: 'Gallery', year: 1910 },
  })
})

test.each(['title', 'cover'])('conflicting changes to %s fail without disclosing values', key => {
  expect(() => mergePublication(fields, base, { ...base, [key]: null }, { ...base, [key]: 'other' }))
    .toThrowError(expect.objectContaining({ code: 'CONCURRENCY_CONFLICT' }))
})

test('ordered references are atomic and explicit nulls survive', () => {
  const draft = { ...base, authors: ['b', 'a'], cover: null }
  expect(() => mergePublication(fields, base, draft, { ...base, authors: ['a'] })).toThrow()
  const merged = mergePublication(fields, base, draft, draft)
  draft.authors.reverse()
  expect(merged).toEqual({ ...base, authors: ['b', 'a'], cover: null })
  expect(mergePublication(fields, base, { title: 'Art' }, base)).toEqual({ title: 'Art' })
})

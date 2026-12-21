import { expect, test } from 'vite-plus/test'
import { assertImmutable, initializeFields } from './field-policies.js'

test('resolves nested defaults without replacing explicit falsy values', () => {
  const values = [null, '', 0, false, []]
  const fields = values.map((value, i) => ({ name: 'f' + i, initialize: () => 'overwritten' }))
  const data = Object.fromEntries(values.map((value, i) => ['f' + i, value]))
  const context = { model: 'items', locale: 'pl', localizedOnly: true }
  expect(initializeFields(fields, data, { ...context, localizedOnly: false })).toEqual(data)
  expect(initializeFields([{ name: 'shared', initialize: () => 'no' }, {
    name: 'group', type: 'group', fields: [{ name: 'lang', localized: true, initialize: ({ locale }) => locale }],
  }], {}, context)).toEqual({ group: { lang: 'pl' } })
  expect(() => initializeFields([{ name: 'x', localized: true, initialize: () => NaN }], {}, context)).toThrow(/Invalid dynamic default/)
})

test('row identity survives reorder, replacement and removal cannot clear immutable values', () => {
  const fields = [{ type: 'array', name: 'items', fields: [{ name: 'sku', immutable: true }] }]
  const a = { id: 'a', sku: 'A' }, b = { id: 'b', sku: 'B' }
  const check = items => assertImmutable(fields, { items: [a, b] }, { items })
  expect(() => check([b, a])).not.toThrow()
  for (const rows of [[a], [b, { ...a, sku: null }], [a, { ...b, id: 'new' }]]) expect(() => check(rows)).toThrow(/immutable/)
})

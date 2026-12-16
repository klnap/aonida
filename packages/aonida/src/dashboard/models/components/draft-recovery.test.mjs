import { expect, test } from 'vite-plus/test'
import { recoveryChanges, recoveryField, recoveryScope, storeRecovery } from './draft-recovery.js'

const title = { name: 'title', type: 'text', localized: true }
const hidden = { name: 'token', type: 'text', trackChanges: false }
const group = { name: 'meta', type: 'group', fields: [title, hidden] }
const model = { id: 'post', fields: [group, { name: 'rank', type: 'number' }] }
const en = { locale: 'en', key: 'english' }
const shared = { shared: true, key: 'shared' }

test('a saved draft is isolated by user, server, schema, model, document and locale', async () => {
  const identity = ['alice', '/api', model, 'one', 'en']
  const key = await recoveryScope(...identity)
  expect(await recoveryScope(...structuredClone(identity))).toBe(key)
  for (const [index, value] of [
    'bob',
    '/other',
    { ...model, id: 'page' },
    'two',
    'fr',
    { ...model, fields: [title] },
  ].entries()) {
    expect(await recoveryScope(...identity.with(index === 5 ? 2 : index, value))).not.toBe(key)
  }
})

test('recovery drops malformed, removed, private and wrong-locale changes before applying edits', () => {
  const entry = (key) => ({ key: JSON.stringify(key), before: 'old', after: 'draft' })
  const localized = entry(['en', 'meta', 'title'])
  const rank = { key: '[null,"rank"]', before: 1, after: 2 }
  const entries = [
    { key: 'broken' },
    entry({}),
    entry([]),
    entry(['en', 0]),
    entry(['en', 'removed']),
    entry(['en', 'meta']),
    entry(['en', 'meta', 'token']),
    entry(['fr', 'meta', 'title']),
    entry([null, 'meta', 'title']),
    entry(['en', 'rank']),
    entry([null, 'rank', 'title']),
    localized,
    rank,
  ]
  expect(recoveryChanges({ entries }, model, [en, shared])).toEqual([
    {
      ...localized,
      field: title,
      scope: en,
      name: 'english.meta.title',
      path: ['meta', 'title'],
      details: [],
    },
    {
      ...rank,
      field: model.fields[1],
      scope: shared,
      name: 'shared.rank',
      path: ['rank'],
      details: [],
    },
  ])
})

test('private subfields, redacted values and oversized UTF-8 data never reach browser storage', async () => {
  expect(recoveryField(group)).toBe(false)
  expect(recoveryField({ type: 'blocks', blocks: [{ fields: [title, hidden] }] })).toBe(false)
  for (const change of [
    { field: group },
    { field: title, redacted: true },
    { field: { type: 'unknown' } },
    { field: title, after: 'ą'.repeat(65536) },
  ]) {
    expect(await storeRecovery('id', 'scope', 1, [change])).toBe(false)
  }
})

import { expect, test } from 'vite-plus/test'
import { diffContent } from './diff.js'

function compare(field, before, after) {
  return diffContent(
    { fields: [{ name: 'body', localized: true, ...field }] },
    { body: before },
    { body: after },
    { stage: 'published', locale: 'pl' },
  )
}
const value = (value) => ({ kind: 'value', value })
const missing = { kind: 'missing' }

test('membership changes do not count shifted relationships as moves', () => {
  const field = { type: 'relationship', hasMany: true }
  const before = ['a', 'b', 'c', 'd']
  const { changes } = compare(field, before, ['new', 'd', 'b', 'c'])
  expect(changes.map((c) => [c.path.at(-1).id, c.kind, c.before, c.after])).toEqual([
    ['a', 'removed', value('a'), missing],
    ['new', 'added', missing, value('new')],
    ['d', 'moved', value(3), value(1)],
  ])
  expect(compare(field, before, ['x', ...before]).changes.map((c) => c.kind)).toEqual(['added'])
})

test('changing a block type uses each schema for its own side and drops untracked and shared fields', () => {
  const field = {
    type: 'blocks',
    blocks: ['quote', 'photo'].map((id) => ({
      id,
      fields: [
        { name: id, type: 'text', localized: true },
        { name: 'notes', type: 'text', localized: true, trackChanges: false },
        { name: 'shared', type: 'text', localized: false },
      ],
    })),
  }
  const old = { id: 'row', type: 'quote', quote: 'Before', notes: 'private', shared: 'global' }
  const next = { id: 'row', type: 'photo', photo: 'After', notes: 'private2', shared: 'global2' }
  const result = compare(field, [old], [next])
  expect(result.changedFields).toEqual(['body', 'body.photo', 'body.quote'])
  expect(result.changes.map((c) => [c.kind, c.before, c.after])).toEqual([
    ['modified', value({ id: 'row', type: 'quote' }), value({ id: 'row', type: 'photo' })],
    ['removed', value('Before'), missing],
    ['added', missing, value('After')],
  ])
  for (const change of result.changes) {
    expect(change.path[1]).toEqual({ type: 'block', id: 'row' })
    expect(change.scope).toEqual({ stage: 'published', locale: 'pl', shared: false })
  }
})

test('table comparisons keep row and column identities through concurrent reordering, renames and cell edits', () => {
  const col = (id) => ({ id, label: id, type: 'text' })
  const row = (id, cells = {}) => ({ id, cells })
  const before = {
    columns: ['a', 'b', 'c'].map(col),
    rows: [row('p', { a: 'old' }), row('q'), row('r')],
  }
  const after = {
    columns: [col('c'), { ...col('a'), label: 'renamed' }, col('b')],
    rows: [row('r'), row('p', { a: 'new' }), row('q')],
  }
  const { changes } = compare({ type: 'table' }, before, after)
  expect(changes).toHaveLength(4)
  expect(changes.map((c) => [c.kind, c.path.at(-1)])).toEqual(
    expect.arrayContaining([
      ['moved', { type: 'tableColumn', id: 'c' }],
      ['modified', { type: 'tableColumn', id: 'a' }],
      ['moved', { type: 'tableRow', id: 'r' }],
      ['modified', { type: 'tableCell', rowId: 'p', columnId: 'a' }],
    ]),
  )
  expect(changes.find((c) => c.path.at(-1).type === 'tableCell')).toMatchObject({
    before: value('old'),
    after: value('new'),
  })
})

test('added and removed table rows report their cells without copying oversized values', () => {
  const table = (id, text) => ({
    columns: [{ id: 'title', type: 'text', label: 'Title' }],
    rows: [{ id, cells: { title: text } }],
  })
  const { changes } = compare(
    { type: 'table' },
    table('old', 'first'),
    table('new', 'x'.repeat(20000)),
  )
  expect(changes.map((c) => [c.kind, c.before, c.after])).toEqual([
    ['removed', value({ id: 'old' }), missing],
    ['added', missing, value({ id: 'new' })],
    ['removed', value('first'), missing],
    ['added', missing, { kind: 'redacted' }],
  ])
})

const paragraph = (id, ...content) => ({ type: 'paragraph', attrs: { id }, content })
const doc = (...content) => ({ type: 'doc', content })
const text = (text, ...marks) => ({ type: 'text', text, marks: marks.map((type) => ({ type })) })
test('equivalent rich text splits and mark ordering produce no noise while edited runs retain node identity', () => {
  const field = { type: 'richText' }
  const before = doc(
    paragraph('p', text('ab', 'bold', 'italic'), { type: 'hardBreak' }, text('end')),
  )
  const split = doc(
    paragraph('p', text('a', 'italic', 'bold'), text('b', 'bold', 'italic'), text('\nend')),
  )
  expect(compare(field, before, split)).toEqual({
    changes: [],
    changedFields: [],
    comparable: true,
  })
  const after = doc(paragraph('p', text('ab', 'bold', 'italic'), text('\nnext')))
  const { changes } = compare(field, before, after)
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({
    kind: 'modified',
    path: [
      { type: 'field', name: 'body' },
      { type: 'richTextNode', id: 'p', nodeType: 'paragraph' },
      { type: 'richTextText', index: 1 },
    ],
    before: value({ text: '\nend', marks: [] }),
    after: value({ text: '\nnext', marks: [] }),
  })
})

test('ambiguous historical identities fail closed without exposing the original payload', () => {
  const row = { id: 'same', cells: { title: 'private' } }
  for (const [type, before, after] of [
    ['array', [row, row], []],
    ['table', { rows: [row, row] }, { rows: [] }],
    ['richText', doc(paragraph('p', text('private')), paragraph('p')), doc()],
  ]) {
    const result = compare({ type }, before, after)
    expect(result.comparable).toBe(false)
    expect(result.changes).toMatchObject([
      { kind: 'modified', before: { kind: 'redacted' }, after: { kind: 'redacted' } },
    ])
    expect(JSON.stringify(result)).not.toContain('private')
  }
})

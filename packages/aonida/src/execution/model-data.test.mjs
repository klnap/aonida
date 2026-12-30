import { expect, test } from 'vite-plus/test'
import { preserveRevisionFields } from './model-data.js'

test('restoring an array row keeps untracked group children by row ID', () => {
  const fields = [{ name: 'rows', type: 'array', fields: [
    { name: 'details', type: 'group', fields: [
      { name: 'label', type: 'text' },
      { name: 'private', type: 'text', trackChanges: false },
    ] },
  ] }]
  const current = { rows: ['a', 'b'].map(id => ({ id, details: { label: 'new', private: id } })) }
  const recorded = { rows: ['b', 'a'].map(id => ({ id, details: { label: 'old' } })) }
  preserveRevisionFields(fields, recorded, current)
  expect(recorded.rows).toEqual(['b', 'a'].map(id => ({ id, details: { label: 'old', private: id } })))
})

import { expect, test } from 'vite-plus/test'
import { occurrencePath } from './occurrence-path.js'

test('nested row and block errors follow submitted IDs and disappear with removed occurrences', () => {
  const block = { id: 'hero', type: 'hero', title: 'value' }
  const row = { id: 'row', blocks: [block] }
  const before = { rows: [row] }
  const path = 'rows.0.blocks.0.title'
  const after = { rows: [{ id: 'added' }, { ...row, blocks: [{ ...block, id: 'duplicate' }, block] }] }
  expect(occurrencePath(path, before, after)).toBe('rows.1.blocks.1.title')
  expect(occurrencePath(path, before, { rows: [{ ...row, blocks: [] }] })).toBeUndefined()
  expect(occurrencePath(path, before, { rows: [{ id: 'other' }] })).toBeUndefined()
})

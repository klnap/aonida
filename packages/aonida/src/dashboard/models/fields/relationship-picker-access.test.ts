import { expect, test } from 'vite-plus/test'
import { canOpenRelatedPreview } from './relationship-picker-access.js'

const opened = {
  recordId: 'author-1',
  openedScope: 'first',
  currentScope: 'first',
  available: true,
  selectedIds: ['author-1'],
  canPeek: () => true,
}

test('related preview opens when the current scope, selection and permission still match', () => {
  expect(canOpenRelatedPreview(opened)).toBe(true)
})

test.each([
  ['permission', { canPeek: () => false }],
  ['scope', { currentScope: 'second' }],
  ['selection', { selectedIds: [] }],
  ['availability', { available: false }],
])('related preview is rejected when current %s changed after opening', (_change, current) => {
  expect(canOpenRelatedPreview({ ...opened, ...current })).toBe(false)
})

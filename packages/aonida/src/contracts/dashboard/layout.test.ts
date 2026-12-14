import { describe, expect, test } from 'vite-plus/test'
import { parseLayoutPreference } from './layout.js'
import { parseTablePerspectives } from './perspectives.js'

describe('parseLayoutPreference', () => {
  test('accepts well-formed data', () => expect(parseLayoutPreference({ version: 1, zones: { main: ['fields'] }, hidden: [] })).toBeDefined())
  test.each([null, 'x', { version: 2, zones: {}, hidden: [] }, { version: 1, zones: [], hidden: [] }, { version: 1, zones: { main: [1] }, hidden: [] }, { version: 1, zones: { Main: [] }, hidden: [] }, { version: 1, zones: {}, hidden: ['A B'] }])(
    'rejects %j', raw => expect(parseLayoutPreference(raw)).toBeUndefined())
})

describe('parseTablePerspectives', () => {
  const saved = { version: 1, activeId: 'all', defaultId: 'all', items: [{ id: 'all', name: 'All articles',
    columns: { order: ['title', 'updatedAt'], visibility: { title: true, updatedAt: false }, widths: { title: 280 } },
    filters: { status: 'draft' }, sorting: { id: 'updatedAt', desc: true } }] }
  test('preserves supported serializable table configuration', () => expect(parseTablePerspectives(saved)).toEqual(saved))
  test('rejects malformed, oversized, duplicate, or dangling configurations', () => {
    expect(parseTablePerspectives(null)).toBeUndefined()
    expect(parseTablePerspectives({ ...saved, version: 2 })).toBeUndefined()
    expect(parseTablePerspectives({ ...saved, activeId: 'missing' })).toBeUndefined()
    expect(parseTablePerspectives({ ...saved, items: [...saved.items, ...saved.items] })).toBeUndefined()
    expect(parseTablePerspectives({ ...saved, items: Array.from({ length: 51 }, (_, index) => ({ ...saved.items[0]!, id: `p${index}` })) })).toBeUndefined()
    expect(parseTablePerspectives({ ...saved, items: [{ ...saved.items[0]!, columns: { ...saved.items[0]!.columns, widths: { title: 5000 } } }] })).toBeUndefined()
    const tooDeep = { ...saved.items[0]!, filters: { field: { bad: { nested: { deeper: { too: 'deep' } } } } } }
    expect(parseTablePerspectives({ ...saved, items: [tooDeep] })).toBeUndefined()
  })
})

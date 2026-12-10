import { describe, expect, test } from 'bun:test'
import type { TablePerspective } from '@aonida/runtime/dashboard-contract'
import { clampTableColumnWidth, resolveInitialTablePerspective, resolveTablePerspective } from './resolve-table-perspective.js'
import type { TablePerspectiveColumnCapability } from './resolve-table-perspective.js'

const columns: TablePerspectiveColumnCapability[] = [
  { id: 'title', required: true, defaultVisible: true, defaultWidth: 240, sortable: true },
  { id: 'status', required: false, defaultVisible: false, defaultWidth: 160, sortable: true },
  { id: 'updatedAt', required: false, defaultVisible: true, defaultWidth: 180, sortable: false },
]
const defaults: Pick<TablePerspective, 'columns' | 'sorting'> = {
  columns: { order: ['title', 'status', 'updatedAt'], visibility: { title: true, status: false, updatedAt: true }, widths: { title: 240, status: 160, updatedAt: 180 } },
  sorting: { id: 'title', desc: false },
}

describe('resolveTablePerspective', () => {
  test('bounds interactive widths to the configured minimum and maximum', () => {
    expect(clampTableColumnWidth(20)).toBe(32)
    expect(clampTableColumnWidth(1300)).toBe(1200)
    expect(clampTableColumnWidth(90, 80, 100)).toBe(90)
  })

  test('uses the personal default before the last active view when opening a table', () => {
    const active = { id: 'active', name: 'Active', columns: defaults.columns, filters: {}, sorting: defaults.sorting }
    const personalDefault = { ...active, id: 'default', name: 'Default' }
    expect(resolveInitialTablePerspective({ version: 1, items: [active, personalDefault], activeId: active.id, defaultId: personalDefault.id })?.id).toBe('default')
    expect(resolveInitialTablePerspective({ version: 1, items: [active], activeId: active.id })?.id).toBe('active')
  })

  test('drops removed or restricted columns and appends new columns in developer order', () => {
    const result = resolveTablePerspective({
      columns: { order: ['status', 'removed', 'title'], visibility: { status: true, title: false, removed: true }, widths: { status: 300, removed: 400 } },
      filters: { removed: 'x', status: 'draft' }, sorting: { id: 'removed', desc: true },
    }, defaults, [...columns, { id: 'newField', required: false, defaultVisible: true, defaultWidth: 120, sortable: false }, { id: 'internal', required: false, defaultVisible: false, defaultWidth: 120, sortable: false }],
    (id, value) => id === 'status' && value === 'draft')

    expect(result.columns.order).toEqual(['status', 'title', 'updatedAt', 'newField', 'internal'])
    expect(result.columns.visibility).toEqual({ title: true, status: true, updatedAt: true, newField: true, internal: false })
    expect(result.columns.widths).toEqual({ title: 240, status: 300, updatedAt: 180, newField: 120, internal: 120 })
    expect(result.filters).toEqual({ status: 'draft' })
    expect(result.sorting).toEqual({ id: 'title', desc: false })
  })

  test('preserves sorting on a hidden supported column and honors an explicit unsorted state', () => {
    const saved = { columns: { order: ['title', 'status'], visibility: { title: true, status: false }, widths: {} }, filters: {}, sorting: { id: 'status', desc: true } }
    expect(resolveTablePerspective(saved, defaults, columns, () => true).sorting).toEqual({ id: 'status', desc: true })
    expect(resolveTablePerspective({ ...saved, sorting: { id: '', desc: false } }, defaults, columns, () => true).sorting).toEqual({ id: '', desc: false })
  })

  test('clamps developer widths and restores defaults for invalid saved widths', () => {
    const result = resolveTablePerspective({
      columns: { order: [], visibility: {}, widths: { title: 5000 } }, filters: {}, sorting: { id: '', desc: false },
    }, { columns: { order: ['title'], visibility: {}, widths: { title: 12 } }, sorting: { id: '', desc: false } },
    [{ id: 'title', required: true, defaultVisible: true, defaultWidth: 140, sortable: true }], () => true)
    expect(result.columns.widths.title).toBe(32)
    expect(result.columns.visibility.title).toBe(true)
    const narrow = resolveTablePerspective({
      columns: { order: ['status'], visibility: { status: true }, widths: { status: 50 } }, filters: {}, sorting: { id: '', desc: false },
    }, defaults, [{ id: 'status', required: false, defaultVisible: false, defaultWidth: 160, minWidth: 100, maxWidth: 400, sortable: true }], () => true)
    expect(narrow.columns.widths.status).toBe(160)
  })
})

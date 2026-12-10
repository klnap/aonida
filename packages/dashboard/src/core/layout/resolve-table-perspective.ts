import type { TablePerspective, TablePerspectives } from '@aonida/runtime/dashboard-contract'

export interface TablePerspectiveColumnCapability {
  readonly id: string
  readonly required: boolean
  readonly defaultVisible: boolean
  readonly defaultWidth: number
  readonly sortable: boolean
  readonly minWidth?: number
  readonly maxWidth?: number
}

export interface TablePerspectiveDefaults {
  readonly columns: TablePerspective['columns']
  readonly sorting: TablePerspective['sorting']
}
export interface ResolvedTablePerspective {
  readonly columns: { readonly order: string[]; readonly visibility: Record<string, boolean>; readonly widths: Record<string, number> }
  readonly filters: Record<string, unknown>
  readonly sorting: { readonly id: string; readonly desc: boolean }
}

export function clampTableColumnWidth(width: number, min = 32, max = 1200): number {
  const lower = Number.isFinite(min) ? Math.min(1200, Math.max(32, min)) : 32
  const upper = Number.isFinite(max) ? Math.max(lower, Math.min(1200, max)) : 1200
  return Number.isFinite(width) ? Math.min(upper, Math.max(lower, width)) : lower
}

/** A personal default wins on a new table mount; the last active view is the fallback. */
export function resolveInitialTablePerspective(preference: TablePerspectives): TablePerspective | undefined {
  return preference.items.find(item => item.id === preference.defaultId) ?? preference.items.find(item => item.id === preference.activeId)
}

/** Reconciles a saved view with today's registered columns and capabilities without changing the saved source. */
export function resolveTablePerspective(
  saved: Pick<TablePerspective, 'columns' | 'filters' | 'sorting'>,
  defaults: TablePerspectiveDefaults,
  columns: readonly TablePerspectiveColumnCapability[],
  supportsFilter: (id: string, value: unknown) => boolean,
): ResolvedTablePerspective {
  const available = new Set(columns.map(column => column.id))
  const defaultOrder = defaults.columns.order.filter(id => available.has(id))
  const requestedOrder = saved.columns.order.filter((id, index, list) => available.has(id) && list.indexOf(id) === index)
  const order = [...requestedOrder, ...defaultOrder.filter(id => !requestedOrder.includes(id)), ...columns.map(column => column.id).filter(id => !requestedOrder.includes(id) && !defaultOrder.includes(id))]
  const visibility = Object.fromEntries(columns.map(column => [column.id,
    column.required || (saved.columns.visibility[column.id] ?? defaults.columns.visibility[column.id] ?? column.defaultVisible)]))
  const widths = Object.fromEntries(columns.map(column => {
    const savedWidth = saved.columns.widths[column.id]
    const fallback = defaults.columns.widths[column.id] ?? column.defaultWidth
    const min = column.minWidth ?? 32
    const max = column.maxWidth ?? 1200
    const defaultWidth = Number.isFinite(fallback) ? clampTableColumnWidth(fallback, min, max) : clampTableColumnWidth(150, min, max)
    return [column.id, typeof savedWidth === 'number' && Number.isFinite(savedWidth) && savedWidth >= min && savedWidth <= max ? savedWidth : defaultWidth]
  }))
  const sorting = !saved.sorting.id ? { id: '', desc: false }
    : columns.some(column => column.id === saved.sorting.id && column.sortable) ? saved.sorting
      : defaults.sorting.id && columns.some(column => column.id === defaults.sorting.id && column.sortable) ? defaults.sorting : { id: '', desc: false }
  const filters = Object.fromEntries(Object.entries(saved.filters).filter(([id, value]) => supportsFilter(id, value)))
  return { columns: { order, visibility, widths }, filters, sorting }
}

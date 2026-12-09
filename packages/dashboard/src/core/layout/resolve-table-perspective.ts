import type { TablePerspective, TablePerspectives } from '@aonida/backend/dashboard-contract'

export interface TablePerspectiveColumnCapability {
  readonly id: string
  readonly required: boolean
  readonly defaultVisible: boolean
  readonly defaultWidth: number
  readonly sortable: boolean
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
    const defaultWidth = Number.isFinite(fallback) ? Math.min(1200, Math.max(32, fallback)) : 150
    return [column.id, typeof savedWidth === 'number' && Number.isFinite(savedWidth) && savedWidth >= 32 && savedWidth <= 1200 ? savedWidth : defaultWidth]
  }))
  const sorting = !saved.sorting.id ? { id: '', desc: false }
    : columns.some(column => column.id === saved.sorting.id && column.sortable) ? saved.sorting
      : defaults.sorting.id && columns.some(column => column.id === defaults.sorting.id && column.sortable) ? defaults.sorting : { id: '', desc: false }
  const filters = Object.fromEntries(Object.entries(saved.filters).filter(([id, value]) => supportsFilter(id, value)))
  return { columns: { order, visibility, widths }, filters, sorting }
}

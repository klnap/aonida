import { useAppForm, useField } from '../models/form-hooks.js'
import { IconButton } from "./ui/button.js"
import { DropdownMenu } from './ui/dropdown-menu.js'
import { Input } from './ui/input.js'
import { Icon } from './ui/icon.js'
import type { DashboardActionIcon } from '../extensions/dashboard-actions.js'
import type { FilterExpression } from 'aonida/contracts/dashboard'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, MouseEvent, ReactNode, Ref } from 'react'
import {
  columnOrderingFeature, columnResizingFeature, columnSizingFeature, columnVisibilityFeature,
  createColumnHelper, flexRender, functionalUpdate, rowPaginationFeature, rowSelectionFeature,
  rowSortingFeature, tableFeatures, useTable,
} from '@tanstack/react-table'
import type { ColumnDef, ColumnSort, PaginationState, RowData } from '@tanstack/react-table'
import type { ColumnSizingState } from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'
import { cn } from 'tailwind-variants/merge'
import { icons } from './icons.js'
import { DataTableFilters } from './data-table-filters.js'
import type { DataTableFilter, DataTableFilteringState } from './data-table-filters.js'
import { TruncatedText } from './truncated-text.js'
import { Button } from './ui/button.js'
import { Checkbox } from './ui/checkbox.js'
import { SearchInput } from './ui/search-input.js'
import { Skeleton } from './ui/skeleton.js'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty.js'
import { ButtonGroup } from './ui/button-group.js'
import { Pagination as PaginationNav, PaginationContent, PaginationItem } from './ui/pagination.js'
import { Table as SemanticTable, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js'
import { Drawer } from './ui/drawer.js'
import { Switch } from './ui/switch.js'
import { Label } from './ui/label.js'
import type { TablePerspective, TablePerspectives } from 'aonida/contracts/dashboard'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { useBootstrap, useDashboardClient } from '../api/dashboard-queries.js'
import { clampTableColumnWidth, resolveInitialTablePerspective, resolveTablePerspective } from '../layouts/resolve-table-perspective.js'
import { useDashboardPrompt } from './dashboard-prompt.js'

const features = tableFeatures({
  columnOrderingFeature, columnResizingFeature, columnSizingFeature, columnVisibilityFeature,
  rowPaginationFeature, rowSelectionFeature, rowSortingFeature,
})
type Features = typeof features
const defaultColumn = {
  enableSorting: false,
  cell: ({ renderValue }: { renderValue(): unknown }) => {
    const text = renderValue()?.toString?.()
    return text ? <TruncatedText text={text} className="block" /> : null
  },
}
export type DataTableRowData = RowData
export type DataTableRowSelectionState = Record<string, boolean>
export type { DataTableFilter, DataTableFilteringState } from './data-table-filters.js'
export type DataTableCommand = {
  label: string
  shortcut: string
  icon?: DashboardActionIcon | undefined
  destructive?: boolean | undefined
  action(selection: DataTableRowSelectionState): void | Promise<void>
}

type DataTableColumnHelper<T extends RowData> = Pick<ReturnType<typeof createColumnHelper<Features, T>>, 'accessor' | 'display'> & {
  select(): ColumnDef<Features, T, unknown>
}

export function createDataTableColumnHelper<T extends RowData>(): DataTableColumnHelper<T> {
  const helper = createColumnHelper<Features, T>()
  return {
    accessor: helper.accessor,
    display: helper.display,
    select: () => helper.display({ id: 'select', size: 48, minSize: 48, maxSize: 48,
      header: ({ table }) => {
        const rows = table.getRowModel().rows.filter(row => row.getCanSelect())
        const selected = rows.filter(row => row.getIsSelected()).length
        return <SelectionBox page disabled={!rows.length} checked={selected > 0 && selected === rows.length}
          mixed={selected > 0 && selected < rows.length} onChange={value => table.toggleAllPageRowsSelected(value)} />
      },
      cell: ({ row }) => <SelectionBox checked={row.getIsSelected()} disabled={!row.getCanSelect()} onChange={value => row.toggleSelected(value)} />,
    }),
  }
}
function SelectionBox({ page, checked, mixed, disabled, onChange }: { page?: boolean; checked: boolean; mixed?: boolean; disabled: boolean; onChange(value: boolean): void }) {
  const { t } = useTranslation('dashboard')
  return <Checkbox data-table-selection="" className={disabled ? "cursor-not-allowed" : "cursor-pointer hover:border-ui-border-interactive hover:ring-3 hover:ring-ui-border-interactive/15"}
    aria-label={t(page ? 'collections.table.selectPage' : 'collections.table.selectRow')}
    checked={checked} indeterminate={mixed ?? false} disabled={disabled} onCheckedChange={value => onChange(value === true)} />
}

export interface DataTableOptions<T extends RowData> {
  data: T[]
  columns: ColumnDef<Features,T,any>[]
  getRowId?: (row: T) => string
  rowCount?: number
  isLoading?: boolean
  autoResetPageIndex?: boolean
  onRowClick?: (event: MouseEvent<HTMLTableRowElement>, row: T) => void
  isRowSelected?: (row: T) => boolean
  filters?: DataTableFilter[]
  commands?: DataTableCommand[]
  rowSelection?: { state: DataTableRowSelectionState; onRowSelectionChange(state: DataTableRowSelectionState): void; enableRowSelection?: boolean | ((row: import('@tanstack/react-table').Row<Features,T>) => boolean) }
  sorting?: { state: ColumnSort | null; onSortingChange(state: ColumnSort | null): void }
  filtering?: { state: DataTableFilteringState; expression?: FilterExpression; onFilteringChange(state: DataTableFilteringState, expression: FilterExpression): void; validate?(state: DataTableFilteringState): string | undefined }
  onPerspectiveColumnsChange?(columns: TablePerspective['columns']): void
  onPerspectiveQueryChange?(filters: DataTableFilteringState, sort: ColumnSort | null, expression: FilterExpression): void
  search?: { state: string; onSearchChange(state: string): void; debounce?: number }
  pagination?: { state: PaginationState; onPaginationChange(state: PaginationState): void }
  columnVisibility?: { state: Record<string, boolean>; onColumnVisibilityChange(state: Record<string, boolean>): void }
  columnOrder?: { state: string[]; onColumnOrderChange(state: string[]): void }
  columnSizing?: { state: ColumnSizingState; onColumnSizingChange(state: ColumnSizingState): void }
  /** Enables personal views for this stable table identity. Column defaults remain in the declared columns/state. */
  perspectives?: { readonly id: string }
}

export function useDataTable<T extends RowData>(options: DataTableOptions<T>) {
  const { data, columns, getRowId, pagination, sorting, rowSelection, columnVisibility, columnOrder, columnSizing, filtering, search } = options
  const columnKey = columns.map((column, index) => column.id ?? `column-${index}`).join('\u001f')
  const sizingKey = options.perspectives?.id ? `${options.perspectives.id}\u001e${columnKey}` : columnKey
  const [localSizing, setLocalSizing] = useState<{ key: string; value: ColumnSizingState }>({ key: sizingKey, value: columnSizing?.state ?? {} })
  const sizing = columnSizing?.state ?? (localSizing.key === sizingKey ? localSizing.value : {})
  const [localVisibility, setLocalVisibility] = useState<{ key: string; value: Record<string, boolean> }>({ key: sizingKey, value: columnVisibility?.state ?? {} })
  const visibility = columnVisibility?.state ?? (localVisibility.key === sizingKey ? localVisibility.value : {})
  const [localOrder, setLocalOrder] = useState<{ key: string; value: string[] }>({ key: sizingKey, value: columnOrder?.state ?? [] })
  const order = columnOrder?.state ?? (localOrder.key === sizingKey ? localOrder.value : [])
  const explicitSort = sorting?.state ? [sorting.state] : []
  const selection = Object.fromEntries(Object.entries(rowSelection?.state ?? {}).filter((entry): entry is [string, true] => entry[1] === true))
  const reset = () => {
    if (options.autoResetPageIndex !== false && pagination?.state.pageIndex) {
      pagination.onPaginationChange({ ...pagination.state, pageIndex: 0 })
    }
  }
  const table = useTable({
    features, data, columns, ...(getRowId ? {getRowId} : {}),
    defaultColumn: { ...defaultColumn, minSize: 32, maxSize: 1200 }, columnResizeMode: 'onChange', enableColumnResizing: Boolean(options.perspectives),
    manualSorting: true, manualPagination: true, autoResetPageIndex: false, enableSorting: Boolean(sorting),
    enableSortingRemoval: false, enableMultiSort: false, enableRowSelection: rowSelection?.enableRowSelection ?? Boolean(rowSelection),
    rowCount: options.rowCount ?? data.length,
    state: { rowSelection: selection, columnVisibility: visibility,
      columnOrder: order, columnSizing: sizing, sorting: explicitSort, ...(pagination ? { pagination: pagination.state } : {}) },
    onRowSelectionChange: next => rowSelection?.onRowSelectionChange(functionalUpdate(next,selection)),
    onColumnVisibilityChange: next => {
      if (columnVisibility) columnVisibility.onColumnVisibilityChange(functionalUpdate(next, columnVisibility.state))
      else setLocalVisibility(previous => ({ key: sizingKey, value: functionalUpdate(next, previous.key === sizingKey ? previous.value : {}) }))
    },
    onColumnOrderChange: next => {
      if (columnOrder) columnOrder.onColumnOrderChange(functionalUpdate(next, columnOrder.state))
      else setLocalOrder(previous => ({ key: sizingKey, value: functionalUpdate(next, previous.key === sizingKey ? previous.value : []) }))
    },
    onColumnSizingChange: next => {
      if (columnSizing) columnSizing.onColumnSizingChange(functionalUpdate(next, columnSizing.state))
      else setLocalSizing(previous => ({ key: sizingKey, value: functionalUpdate(next, previous.key === sizingKey ? previous.value : {}) }))
    },
    onPaginationChange: next => pagination?.onPaginationChange(functionalUpdate(next,pagination.state)),
    onSortingChange: next => {
      const current = functionalUpdate(next,explicitSort)[0] ?? null
      if (sorting) { reset(); sorting.onSortingChange(current) }
    },
  })
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [query, setQuery] = useState(search?.state ?? '')
  const submitSearch = useRef<(value: string) => void>(() => {})
  useLayoutEffect(() => {
    submitSearch.current = value => {
      if (!search) return
      reset()
      search.onSearchChange(value)
    }
  })
  useEffect(() => {
    clearTimeout(timer.current)
    setQuery(search?.state ?? '')
  }, [search?.state])
  useEffect(() => () => clearTimeout(timer.current), [])
  const changeFilters = (state: DataTableFilteringState, expression: FilterExpression) => { reset(); filtering?.onFilteringChange(state, expression) }
  return {
    table, options, query,
    changeSearch(value: string) {
      setQuery(value)
      clearTimeout(timer.current)
      if (!search) return
      if (search.debounce === 0) submitSearch.current(value)
      else timer.current = setTimeout(() => submitSearch.current(value), search.debounce ?? 300)
    },
    getFiltering: () => filtering?.state ?? {},
    changeFilters,
    getFilters: () => options.filters ?? [],
    getCommands: () => options.commands ?? [],
    getRowSelection: () => rowSelection?.state ?? {},
    getAllColumns: table.getAllColumns,
    getColumnOrder: () => order,
    setColumnVisibility: table.setColumnVisibility,
    setColumnOrder: table.setColumnOrder,
    setColumnSizing: table.setColumnSizing,
    getSorting: () => sorting?.state ?? null,
    setFiltering: (state: DataTableFilteringState, expression: FilterExpression = []) => changeFilters(state, expression),
    setSorting: (state: ColumnSort | null) => { if (sorting) { reset(); sorting.onSortingChange(state) } },
  }
}
export type UseDataTableReturn<T extends RowData> = ReturnType<typeof useDataTable<T>>
// The provider erases the row type for rendering; data and callbacks always originate from the same instance.
const TableContext = createContext<UseDataTableReturn<any> | null>(null)
function useInstance() {
  const instance = useContext(TableContext)
  if (!instance) throw new Error('DataTable controls require a DataTable provider.')
  return instance
}
function Root<T extends RowData>({ instance, children, className }: { instance: UseDataTableReturn<T>; children: ReactNode; className?: string }) {
  return <TableContext.Provider value={instance as unknown as UseDataTableReturn<any>}>{className ? <div className={className}>{children}</div> : children}</TableContext.Provider>
}
function Perspectives({ className }: { className?: string }) {
  const instance = useInstance()
  const bootstrap = useBootstrap().data
  const tableId = instance.options.perspectives?.id
  if (!tableId) return null
  const actor = bootstrap?.workspaceIdentity ?? bootstrap?.authentication?.account?.email ?? bootstrap?.recoveryIdentity ?? 'signed-out'
  const schema = instance.getAllColumns().map(column => column.id).join('\u001f')
  return <PerspectivesControl key={`${tableId}:${actor}:${schema}`} tableId={tableId} {...(className ? { className } : {})} />
}
function PerspectivesControl({ tableId, className }: { tableId: string; className?: string }) {
  const { t } = useTranslation('dashboard')
  const instance = useInstance()
  const client = useDashboardClient()
  const ask = useDashboardPrompt()
  const [stored, setStored] = useState<TablePerspectives>({ version: 1, items: [] })
  const [revision, setRevision] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [saveError, setSaveError] = useState<'failed' | 'conflict' | false>(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const perspectiveForm = useAppForm({ defaultValues: { name: '' } })
  const nameField = useField({ form: perspectiveForm, name: 'name' })
  const name = nameField.state.value
  const [draftColumns, setDraftColumns] = useState<{ order: string[]; visibility: Record<string, boolean>; widths: Record<string, number> }>()
  const [dragged, setDragged] = useState<string>()
  const [dropTarget, setDropTarget] = useState<string>()
  const columns = instance.getAllColumns().filter(column => column.id !== 'select' && column.id !== 'manual-order' && column.id !== '$actions' && hasStableDataTableColumnId(column.columnDef))
  const columnIds = columns.map(column => column.id)
  const currentColumns = () => { const order = instance.getColumnOrder().filter(id => columnIds.includes(id)); return ({ order: [...order, ...columnIds.filter(id => !order.includes(id))], visibility: Object.fromEntries(columns.map(column => [column.id, column.getIsVisible()])), widths: Object.fromEntries(columns.map(column => [column.id, column.getSize()])) }) }
  const savedFilters = () => Object.fromEntries(Object.entries(instance.getFiltering()).filter(([id, value]) => {
    const filter = instance.getFilters().find(entry => entry.id === id)
    if (!filter || !isSupportedFilterValue(filter, value) || value === null || value === undefined || value === '') return false
    if (Array.isArray(value)) return value.length > 0
    if (typeof value === 'object') return Object.keys(value).length > 0
    return true
  }))
  const current = () => ({ columns: currentColumns(), filters: savedFilters(), ...(instance.options.filtering?.expression?.length ? { filterExpression: instance.options.filtering.expression } : {}), sorting: instance.getSorting() ?? { id: '', desc: false } })
  const developerDefaults = useRef(current())
  const beforeEdit = useRef<ReturnType<typeof current> | undefined>(undefined)
  const beforeStored = useRef<TablePerspectives | undefined>(undefined)
  const normalize = (value: Pick<TablePerspective, 'columns' | 'filters' | 'sorting' | 'filterExpression'>) => {
    const resolved = resolveTablePerspective(value, developerDefaults.current, columns.map(column => ({
      id: column.id,
      required: column.columnDef.enableHiding === false,
      defaultVisible: developerDefaults.current.columns.visibility[column.id] ?? true,
      defaultWidth: developerDefaults.current.columns.widths[column.id] ?? column.columnDef.size ?? column.getSize(),
      minWidth: columnWidthBounds(column)[0],
      maxWidth: columnWidthBounds(column)[1],
      sortable: column.getCanSort(),
    })), (id, filterValue) => {
      const filter = instance.getFilters().find(entry => entry.id === id)
      return filter !== undefined && isSupportedFilterValue(filter, filterValue)
    })
    const expression = value.filterExpression
    return { ...resolved, ...(expression?.length && expression.every(condition => {
      const field = instance.getFilters().find(entry => entry.id === condition.field && !entry.appliedOnly)
      return field !== undefined && (field.validateCondition?.(condition) ?? field.operators?.includes(condition.operator) ?? field.operator === condition.operator)
    }) ? { filterExpression: expression } : {}) }
  }
  const apply = (value: Pick<TablePerspective, 'columns' | 'filters' | 'sorting' | 'filterExpression'>) => {
    const normalized = normalize(value)
    if (instance.options.onPerspectiveColumnsChange) instance.options.onPerspectiveColumnsChange(normalized.columns)
    else {
      instance.setColumnOrder(normalized.columns.order)
      instance.setColumnVisibility(normalized.columns.visibility)
    }
    instance.setColumnSizing(normalized.columns.widths)
    const sort = normalized.sorting.id ? normalized.sorting : null
    if (instance.options.onPerspectiveQueryChange) {
      instance.options.onPerspectiveQueryChange(normalized.filters, sort, normalized.filterExpression ?? [])
    } else {
      instance.setFiltering(normalized.filters, normalized.filterExpression ?? [])
      instance.setSorting(sort)
    }
  }
  useEffect(() => {
    if (!draftColumns) return
    const resolved = normalize({ columns: draftColumns, filters: {}, sorting: { id: '', desc: false } })
    if (instance.options.onPerspectiveColumnsChange) instance.options.onPerspectiveColumnsChange(resolved.columns)
    else {
      instance.setColumnOrder(resolved.columns.order)
      instance.setColumnVisibility(resolved.columns.visibility)
    }
    instance.setColumnSizing(resolved.columns.widths)
  // The drawer previews only table presentation; filters and sorting stay owned by the existing controls.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftColumns])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError(false)
    // Skip a mount discarded in this turn before it starts an authenticated request.
    queueMicrotask(async () => {
      if (controller.signal.aborted) return
      try {
        const value = await client.getTablePerspectives(tableId, controller.signal)
        if (controller.signal.aborted) return
        setStored(value.preference.defaultId ? { ...value.preference, activeId: value.preference.defaultId } : value.preference)
        setRevision(value.revision)
      } catch {
        if (!controller.signal.aborted) setLoadError(true)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    })
    return () => controller.abort()
  }, [client, tableId])
  useEffect(() => {
    if (loading) return
    const selected = resolveInitialTablePerspective(stored)
    if (selected) apply(selected)
  // The stored default is applied once when this stable table is opened.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, tableId])
  const persist = async (value: TablePerspectives) => {
    if (savingRef.current) return false
    savingRef.current = true
    setSaving(true)
    try { const saved = await client.saveTablePerspectives(tableId, value, revision); setStored(saved.preference); setRevision(saved.revision); setSaveError(false); return true }
    catch (error) { setSaveError(error instanceof DashboardRequestError && error.status === 409 ? 'conflict' : 'failed'); return false }
    finally { savingRef.current = false; setSaving(false) }
  }
  const persistImmediate = async (value: TablePerspectives) => {
    if (!await persist(value)) return false
    beforeStored.current = value
    return true
  }
  const begin = () => { beforeEdit.current = current(); beforeStored.current = stored; setDraftColumns(currentColumns()); setSearch(''); nameField.handleChange(stored.items.find(item => item.id === stored.activeId)?.name ?? ''); setOpen(true) }
  const finishEdit = () => {
    beforeEdit.current = undefined
    beforeStored.current = undefined
    setOpen(false)
    setDraftColumns(undefined)
    setDragged(undefined)
    setDropTarget(undefined)
  }
  const cancelEdit = () => {
    if (savingRef.current) return
    if (beforeEdit.current) apply(beforeEdit.current)
    if (beforeStored.current) setStored(beforeStored.current)
    finishEdit()
  }
  const updateOrder = (order: string[]) => { if (!draftColumns) return; setDraftColumns({ ...draftColumns, order }) }
  const move = (id: string, offset: -1 | 1) => {
    if (!draftColumns) return
    const from = draftColumns.order.indexOf(id), to = from + offset
    if (from < 0 || to < 0 || to >= draftColumns.order.length) return
    const order = [...draftColumns.order]; [order[from], order[to]] = [order[to]!, order[from]!]; updateOrder(order)
  }
  const isDraftVisible = (column: typeof columns[number]) => column.columnDef.enableHiding === false || (draftColumns?.visibility[column.id] ?? developerDefaults.current.columns.visibility[column.id] ?? true)
  const visible = columns.filter(isDraftVisible)
  const hidden = columns.filter(column => !isDraftVisible(column))
  const inOrder = (items: typeof columns) => draftColumns
    ? [...items].sort((a, b) => draftColumns.order.indexOf(a.id) - draftColumns.order.indexOf(b.id))
    : items
  const visibleMatches = inOrder(visible).filter(column => column.id.toLowerCase().includes(search.toLowerCase()) || (typeof column.columnDef.header === 'string' ? column.columnDef.header : '').toLowerCase().includes(search.toLowerCase()))
  const hiddenMatches = inOrder(hidden).filter(column => column.id.toLowerCase().includes(search.toLowerCase()) || (typeof column.columnDef.header === 'string' ? column.columnDef.header : '').toLowerCase().includes(search.toLowerCase()))
  const activeItem = stored.items.find(entry => entry.id === stored.activeId)
  const savedBaseline = activeItem ? normalize(activeItem) : beforeEdit.current
  const hasUnsavedChanges = Boolean(draftColumns && ((savedBaseline && JSON.stringify(current()) !== JSON.stringify(savedBaseline)) || name.trim() !== (activeItem?.name ?? '')))
  const save = async () => {
    if (!draftColumns) return
    const filters = savedFilters()
    const sorting = instance.getSorting() ?? { id: '', desc: false }
    const existing = stored.items.find(item => item.id === stored.activeId)
    const id = existing?.id ?? crypto.randomUUID()
    const item: TablePerspective = { ...current(), id, name: name.trim() || existing?.name || 'My perspective', columns: draftColumns, filters, sorting }
    const next = { version: 1 as const, items: [...stored.items.filter(entry => entry.id !== id), item], activeId: id, ...(stored.defaultId ? { defaultId: stored.defaultId } : {}) }
    if (!await persist(next)) return
    finishEdit()
  }
  const applyAndSelect = async (item: TablePerspective) => {
    if (hasUnsavedChanges && !await ask(t => ({ title: t('collections.perspectives.switchTitle'), description: t('collections.perspectives.switchDescription'), confirmText: t('collections.perspectives.switchConfirm'), cancelText: t('collections.perspectives.cancel') }))) return
    apply(item)
    const next = { ...stored, activeId: item.id }
    const resolved = normalize(item)
    setDraftColumns({ ...resolved.columns, order: [...resolved.columns.order], visibility: { ...resolved.columns.visibility }, widths: { ...resolved.columns.widths } })
    nameField.handleChange(item.name)
    if (stored.activeId === item.id) {
      beforeEdit.current = normalize(item)
      return
    }
    if (await persistImmediate(next)) {
      beforeEdit.current = normalize(item)
      beforeStored.current = next
    }
  }
  const duplicate = async (item: TablePerspective) => {
    if (hasUnsavedChanges && !await ask(t => ({ title: t('collections.perspectives.switchTitle'), description: t('collections.perspectives.switchDescription'), confirmText: t('collections.perspectives.switchConfirm'), cancelText: t('collections.perspectives.cancel') }))) return
    const copy = { ...item, ...normalize(item), id: crypto.randomUUID(), name: `${item.name.slice(0, 74)} copy` }
    const next = { ...stored, items: [...stored.items, copy], activeId: copy.id }
    if (!await persistImmediate(next)) return
    apply(copy)
    setStored(next)
    setDraftColumns({ ...copy.columns, order: [...copy.columns.order], visibility: { ...copy.columns.visibility }, widths: { ...copy.columns.widths } })
    nameField.handleChange(copy.name)
    beforeEdit.current = normalize(copy)
  }
  return <>
    <Button type="button" size="sm" variant="secondary" disabled={loading || saving} {...(className ? { className } : {})} onClick={begin}>{t('collections.perspectives.title')}</Button>
    <Drawer open={open} onOpenChange={next => { if (!next) cancelEdit() }}>
      <Drawer.Content>
        <Drawer.Header><Drawer.Title>{t('collections.perspectives.title')}</Drawer.Title><Drawer.Description>{t('collections.perspectives.description')}</Drawer.Description></Drawer.Header>
        <Drawer.Body className="min-h-0 grid content-start gap-6">
          {hasUnsavedChanges && <p role="status" className="text-sm text-ui-fg-subtle">{t('collections.perspectives.unsavedChanges')}</p>}
          <section className="grid gap-2"><div className="flex items-center justify-between"><h3 className="font-medium">{t('collections.perspectives.saved')}</h3><Button type="button" size="sm" variant="secondary" disabled={loading || loadError || saving} onClick={() => { const { activeId: _activeId, ...withoutActive } = stored; setStored(withoutActive); setDraftColumns(currentColumns()); nameField.handleChange('') }}>{t('collections.perspectives.new')}</Button></div>
            {loadError ? <p role="alert" className="text-sm text-ui-fg-error">{t('collections.perspectives.loadError')}</p> : loading ? <p className="text-sm text-ui-fg-subtle">{t('common.status.loading')}</p> : stored.items.map(item => <div key={item.id} className="flex items-center gap-2 rounded-md border p-2"><Button type="button" variant="ghost" disabled={saving} className="min-w-0 flex-1 justify-start truncate" onClick={() => void applyAndSelect(item)}>{item.name}{stored.activeId === item.id ? ` · ${t('collections.perspectives.active')}` : ''}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => { const { defaultId: _defaultId, ...withoutDefault } = stored; void persistImmediate(stored.defaultId === item.id ? withoutDefault : { ...stored, defaultId: item.id }) }}>{stored.defaultId === item.id ? t('collections.perspectives.clearDefault') : t('collections.perspectives.setDefault')}</Button>
                <DropdownMenu><DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="ghost" disabled={saving} aria-label={t('collections.perspectives.actions', { name: item.name })}>⋯</Button></DropdownMenu.Trigger><DropdownMenu.Content>
                <DropdownMenu.Item disabled={saving} onSelect={() => { void applyAndSelect(item) }}>{t('collections.perspectives.edit')}</DropdownMenu.Item>
                <DropdownMenu.Item disabled={saving} onSelect={() => { void duplicate(item) }}>{t('collections.perspectives.duplicate')}</DropdownMenu.Item>
                <DropdownMenu.Item disabled={saving} onSelect={() => void (async () => {
                  if (!await ask(t => ({ title: t('collections.perspectives.deleteTitle', { name: item.name }), description: t('collections.perspectives.deleteDescription'), confirmText: t('collections.perspectives.delete'), cancelText: t('collections.perspectives.cancel'), variant: 'danger' }))) return
                  const remaining = stored.items.filter(entry => entry.id !== item.id)
                  const next = { version: 1 as const, items: remaining, ...(stored.activeId === item.id ? {} : stored.activeId ? { activeId: stored.activeId } : {}), ...(stored.defaultId === item.id ? {} : stored.defaultId ? { defaultId: stored.defaultId } : {}) }
                  if (await persist(next)) {
                    beforeStored.current = next
                    if (stored.activeId === item.id) { apply(developerDefaults.current); beforeEdit.current = developerDefaults.current }
                  }
                })()}>{t('collections.perspectives.delete')}</DropdownMenu.Item>
              </DropdownMenu.Content></DropdownMenu></div>)}
          </section>
          {draftColumns && <section className="grid gap-3"><div className="flex items-center justify-between"><h3 className="font-medium">{t('collections.perspectives.columns')}</h3><span className="text-sm text-ui-fg-subtle">{t('collections.perspectives.visibleCount', { count: visible.length })}</span></div>
            <Input type="search" aria-label={t('collections.perspectives.search')} placeholder={t('collections.perspectives.search')} value={search} onChange={event => setSearch(event.currentTarget.value)} />
            <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setDraftColumns({ ...draftColumns, visibility: Object.fromEntries(columns.map(column => [column.id, true])) })}>{t('collections.perspectives.showAll')}</Button><Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setDraftColumns({ ...draftColumns, visibility: Object.fromEntries(columns.map(column => [column.id, column.columnDef.enableHiding === false])) })}>{t('collections.perspectives.hideAll')}</Button><Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => { const defaults = developerDefaults.current; setDraftColumns(defaults.columns); apply(defaults) }}>{t('collections.perspectives.reset')}</Button></div>
            {[['visible', visibleMatches], ['hidden', hiddenMatches]].map(([section, entries]) => <div key={String(section)} className="grid gap-1"><h4 className="text-xs font-medium uppercase text-ui-fg-subtle">{t(`collections.perspectives.${section}`)}</h4>{(entries as typeof columns).map(column => <div key={column.id} draggable={!saving} onDragStart={event => { if (saving) { event.preventDefault(); return }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', column.id); setDragged(column.id) }} onDragEnd={() => { setDragged(undefined); setDropTarget(undefined) }} onDragOver={event => { event.preventDefault(); if (dropTarget !== column.id) setDropTarget(column.id) }} onDrop={() => { if (saving || !dragged || dragged === column.id) return; const order = draftColumns.order.filter(id => id !== dragged); order.splice(Math.max(0, order.indexOf(column.id)), 0, dragged); updateOrder(order); setDragged(undefined); setDropTarget(undefined) }} className="flex items-center gap-2 rounded-md border px-2 py-2 data-[drop-target=true]:border-ui-button-inverted data-[drop-target=true]:ring-2" data-drop-target={dropTarget === column.id}><span aria-hidden="true" className="cursor-grab">⠿</span><span className="min-w-0 flex-1 truncate">{String(column.columnDef.header ?? column.id)}</span><IconButton type="button" size="small" variant="ghost" disabled={saving || draftColumns.order.indexOf(column.id) === 0} aria-label={t('collections.perspectives.moveUp', { column: String(column.columnDef.header ?? column.id) })} onClick={() => move(column.id, -1)}>↑</IconButton><IconButton type="button" size="small" variant="ghost" disabled={saving || draftColumns.order.indexOf(column.id) === draftColumns.order.length - 1} aria-label={t('collections.perspectives.moveDown', { column: String(column.columnDef.header ?? column.id) })} onClick={() => move(column.id, 1)}>↓</IconButton><Label className="sr-only" htmlFor={`perspective-${tableId}-${column.id}`}>{String(column.columnDef.header ?? column.id)}</Label><Switch id={`perspective-${tableId}-${column.id}`} checked={isDraftVisible(column)} disabled={saving || column.columnDef.enableHiding === false} onCheckedChange={checked => setDraftColumns({ ...draftColumns, visibility: { ...draftColumns.visibility, [column.id]: checked } })} /><Input aria-label={t('collections.perspectives.width', { column: String(column.columnDef.header ?? column.id) })} type="number" min={columnWidthBounds(column)[0]} max={columnWidthBounds(column)[1]} disabled={saving} className="w-20" value={draftColumns.widths[column.id] ?? developerDefaults.current.columns.widths[column.id] ?? column.getSize()} onChange={event => setDraftColumns({ ...draftColumns, widths: { ...draftColumns.widths, [column.id]: event.currentTarget.value === '' ? Number.NaN : Number(event.currentTarget.value) } })} /></div>)}</div>)}
          </section>}
          {saveError && <p role="alert" className="text-sm text-ui-fg-error">{t(saveError === 'conflict' ? 'collections.perspectives.conflictError' : 'collections.perspectives.saveError')}</p>}
          <Input aria-label={t('collections.perspectives.name')} placeholder={t('collections.perspectives.namePlaceholder')} maxLength={80} required={!stored.activeId} disabled={saving} value={name} onChange={event => nameField.handleChange(event.currentTarget.value)} />
        </Drawer.Body>
        <Drawer.Footer><Button type="button" variant="ghost" disabled={saving} onClick={() => { setDraftColumns(developerDefaults.current.columns); apply(developerDefaults.current) }}>{t('collections.perspectives.reset')}</Button><Button type="button" variant="secondary" disabled={saving} onClick={cancelEdit}>{t('collections.perspectives.cancel')}</Button><Button type="button" loading={saving} disabled={loadError || loading || saving || !hasUnsavedChanges || !columns.every(column => { const width = draftColumns?.widths[column.id] ?? column.getSize(); const [min, max] = columnWidthBounds(column); return Number.isFinite(width) && width >= min && width <= max }) || !stored.activeId && !name.trim()} onClick={() => void save()}>{t('collections.perspectives.save')}</Button></Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  </>
}
function isSupportedFilterValue(filter: DataTableFilter, value: unknown): boolean {
  if ('options' in filter && filter.type === 'multiselect') return Array.isArray(value) && value.every(item => typeof item === 'string' && filter.options.some(option => option.value === item))
  if ('options' in filter) return typeof value === 'string' && filter.options.some(option => option.value === value)
  if (filter.type === 'number') {
    if (typeof value === 'number') return Number.isFinite(value)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const entries = Object.entries(value)
    return entries.length === 1 && ['$eq', '$lt', '$lte', '$gt', '$gte'].includes(entries[0]![0]) && typeof entries[0]![1] === 'number' && Number.isFinite(entries[0]![1])
  }
  return typeof value === 'string'
}
function hasStableDataTableColumnId(column: ColumnDef<Features, any, any>): boolean {
  return typeof column.id === 'string' && column.id.length > 0 || 'accessorKey' in column && typeof column.accessorKey === 'string' && column.accessorKey.length > 0
}
function columnWidthBounds(column: { columnDef: { minSize?: number; maxSize?: number } }): [number, number] {
  const min = clampTableColumnWidth(column.columnDef.minSize ?? 32)
  return [min, Math.max(min, Math.min(1200, column.columnDef.maxSize ?? 1200))]
}
function Search({ compact = true, ...props }: Pick<ComponentProps<typeof SearchInput>, 'aria-label'> & { compact?: boolean }) {
  const instance = useInstance()
  return <SearchInput {...props} className={compact ? 'h-8 [&>input]:py-1 [&>input]:ps-1' : undefined}
    value={instance.query} onChange={event => instance.changeSearch(event.target.value)} />
}
function Thumbnail({ src, alt = '', fallback = <Icon icon={icons.content.image} /> }: { src?: string | undefined; alt?: string; fallback?: ReactNode }) {
  const [failedSource, setFailedSource] = useState<string>()
  return <span className="inline-grid size-8 shrink-0 place-items-center overflow-hidden rounded-sm bg-ui-bg-subtle align-middle text-ui-fg-subtle">
    {src && failedSource !== src
      ? <img src={src} alt={alt} loading="lazy" decoding="async" width={32} height={32}
        className="size-full object-cover" onError={() => setFailedSource(src)} />
      : <span aria-hidden="true" className="[&_svg]:size-4">{fallback}</span>}
  </span>
}
type EmptyTable = { heading: ReactNode; description?: ReactNode }
function Table({ emptyState, appearance = 'table', contextRowId }: {
  emptyState?: { empty: EmptyTable; filtered: EmptyTable }; appearance?: 'table' | 'grid'; contextRowId?: string | undefined
}) {
  const { t } = useTranslation('dashboard')
  const { table, options, query, getFiltering, setColumnSizing } = useInstance()
  const rows = table.getRowModel().rows
  const empty = query || (Object.keys(getFiltering()).length || options.filtering?.expression?.length) ? emptyState?.filtered : emptyState?.empty
  const columnCount = Math.max(1,table.getVisibleLeafColumns().length)
  const grid = appearance === 'grid'
  const selectionSpacing = '[&_[role=checkbox]]:align-middle [&:has([role=checkbox])]:pe-2'
  const anchor = useRef<{ id: string; base?: DataTableRowSelectionState } | null>(null)
  const selection = options.rowSelection
  const selectable = selection ? rows.filter(row => row.getCanSelect()) : []
  const pageIds = JSON.stringify(rows.map(row => row.id))
  useEffect(() => { anchor.current = null }, [pageIds])
  const selectRange = (from: string, to: string) => {
    if (!selection) return
    const previous = anchor.current
    const start = previous && selection.state[previous.id] && selectable.some(row => row.id === previous.id)
      ? previous : { id: from }
    const first = selectable.findIndex(row => row.id === start.id)
    const last = selectable.findIndex(row => row.id === to)
    if (first < 0 || last < 0) return
    const base = start.base ?? selection.state
    anchor.current = { id: start.id, base }
    const next = { ...base }
    for (const row of selectable.slice(Math.min(first, last), Math.max(first, last) + 1)) next[row.id] = true
    selection.onRowSelectionChange(next)
  }
  const selectionKeys: ComponentProps<'table'>['onKeyDown'] = event => {
    const target = event.target
    if (!selection || !selectable.length || event.defaultPrevented || event.altKey || !(target instanceof HTMLElement)
      || !target.matches('tr[data-table-row-id], [data-table-selection]') || target.closest('table') !== event.currentTarget) return
    const modified = event.ctrlKey || event.metaKey
    if (modified && !event.shiftKey && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      anchor.current = null
      table.toggleAllPageRowsSelected(true)
      return
    }
    const id = target.closest('tr')?.dataset.tableRowId
    const index = selectable.findIndex(row => row.id === id)
    if (index < 0 || id === undefined) return
    if (event.key === ' ') {
      event.preventDefault()
      if (event.repeat) return
      if (event.shiftKey) selectRange(id, id)
      else {
        anchor.current = { id }
        selectable[index]?.toggleSelected()
      }
      return
    }
    if ((modified && !event.shiftKey) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const next = selectable[index + (event.key === 'ArrowDown' ? 1 : -1)]
    if (!next) return
    const row = event.currentTarget.tBodies[0]?.rows[rows.indexOf(next)]
    const focus = target.matches('tr') ? row : row?.querySelector<HTMLElement>('[data-table-selection]')
    focus?.focus()
    if (event.shiftKey) selectRange(id, next.id)
    else anchor.current = null
  }
  const rowControl = 'button, a, input, select, textarea, [contenteditable], [role="checkbox"], [data-table-row-control]'
  const preventTextSelection: ComponentProps<'table'>['onMouseDownCapture'] = event => {
    if (!selection || event.button !== 0 || !(event.shiftKey || event.ctrlKey || event.metaKey)) return
    const target = event.target
    if (!(target instanceof Element) || target.closest('table') !== event.currentTarget) return
    const box = target.closest<HTMLElement>('[data-table-selection]')
    const row = target.closest<HTMLTableRowElement>('tr[data-table-row-id]')
    if (!box && (!row || !options.onRowClick || target.closest(rowControl))) return
    // Shift extends the browser text selection on mousedown, before the row click.
    event.preventDefault()
    if (row && selectable.some(item => item.id === row.dataset.tableRowId)) (box ?? row).focus({ preventScroll: true })
  }
  return <SemanticTable onKeyDown={selectionKeys} onMouseDownCapture={preventTextSelection} onClickCapture={event => {
    if (!selection || !(event.target instanceof Element)) return
    const box = event.target.closest('[data-table-selection]')
    if (!box || box.closest('table') !== event.currentTarget) return
    const id = box.closest('tr')?.dataset.tableRowId
    if (id && event.shiftKey && selectable.some(row => row.id === id)) {
      event.preventDefault()
      event.stopPropagation()
      selectRange(id, id)
    } else anchor.current = id ? { id } : null
  }} appearance={appearance} containerProps={{ className: rows.length ? undefined : '@container' }}>
    <TableHeader className="sticky z-10">
      {table.getHeaderGroups().map(group => <TableRow key={group.id} className="border-ui-border-base">
        {group.headers.map(header => {
          const sorted = header.column.getIsSorted()
          const label = flexRender(header.column.columnDef.header,header.getContext())
          const columnLabel = typeof label === 'string' ? label : header.column.id
          return <TableHead key={header.id} colSpan={header.colSpan}
            className={cn('group relative', grid ? 'h-12 px-4 [&:has([role=checkbox])]:pr-4 [&_[role=checkbox]]:align-middle' : selectionSpacing)}
            style={{ minWidth: header.column.columnDef.minSize, width: header.column.getSize() }}
            aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
            {header.column.getCanSort() ? <button type="button"
              onClick={event => header.column.toggleSorting(sorted === 'asc', event.shiftKey && header.column.getCanMultiSort())}
              title={`${columnLabel} — ${sorted === 'asc' ? t('collections.table.descending') : t('collections.table.ascending')}`}
              className="group/sort inline-flex max-w-full cursor-pointer items-center gap-1 align-middle after:absolute after:inset-0 focus-visible:outline-ui-border-interactive">
              <span className="min-w-0 truncate">{label}</span>
              <Icon icon={sorted === 'desc' ? icons.control.triangleDown : icons.control.triangleUp}
                className={sorted ? undefined : 'opacity-0 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100'} />
            </button> : label}
            {header.column.getCanResize() && <div role="separator" aria-orientation="vertical" tabIndex={0}
              aria-label={t('collections.columns.resize', { column: String(header.column.columnDef.header ?? header.column.id) })}
              aria-valuenow={Math.round(header.column.getSize())} aria-valuemin={columnWidthBounds(header.column)[0]}
              aria-valuemax={columnWidthBounds(header.column)[1]} data-resizing={header.column.getIsResizing()}
              className="absolute inset-y-0 end-0 z-10 w-2 touch-none cursor-col-resize bg-transparent transition-colors hover:bg-ui-button-inverted/60 focus-visible:bg-ui-button-inverted data-[resizing=true]:bg-ui-button-inverted"
              onMouseDown={event => header.getResizeHandler()(event)} onTouchStart={event => header.getResizeHandler()(event)}
              onKeyDown={event => {
                const column = header.column
                const step = event.shiftKey ? 24 : 8
                const current = column.getSize()
                const [min, max] = columnWidthBounds(column)
                const next = event.key === 'ArrowLeft' ? current - step : event.key === 'ArrowRight' ? current + step
                  : event.key === 'Home' ? min : event.key === 'End' ? max : undefined
                if (next === undefined) return
                event.preventDefault()
                setColumnSizing(previous => ({ ...previous, [column.id]: clampTableColumnWidth(next, min, max) }))
              }} />}
          </TableHead>
        })}
      </TableRow>)}
    </TableHeader>
    <TableBody>{rows.length ? rows.map(row => <TableRow key={row.id} className={cn(grid && 'h-[3.25rem] border-ui-border-base', options.onRowClick && 'cursor-pointer')}
      data-table-row-id={row.id}
      data-state={(options.isRowSelected?.(row.original) ?? row.getIsSelected()) ? 'selected' : undefined}
      data-context-active={row.id === contextRowId ? '' : undefined}
      tabIndex={options.onRowClick ? 0 : undefined}
      onKeyDown={options.onRowClick ? event => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && (event.key !== ' ' || selection))) return
        event.preventDefault()
        event.currentTarget.click()
      } : undefined}
      onClick={options.onRowClick ? event => {
        if (event.defaultPrevented || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
        if (event.target instanceof Element && event.target.closest(rowControl)) return
        if (selection && (event.shiftKey || event.ctrlKey || event.metaKey)) {
          if (!row.getCanSelect()) return
          if (event.shiftKey) selectRange(row.id, row.id)
          else {
            anchor.current = { id: row.id }
            row.toggleSelected()
          }
          return
        }
        options.onRowClick?.(event,row.original)
      } : undefined}>
      {row.getVisibleCells().map(cell => <TableCell key={cell.id} style={options.perspectives ? { width: cell.column.getSize() } : undefined} className={grid ? 'px-4 [&:has([role=checkbox])]:pr-4 [&_[role=checkbox]]:align-middle' : selectionSpacing}>{flexRender(cell.column.columnDef.cell,cell.getContext())}</TableCell>)}
    </TableRow>) : <TableRow data-table-empty="" className="bg-ui-bg-base hover:bg-ui-bg-base"><TableCell colSpan={columnCount} className="p-0 text-ui-fg-subtle first:ps-0">
      {options.isLoading ? <div className="sticky start-0 w-[100cqi] px-4 py-8"><Skeleton className="mx-auto h-4 w-32" /></div> :
        <Empty className="sticky start-0 min-h-32 w-[100cqi] gap-2 rounded-none border-0 p-6 whitespace-normal wrap-anywhere">
          <EmptyHeader>
            <EmptyTitle className="text-[length:inherit] tracking-normal">{empty?.heading ?? t('collections.table.noMatches')}</EmptyTitle>
            {empty?.description && <EmptyDescription className="text-[length:inherit]">{empty.description}</EmptyDescription>}
          </EmptyHeader>
        </Empty>}
    </TableCell></TableRow>}</TableBody>
  </SemanticTable>
}
function PaginationFooter({ results, pages, prev, next, canPrevious, canNext, onPrevious, onNext }: {
  results: string; pages: string; prev: string; next: string
  canPrevious: boolean; canNext: boolean; onPrevious(): void; onNext(): void
}) {
  const buttonClass = 'h-7 px-2 py-0 txt-compact-small-plus text-ui-fg-base focus-visible:bg-ui-bg-base disabled:bg-transparent! disabled:border-transparent!'
  return <div className="flex w-full flex-wrap items-center justify-between gap-y-1 border-t border-ui-border-base bg-ui-bg-subtle py-1 txt-compact-small-plus text-ui-fg-subtle tabular-nums">
    <span className="py-1">{results}</span>
    <PaginationNav className="mx-0 w-auto justify-end"><PaginationContent className="flex-wrap gap-x-2 gap-y-1">
      <PaginationItem><span className="inline-block px-2 py-1">{pages}</span></PaginationItem>
      <PaginationItem className="flex items-center gap-x-2">
        <Button type="button" variant="ghost" size="sm" className={buttonClass} disabled={!canPrevious} onClick={onPrevious}><Icon icon={icons.control.left} />{prev}</Button>
        <Button type="button" variant="ghost" size="sm" className={buttonClass} disabled={!canNext} onClick={onNext}><Icon icon={icons.control.right} />{next}</Button>
      </PaginationItem>
    </PaginationContent></PaginationNav>
  </div>
}
function Pagination({ translations, appearance = 'table' }: { translations: { of: string; results: string; pages: string; prev: string; next: string }; appearance?: 'table' | 'grid' }) {
  const { table, options } = useInstance()
  const state = options.pagination?.state
  if (!state) return null
  const total = table.getRowCount()
  const results = `${total ? state.pageIndex * state.pageSize + 1 : 0}–${Math.min(total,(state.pageIndex + 1) * state.pageSize)} ${translations.of} ${total} ${translations.results}`
  const pages = `${state.pageIndex + 1} ${translations.of} ${Math.max(1,table.getPageCount())} ${translations.pages}`
  if (appearance === 'table') return <PaginationFooter results={results} pages={pages} prev={translations.prev} next={translations.next}
    canPrevious={table.getCanPreviousPage()} canNext={table.getCanNextPage()} onPrevious={() => table.previousPage()} onNext={() => table.nextPage()} />
  return <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-ui-border-base px-4 py-4 txt-compact-small-plus sm:px-6 text-ui-fg-subtle tabular-nums">
    <span>{results}</span>
    <PaginationNav className="mx-0 w-auto justify-end">
      <PaginationContent className="gap-3">
        <PaginationItem><span>{pages}</span></PaginationItem>
        <PaginationItem><ButtonGroup>
          <Button type="button" variant="secondary" size="sm" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}><Icon icon={icons.control.left} />{translations.prev}</Button>
          <Button type="button" variant="secondary" size="sm" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}><Icon icon={icons.control.right} />{translations.next}</Button>
        </ButtonGroup></PaginationItem>
      </PaginationContent>
    </PaginationNav>
  </div>
}
function Filters({ triggerRef }: { triggerRef?: Ref<HTMLButtonElement> | undefined }) {
  const { options, getFiltering, changeFilters } = useInstance()
  if (!options.filters?.length || !options.filtering) return null
  return <DataTableFilters fields={options.filters} applied={getFiltering()} expression={options.filtering.expression} onApply={changeFilters}
    {...(options.filtering.validate ? { validate: options.filtering.validate } : {})} triggerRef={triggerRef} />
}

export const DataTable = Object.assign(Root,{ Search, Thumbnail, Table, Filters, Pagination, PaginationFooter, Perspectives })

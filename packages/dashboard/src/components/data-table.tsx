import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ComponentProps, MouseEvent, ReactNode } from 'react'
import {
  columnOrderingFeature, columnSizingFeature, columnVisibilityFeature,
  createColumnHelper, flexRender, functionalUpdate, rowPaginationFeature, rowSelectionFeature,
  rowSortingFeature, tableFeatures, useTable,
} from '@tanstack/react-table'
import type { ColumnDef, ColumnSort, PaginationState, RowData } from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'
import { cn } from 'cn'
import { icons } from './icons.js'
import { TruncatedText } from './truncated-text.js'
import { Button } from './ui/button.js'
import { Checkbox } from './ui/checkbox.js'
import { Container } from './ui/surface.js'
import { Input } from './ui/input.js'
import { Select } from './ui/select.js'
import { DropdownMenu } from './ui/dropdown-menu.js'
import { SearchInput } from './ui/search-input.js'
import { Skeleton } from './ui/skeleton.js'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty.js'
import { ButtonGroup } from './ui/button-group.js'
import { Pagination as PaginationNav, PaginationContent, PaginationItem } from './ui/pagination.js'
import { Table as SemanticTable, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js'

const features = tableFeatures({
  columnOrderingFeature, columnSizingFeature, columnVisibilityFeature,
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
export type DataTableFilteringState = Record<string, unknown>
export type DataTableFilter = { id: string; label: string } & (
  { type: 'radio' | 'select' | 'multiselect'; options: { value: string; label: string }[] } |
  { type: 'number' | 'string'; placeholder?: string; includeOperators?: boolean } |
  { type: 'date'; options: { value: string; label: string }[] }
)
export type DataTableCommand = { label: string; shortcut: string; action(selection: DataTableRowSelectionState): void | Promise<void> }

export function createDataTableColumnHelper<T extends RowData>() {
  const helper = createColumnHelper<Features, T>()
  return {
    accessor: helper.accessor,
    display: helper.display,
    select: () => helper.display({ id: 'select', size: 48, minSize: 48, maxSize: 48,
      header: ({ table }) => <SelectionBox page
        checked={table.getIsAllPageRowsSelected()} mixed={table.getIsSomePageRowsSelected()}
        disabled={table.getRowModel().rows.every(row => !row.getCanSelect())}
        onChange={value => table.toggleAllPageRowsSelected(value)} />,
      cell: ({ row }) => <SelectionBox checked={row.getIsSelected()} disabled={!row.getCanSelect()} onChange={value => row.toggleSelected(value)} />,
    }),
  }
}
function SelectionBox({ page, checked, mixed, disabled, onChange }: { page?: boolean; checked: boolean; mixed?: boolean; disabled: boolean; onChange(value: boolean): void }) {
  const { t } = useTranslation('dashboard')
  return <Checkbox aria-label={t(page ? 'collections.table.selectPage' : 'collections.table.selectRow')}
    checked={checked} indeterminate={mixed ?? false} disabled={disabled} onCheckedChange={value => onChange(value === true)} />
}

interface Options<T extends RowData> {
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
  sorting?: { state: ColumnSort | null; onSortingChange(state: ColumnSort): void }
  filtering?: { state: DataTableFilteringState; onFilteringChange(state: DataTableFilteringState): void }
  search?: { state: string; onSearchChange(state: string): void; debounce?: number }
  pagination?: { state: PaginationState; onPaginationChange(state: PaginationState): void }
  columnVisibility?: { state: Record<string, boolean>; onColumnVisibilityChange(state: Record<string, boolean>): void }
  columnOrder?: { state: string[]; onColumnOrderChange(state: string[]): void }
}

export function useDataTable<T extends RowData>(options: Options<T>) {
  const { data, columns, getRowId, pagination, sorting, rowSelection, columnVisibility, columnOrder, filtering, search } = options
  const explicitSort = sorting?.state ? [sorting.state] : []
  const selection = Object.fromEntries(Object.entries(rowSelection?.state ?? {}).filter((entry): entry is [string, true] => entry[1] === true))
  const reset = () => {
    if (options.autoResetPageIndex !== false && pagination?.state.pageIndex) {
      pagination.onPaginationChange({ ...pagination.state, pageIndex: 0 })
    }
  }
  const table = useTable({
    features, data, columns, ...(getRowId ? {getRowId} : {}),
    defaultColumn, manualSorting: true, manualPagination: true, autoResetPageIndex: false, enableSorting: Boolean(sorting),
    enableSortingRemoval: false, enableMultiSort: false, enableRowSelection: rowSelection?.enableRowSelection ?? Boolean(rowSelection),
    rowCount: options.rowCount ?? data.length,
    state: { rowSelection: selection, columnVisibility: columnVisibility?.state ?? {},
      columnOrder: columnOrder?.state ?? [], sorting: explicitSort, ...(pagination ? { pagination: pagination.state } : {}) },
    onRowSelectionChange: next => rowSelection?.onRowSelectionChange(functionalUpdate(next,selection)),
    onColumnVisibilityChange: next => columnVisibility?.onColumnVisibilityChange(functionalUpdate(next,columnVisibility.state)),
    onColumnOrderChange: next => columnOrder?.onColumnOrderChange(functionalUpdate(next,columnOrder.state)),
    onPaginationChange: next => pagination?.onPaginationChange(functionalUpdate(next,pagination.state)),
    onSortingChange: next => {
      const current = functionalUpdate(next,explicitSort)[0]
      if (current && sorting) { reset(); sorting.onSortingChange(current) }
    },
  })
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [query, setQuery] = useState(search?.state ?? '')
  useEffect(() => {
    clearTimeout(timer.current)
    setQuery(search?.state ?? '')
  }, [search?.state])
  useEffect(() => () => clearTimeout(timer.current), [])
  const changeFilters = (state: DataTableFilteringState) => { reset(); filtering?.onFilteringChange(state) }
  return {
    table, options, query,
    changeSearch(value: string) {
      setQuery(value)
      clearTimeout(timer.current)
      if (!search) return
      const submit = () => { reset(); search.onSearchChange(value) }
      if (search.debounce === 0) submit()
      else timer.current = setTimeout(submit, search.debounce ?? 300)
    },
    getFilters: () => options.filters ?? [],
    getFiltering: () => filtering?.state ?? {},
    addFilter: ({id,value}: {id:string;value:unknown}) => changeFilters({...filtering?.state,[id]:value}),
    setSorting: (sort: ColumnSort) => table.setSorting([sort]),
    removeFilter: (id: string) => {
      const next = {...filtering?.state}
      delete next[id]
      changeFilters(next)
    },
    clearFilters: () => changeFilters({}),
    getCommands: () => options.commands ?? [],
    getRowSelection: () => rowSelection?.state ?? {},
    getAllColumns: table.getAllColumns,
    setColumnVisibility: table.setColumnVisibility,
    setColumnOrder: table.setColumnOrder,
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
  return <TableContext.Provider value={instance as unknown as UseDataTableReturn<any>}><div className={className}>{children}</div></TableContext.Provider>
}
function Surface({ className, ...props }: ComponentProps<typeof Container>) {
  return <Container className={cn('w-full overflow-clip bg-background p-0 shadow-table-card ring-0', className)} {...props} />
}
function Search({ compact = true, ...props }: Pick<ComponentProps<typeof SearchInput>, 'aria-label'> & { compact?: boolean }) {
  const instance = useInstance()
  return <SearchInput {...props} className={compact ? 'h-7 [&>input]:py-1 [&>input]:ps-1' : undefined}
    value={instance.query} onChange={event => instance.changeSearch(event.target.value)} />
}
function Thumbnail({ src, alt = '', fallback = <icons.content.image /> }: { src?: string | undefined; alt?: string; fallback?: ReactNode }) {
  const [failedSource, setFailedSource] = useState<string>()
  return <span className="inline-grid size-8 shrink-0 place-items-center overflow-hidden rounded-sm bg-muted align-middle text-muted-foreground">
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
  const { table, options, query, getFiltering } = useInstance()
  const rows = table.getRowModel().rows
  const empty = query || Object.keys(getFiltering()).length ? emptyState?.filtered : emptyState?.empty
  const columnCount = Math.max(1,table.getVisibleLeafColumns().length)
  const grid = appearance === 'grid'
  const selectionSpacing = '[&_[role=checkbox]]:align-middle [&:has([role=checkbox])]:pe-2'
  return <SemanticTable appearance={appearance}>
    <TableHeader className="sticky z-10">
      {table.getHeaderGroups().map(group => <TableRow key={group.id} className="border-border">
        {group.headers.map(header => {
          const sorted = header.column.getIsSorted()
          const label = flexRender(header.column.columnDef.header,header.getContext())
          const SortIcon = sorted === 'asc' ? icons.control.up : sorted === 'desc' ? icons.control.down : icons.control.sort
          return <TableHead key={header.id} colSpan={header.colSpan}
            className={grid ? 'h-12 px-4 [&:has([role=checkbox])]:pr-4 [&_[role=checkbox]]:align-middle' : selectionSpacing}
            style={{ minWidth: header.column.columnDef.minSize, width: header.column.columnDef.size }}
            aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
            {header.column.getCanSort() ? <Button variant="ghost" size="sm" onClick={header.column.getToggleSortingHandler()}
              className={grid ? '-ms-2' : 'max-w-full gap-1 px-0 text-[13px] leading-5 font-medium hover:bg-transparent'}>
              {grid ? label : <span className="min-w-0 max-w-64 truncate">{label}</span>}<SortIcon aria-hidden="true" />
            </Button> : grid || header.column.id === 'select' ? label : <div className="max-w-64 truncate">{label}</div>}
          </TableHead>
        })}
      </TableRow>)}
    </TableHeader>
    <TableBody>{rows.length ? rows.map(row => <TableRow key={row.id} className={cn(grid && 'h-[3.25rem] border-border', options.onRowClick && 'cursor-pointer')}
      data-table-row-id={row.id}
      data-state={(options.isRowSelected?.(row.original) ?? row.getIsSelected()) ? 'selected' : undefined}
      data-context-active={row.id === contextRowId ? '' : undefined}
      tabIndex={options.onRowClick ? 0 : undefined}
      onKeyDown={options.onRowClick ? event => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        event.currentTarget.click()
      } : undefined}
      onClick={options.onRowClick ? event => {
        if (event.defaultPrevented || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
        if (event.target instanceof Element && event.target.closest('button, a, input, select, [role="checkbox"], [data-table-row-control]')) return
        options.onRowClick?.(event,row.original)
      } : undefined}>
      {row.getVisibleCells().map(cell => <TableCell key={cell.id} className={grid ? 'px-4 [&:has([role=checkbox])]:pr-4 [&_[role=checkbox]]:align-middle' : selectionSpacing}>{flexRender(cell.column.columnDef.cell,cell.getContext())}</TableCell>)}
    </TableRow>) : <TableRow><TableCell colSpan={columnCount} className="p-0 text-muted-foreground first:ps-0">
      {options.isLoading ? <div className="px-4 py-8"><Skeleton className="mx-auto h-4 w-32" /></div> :
        <Empty className="min-h-32 gap-2 rounded-none border-0 p-6">
          <EmptyHeader>
            <EmptyTitle className="text-[length:inherit] font-normal tracking-normal">{empty?.heading ?? t('collections.table.noMatches')}</EmptyTitle>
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
  const buttonClass = 'h-auto px-3 py-1.5 text-[13px] leading-5 text-foreground focus-visible:bg-background disabled:bg-transparent! disabled:border-transparent!'
  return <div className="flex w-full flex-wrap items-center justify-between gap-y-2 border-t border-border bg-background px-3 py-4 text-[13px] leading-5 font-medium text-muted-foreground tabular-nums">
    <span className="px-3 py-[5px]">{results}</span>
    <PaginationNav className="mx-0 w-auto justify-end"><PaginationContent className="flex-wrap gap-x-2 gap-y-1">
      <PaginationItem><span className="inline-block px-3 py-[5px]">{pages}</span></PaginationItem>
      <PaginationItem className="flex items-center gap-x-2">
        <Button type="button" variant="ghost" size="sm" className={buttonClass} disabled={!canPrevious} onClick={onPrevious}>{prev}</Button>
        <Button type="button" variant="ghost" size="sm" className={buttonClass} disabled={!canNext} onClick={onNext}>{next}</Button>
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
  return <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-border px-4 py-4 text-sm sm:px-6 text-muted-foreground tabular-nums">
    <span>{results}</span>
    <PaginationNav className="mx-0 w-auto justify-end">
      <PaginationContent className="gap-3">
        <PaginationItem><span>{pages}</span></PaginationItem>
        <PaginationItem><ButtonGroup>
          <Button variant="outline" size="sm" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>{translations.prev}</Button>
          <Button variant="outline" size="sm" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>{translations.next}</Button>
        </ButtonGroup></PaginationItem>
      </PaginationContent>
    </PaginationNav>
  </div>
}
const numericOperators = [
  ['$eq', '='],
  ['$lt', '<'],
  ['$lte', '≤'],
  ['$gt', '>'],
  ['$gte', '≥'],
] as const

function NumericFilter({ label, placeholder, current, onChange }: {
  label: string
  placeholder: string | undefined
  current: unknown
  onChange(value: unknown): void
}) {
  const { t } = useTranslation('dashboard')
  const [pendingOperator, setPendingOperator] = useState('$eq')
  const entry = current && typeof current === 'object' && !Array.isArray(current) ? Object.entries(current)[0] : undefined
  const operator = entry?.[0] ?? pendingOperator
  const value = typeof entry?.[1] === 'number' && Number.isFinite(entry[1]) ? entry[1] : undefined
  return <>
    <Select value={operator} onValueChange={next => {
        setPendingOperator(next)
        if (value !== undefined) onChange({ [next]: value })
      }}>
      <Select.Trigger size="sm" className="w-16" aria-label={t('collections.table.filterOperator')}><Select.Value /></Select.Trigger>
      <Select.Content>{numericOperators.map(([id, name]) => <Select.Item key={id} value={id}>{name}</Select.Item>)}</Select.Content>
    </Select>
    <Input aria-label={label} placeholder={placeholder} type="number" step="any" className="h-7 w-32"
      value={value ?? ''} onChange={event => {
        const input = event.currentTarget
        if (input.validity.badInput) return
        setPendingOperator(operator)
        onChange(input.value === '' ? null : { [operator]: input.valueAsNumber })
      }} />
  </>
}

function FilterBar() {
  const { t } = useTranslation('dashboard')
  const instance = useInstance()
  const active = instance.getFiltering()
  return <div className="flex flex-wrap items-center gap-2">{instance.getFilters().filter(filter=>Object.hasOwn(active,filter.id)).map(filter=>{
    const current = active[filter.id]
    const update = (value: unknown) => instance.addFilter({id:filter.id,value})
    const selectedValues = filter.type === 'multiselect' && Array.isArray(current) ? current.map(String) : []
    return <div key={filter.id} className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-sm">
      <span>{filter.label}</span>
      {'options' in filter ? filter.type === 'multiselect' ? <DropdownMenu>
        <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="outline" aria-label={filter.label} className="h-7 max-w-40 justify-start px-2">
          <span className="truncate">{selectedValues.length ? filter.options.filter(option=>selectedValues.includes(option.value)).map(option=>option.label).join(', ') : t('common.actions.blank')}</span>
        </Button></DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" sideOffset={4} className="max-h-72 overflow-y-auto">
          {filter.options.map(option=><DropdownMenu.CheckboxItem key={option.value} checked={selectedValues.includes(option.value)}
            onCheckedChange={checked=>update(checked ? [...new Set([...selectedValues,option.value])] : selectedValues.filter(value=>value!==option.value))}>
            {option.label}
          </DropdownMenu.CheckboxItem>)}
        </DropdownMenu.Content>
      </DropdownMenu> : <Select value={current == null || current === '' ? 'blank' : `option:${current}`} onValueChange={value=>update(value === 'blank' ? '' : value.slice('option:'.length))}>
        <Select.Trigger size="sm" aria-label={filter.label} className="h-7 max-w-40 px-2"><Select.Value /></Select.Trigger>
        <Select.Content><Select.Item value="blank">{t('common.actions.blank')}</Select.Item>
          {filter.options.map(option=><Select.Item key={option.value} value={`option:${option.value}`}>{option.label}</Select.Item>)}
        </Select.Content>
      </Select> : filter.type === 'number' ? <NumericFilter label={filter.label} placeholder={filter.placeholder}
        current={current} onChange={update} /> : <Input aria-label={filter.label} placeholder={filter.placeholder} type="search" className="h-7 w-32"
        value={String(current ?? '')} onChange={event => update(event.currentTarget.value)} />}
      <Button variant="ghost" size="icon-xs" aria-label={t('collections.table.removeFilter',{label:filter.label})} onClick={()=>instance.removeFilter(filter.id)}><icons.control.close aria-hidden="true" /></Button>
    </div>
  })}</div>
}

export const DataTable = Object.assign(Root,{ Surface, Search, Thumbnail, Table, FilterBar, Pagination, PaginationFooter })

import { useContext, useMemo, useState, type ReactNode } from 'react'
import { infiniteQueryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { DashboardDocument, DashboardFindResult } from 'aonida/contracts/dashboard'
import { collectionOptions, useDashboardClient } from '../api/dashboard-queries.js'
import { ListState, useListView, type ListViewState } from '../models/view-state.js'
import { DataGrid as EditableGrid, type DataGridProps } from './data-grid.js'
import { DataTable as Table, createDataTableColumnHelper, useDataTable, type UseDataTableReturn } from './data-table.js'
import { VirtualGrid, VirtualList } from './virtual-collection.js'
import { Button } from './ui/button.js'

type Row = { readonly id: string }
type Page<T> = { results: readonly T[]; pagination?: DashboardFindResult['pagination'] }
type Result<T> = {
  data: Page<T> | { pages: readonly Page<T>[] } | undefined
  isPending?: boolean
  isError?: boolean
  isFetching?: boolean
  hasNextPage?: boolean
  hasPreviousPage?: boolean
  fetchNextPage?(): unknown
  fetchPreviousPage?(): unknown
}
type Source<T, I> =
  | { model?: string; query?: never; input?: never }
  | { model?: never; query: Result<T>; input?: never; onPageChange?(page: number): void }
  | { model?: never; query: { use(input: I): Result<T> }; input: I; onPageChange?(page: number): void }

type Cards<T> = { children(item: T): ReactNode; virtual?: boolean; label?: string }
type Layout<T> =
  | { kind: 'table'; pagination?: boolean; columns?: readonly (keyof T & string)[] }
  | ({ kind: 'list' | 'grid' } & Cards<T>)

function Rows<T extends Row>({ items, layout, state }: {
  items: readonly T[]
  layout: Extract<Layout<T>, { kind: 'table' }>
  state: ListViewState | null
}) {
  const data = useMemo(() => [...items], [items])
  const columns = useMemo(() => {
    const helper = createDataTableColumnHelper<T>()
    const names: readonly string[] = layout.columns ?? ['id']
    const cells = names.map(name => helper.display({
      id: name, header: state?.model.fields.find(field => field.name === name)?.label ?? name,
      cell: ({ row }) => {
        const value = row.original[name as keyof T]
        return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : null
      },
    }))
    return state ? [helper.select(), ...cells] : cells
  }, [layout.columns, state?.model, !!state])
  const instance = useDataTable({
    data, columns, getRowId: item => item.id,
    ...(state && { rowSelection: {
      state: Object.fromEntries(state.selection.map(id => [id, true])),
      onRowSelectionChange: selection => state.setSelection(Object.keys(selection).filter(id => selection[id])),
    } }),
  })
  return <Table instance={instance}><Table.Table /></Table>
}

function Content<T extends Row>({ result, layout, setPage, inherited = false }: {
  result: Result<T>
  layout: Layout<T>
  setPage?: ((page: number) => void) | undefined
  inherited?: boolean
}) {
  const { t } = useTranslation('dashboard')
  const state = useContext(ListState)
  if (result.isError && !result.data) return <p role="alert">{t('errors.unavailable')}</p>
  if (!result.data) return <p role="status">{t('common.status.loading')}</p>
  const data = result.data
  const items = 'pages' in data ? data.pages.flatMap(page => page.results) : data.results
  const pagination = 'pages' in data ? undefined : data.pagination
  const pages = pagination && pagination.mode === 'page' && setPage ? pagination.nav.pages : undefined
  const previous = pages?.prev ?? undefined
  const next = pages?.next ?? undefined
  const Virtual = layout.kind === 'list' ? VirtualList : VirtualGrid
  return <div aria-busy={!!result.isFetching}>
    {result.isError && <p role="alert">{t('errors.unavailable')}</p>}
    {!items.length ? <p role="status">{t('productivity.noMatches')}</p> :
      layout.kind === 'table' ? <Rows items={items} layout={layout} state={inherited ? state : null} /> :
      (layout.virtual ?? items.length > 60) ?
        <Virtual items={items} {...(layout.label && { label: layout.label })}>{layout.children}</Virtual> :
        <ul aria-label={layout.label} className={layout.kind === 'grid' ? 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3' : 'grid gap-2'}>
          {items.map(item => <li key={item.id}>{layout.children(item)}</li>)}
        </ul>}
    {(layout.kind !== 'table' || layout.pagination !== false) && (pages || result.hasNextPage || result.hasPreviousPage) && <div className="flex items-center gap-2">
      <Button type="button" disabled={result.isFetching || !(previous || result.hasPreviousPage)}
        onClick={() => previous ? setPage?.(previous) : result.fetchPreviousPage?.()}>{t('common.actions.previous')}</Button>
      {pagination && pagination.mode === 'page' && <span>{pagination.page}</span>}
      <Button type="button" disabled={result.isFetching || !(next || result.hasNextPage)}
        onClick={() => next ? setPage?.(next) : result.fetchNextPage?.()}>{t('common.actions.next')}</Button>
    </div>}
  </div>
}

function Numbered({ model, layout }: { model: string; layout: Layout<DashboardDocument> }) {
  const [page, setPage] = useState(1)
  const result = useQuery(collectionOptions(useDashboardClient(), model, { page }, undefined, false, undefined))
  return <Content layout={layout} result={result} setPage={setPage} />
}

export function cursorOptions(client: ReturnType<typeof useDashboardClient>, model: string) {
  return infiniteQueryOptions({
    queryKey: ['dashboard', 'collection', model, 'cursor'],
    initialPageParam: {} as { before?: string; after?: string },
    queryFn: ({ pageParam, signal }) => client.listDocuments(model, {
      pagination: { mode: 'cursor', limit: 40, ...pageParam },
    }, signal),
    getNextPageParam: ({ pagination }): { before?: string; after?: string } | undefined => pagination && pagination.mode === 'cursor' && pagination.nav.cursors.next
      ? { after: pagination.nav.cursors.next } : undefined,
    getPreviousPageParam: ({ pagination }): { before?: string; after?: string } | undefined => pagination && pagination.mode === 'cursor' && pagination.nav.cursors.prev
      ? { before: pagination.nav.cursors.prev } : undefined,
    maxPages: 5,
  })
}

function Cursor({ model, layout }: { model: string; layout: Layout<DashboardDocument> }) {
  const result = useInfiniteQuery(cursorOptions(useDashboardClient(), model))
  return <Content result={result} layout={layout} />
}

function Inherited({ layout }: { layout: Layout<DashboardDocument> }) {
  const view = useListView()
  return <Content inherited layout={layout} result={{ data: view.result, isFetching: view.refreshing }} setPage={view.setPage} />
}

function Bound<T extends Row, I>({ query, input, layout, setPage }: {
  query: { use(input: I): Result<T> }; input: I; layout: Layout<T>; setPage: ((page: number) => void) | undefined
}) {
  const result = query.use(input)
  return <Content result={result} layout={layout} setPage={setPage} />
}

function Present<T extends Row, I>({ source, layout }: { source: Source<T, I>; layout: Layout<T> }) {
  const parent = useContext(ListState)
  if (source.query) {
    if (source.model !== undefined) throw new Error('Choose a model or query')
    return 'use' in source.query
      ? <Bound query={source.query} input={source.input as I} layout={layout} setPage={source.onPageChange} />
      : <Content result={source.query} layout={layout} setPage={source.onPageChange} />
  }
  const modelLayout = layout as unknown as Layout<DashboardDocument>
  if (!source.model || source.model === parent?.model.id) return <Inherited layout={modelLayout} />
  const Model = layout.kind === 'table' ? Numbered : Cursor
  return <Model key={source.model} model={source.model} layout={modelLayout} />
}

function DataTableRoot<T extends Row = DashboardDocument, I = never>(
  props: (Source<T, I> & { pagination?: boolean; columns?: readonly (keyof T & string)[] }) |
    { instance: UseDataTableReturn<T>; children: ReactNode; className?: string },
) {
  if ('instance' in props) return <Table {...props} />
  return <Present source={props} layout={{ kind: 'table', pagination: props.pagination ?? true, ...(props.columns && { columns: props.columns }) }} />
}
export const DataTable = Object.assign(DataTableRoot, Table)

export function DataList<T extends Row = DashboardDocument, I = never>(props: Source<T, I> & Cards<T>) {
  return <Present source={props} layout={{ kind: 'list', ...props }} />
}

export function DataGrid<T extends Row = DashboardDocument, I = never>(props: Source<T, I> & Cards<T> | DataGridProps<T>) {
  if ('rows' in props) return <EditableGrid {...props} />
  return <Present source={props} layout={{ kind: 'grid', ...props }} />
}

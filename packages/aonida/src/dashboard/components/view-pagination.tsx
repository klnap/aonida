import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './ui/button.js'
import { useListView } from '../models/view-state.js'

function usePagination() {
  const view = useListView()
  const data = view.result.pagination
  return { ...view, pagination: data && data.mode === 'page' ? data : undefined }
}

type Content = { children?: ReactNode }
function Previous({ children }: Content) {
  const { pagination, setPage, refreshing } = usePagination()
  const { t } = useTranslation('dashboard')
  const target = pagination?.nav.pages.prev
  return <Button type="button" variant="secondary" disabled={!target || refreshing}
    onClick={() => target && setPage(target)}>{children ?? t('common.actions.previous')}</Button>
}

function Next({ children }: Content) {
  const { pagination, setPage, refreshing } = usePagination()
  const { t } = useTranslation('dashboard')
  const target = pagination?.nav.pages.next
  return <Button type="button" variant="secondary" disabled={!target || refreshing}
    onClick={() => target && setPage(target)}>{children ?? t('common.actions.next')}</Button>
}

function Pages() {
  const { pagination, setPage, refreshing } = usePagination()
  const count = pagination?.total?.pages ?? 0
  if (!pagination || !count) return null
  const start = Math.max(1, Math.min(count - 4, pagination.page - 2))
  return Array.from({ length: Math.min(count, 5) }, (_, index) => {
    const page = start + index
    const current = page === pagination.page
    return <Button key={page} type="button" variant={current ? 'secondary' : 'ghost'}
      aria-current={current ? 'page' : undefined} disabled={current || refreshing} onClick={() => setPage(page)}>{page}</Button>
  })
}

function PageSize({ label, sizes = [10, 20, 50, 100] }: { label?: string; sizes?: readonly number[] }) {
  const { pagination, setPageSize, refreshing } = usePagination()
  const { t } = useTranslation('dashboard')
  if (!pagination || !setPageSize) return null
  const choices = [...new Set([pagination.limit, ...sizes])].filter(size => Number.isInteger(size) && size > 0 && size <= 100)
  return <select value={pagination.limit} disabled={refreshing} onChange={event => setPageSize(Number(event.target.value))}
    aria-label={label ?? t('collections.table.pagination.results', { count: pagination.limit })}>
    {choices.sort((a, b) => a - b).map(size => <option key={size} value={size}>{size}</option>)}
  </select>
}

function Summary() {
  const { pagination, result } = usePagination()
  const { t } = useTranslation('dashboard')
  if (!pagination) return null
  const count = pagination.total?.items
  const start = (pagination.page - 1) * pagination.limit
  return <span aria-live="polite">
    {result.results.length ? start + 1 : 0}–{start + result.results.length}
    {count !== undefined && <> {t('collections.table.pagination.of')} {count}</>}
  </span>
}

function Root({ children }: Content) {
  return <nav className="flex flex-wrap items-center gap-2">
    {children ?? <><Summary /><Previous /><Pages /><Next /><PageSize /></>}
  </nav>
}

export const Pagination = Object.assign(Root, { Previous, Next, Pages, PageSize, Summary })

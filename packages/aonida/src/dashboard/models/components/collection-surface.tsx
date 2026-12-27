import type { ReactNode, Ref } from 'react'
import { Text } from '../../components/ui/typography.js'
import { DataTable } from '../../components/data-table.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { useTranslation } from 'react-i18next'

export function CollectionToolbar({ views, search, searchLabel, refreshing, filterTriggerRef, showFilters = true, tableMode = true }: {
  views?: ReactNode
  search?: ReactNode
  searchLabel?: string | undefined
  refreshing?: boolean
  filterTriggerRef?: Ref<HTMLButtonElement>
  showFilters?: boolean
  tableMode?: boolean
}) {
  const { t } = useTranslation('dashboard')
  const searchControl = (search || searchLabel) && <div className="w-64 min-w-0 max-w-full shrink">
    {search ?? <DataTable.Search aria-label={searchLabel} compact={tableMode} />}
  </div>
  const progress = refreshing && <Text size="xsmall" className="text-ui-fg-subtle" role="status">{t('collections.table.updating')}</Text>
  const filterControl = showFilters && <DataTable.Filters triggerRef={filterTriggerRef} />
  return <>
    <div className="flex min-w-0 flex-wrap items-center gap-2">{searchControl}{filterControl}{progress}</div>
    {views && <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">{views}</div>}
  </>
}

export function CollectionSkeleton({ label }: { label?: string } = {}) {
  const { t } = useTranslation('dashboard')
  return <div className="min-w-0 overflow-hidden" role="status" aria-label={label ?? t('collections.table.loadingDocuments')}>
    <div className="flex min-h-12 items-center border-b border-ui-border-base px-4"><Skeleton className="h-5 w-32" /></div>
    {Array.from({ length: 7 }, (_, index) => <div className="grid h-12 grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-4 border-b border-ui-border-base px-4" key={index}>
      <Skeleton className="h-4 w-56 max-w-full" /><Skeleton className="h-4 w-16 max-w-full" /><Skeleton className="h-4 w-20 max-w-full" />
    </div>)}
  </div>
}


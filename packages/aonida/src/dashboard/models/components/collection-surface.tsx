import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, Ref } from 'react'
import { cn as clx } from 'tailwind-variants/merge'
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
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
  return tableMode ? <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4">
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">{searchControl}{filterControl}{progress}</div>
    {views && <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-2">{views}</div>}
  </div> : <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-5 gap-y-3">
    <div className="flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-3">{searchControl}{progress}</div>
    <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-3">{filterControl}{views}</div>
  </div>
}

export function CollectionSurface({ title, children, stickyHeaders, ref }: {
  title?: string; children: ReactNode; stickyHeaders?: boolean; ref?: Ref<HTMLDivElement>
}) {
  return <Container ref={ref} className={clx('min-w-0 p-0', title && 'divide-y',
    stickyHeaders && 'overflow-clip [&_thead]:top-[var(--collection-header-offset,0px)]')}>
    {title && <header className="px-4 py-4 sm:px-6"><Heading level="h1" className="wrap-anywhere">{title}</Heading></header>}
    {children}
  </Container>
}

/** Keeps the table header in its horizontal scrollport, below the workspace top bar. */
export function CollectionLayout({ heading, toolbar, beforeTable, children, tableSurface = true, tableToolbar = tableSurface }: {
  heading: ReactNode; toolbar?: ReactNode; beforeTable?: ReactNode; children: ReactNode; tableSurface?: boolean; tableToolbar?: boolean
}) {
  const layoutRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layout = layoutRef.current
    const surface = surfaceRef.current
    if (!layout || !surface || !tableToolbar) return
    const scrollContainer = layout.closest('[data-scroll-restoration-id="dashboard-main"]')
    const topbar = scrollContainer?.querySelector('[data-slot="workspace-topbar"]')
    const scrollOwner = scrollContainer ?? window
    let frame = 0
    let previousOffset = -1
    const update = () => {
      const scrollport = surface.querySelector('table')?.parentElement
      if (!scrollport) return
      // Sticky top is relative to the table's scrollport, even when only the Dashboard main scrolls vertically.
      const boundary = topbar?.getBoundingClientRect().bottom ?? scrollContainer?.getBoundingClientRect().top ?? 0
      const offset = Math.max(0, boundary - scrollport.getBoundingClientRect().top - scrollport.clientTop)
      if (offset === previousOffset) return
      previousOffset = offset
      surface.style.setProperty('--collection-header-offset', `${offset}px`)
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update() })
    }
    const resize = new ResizeObserver(update)
    resize.observe(layout)
    if (topbar) resize.observe(topbar)
    resize.observe(surface)
    scrollOwner.addEventListener('scroll', schedule, { passive: true })
    update()
    return () => {
      resize.disconnect()
      scrollOwner.removeEventListener('scroll', schedule)
      cancelAnimationFrame(frame)
      surface.style.removeProperty('--collection-header-offset')
    }
  }, [tableToolbar])

  const toolbarElement = toolbar && <div className={clx('min-w-0 bg-ui-bg-base',
    !tableToolbar && 'sticky top-[var(--workspace-header-height,0px)] z-20 border-b border-b-transparent py-4 after:pointer-events-none after:absolute after:-bottom-px after:start-[calc((100%-100cqw)/2)] after:w-[100cqw] after:border-b after:border-ui-border-base')}>{toolbar}</div>

  return <div ref={layoutRef} className="flex w-full min-w-0 flex-col gap-y-4 sm:gap-y-5">
    {heading}
    {!tableToolbar && toolbarElement}
    {beforeTable}
    {tableToolbar ? <DataTable.Surface ref={surfaceRef} className="[&_thead]:top-[var(--collection-header-offset,0px)]">{toolbarElement}{children}</DataTable.Surface>
      : tableSurface ? <CollectionSurface ref={surfaceRef} stickyHeaders>{children}</CollectionSurface> : children}
  </div>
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


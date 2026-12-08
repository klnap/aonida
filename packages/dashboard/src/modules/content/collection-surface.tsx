import { editorialMenuDensity } from './editorial-components.js'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactNode, Ref } from 'react'
import { icons } from '../../components/icons.js'
import { cn as clx } from 'cn'
import { Button as IconButton } from '../../components/ui/button.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { DataTable } from '../../components/data-table.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import type { DataTableRowData } from '../../components/data-table.js'
import type { UseDataTableReturn } from '../../components/data-table.js'
import { useTranslation } from 'react-i18next'

export function CollectionToolbar({ instance, views, search, searchLabel, refreshing, filterRow, showFilters = true, tableMode = true }: {
  instance: Pick<UseDataTableReturn<DataTableRowData>, 'getFilters' | 'getFiltering' | 'addFilter' | 'clearFilters'>
  views: ReactNode
  search?: ReactNode
  searchLabel?: string | undefined
  refreshing?: boolean
  filterRow?: ReactNode
  showFilters?: boolean
  tableMode?: boolean
}) {
  const { t } = useTranslation('dashboard')
  const filters = showFilters ? instance.getFiltering() : {}
  const hasFilters = Object.keys(filters).length > 0
  const hasActiveFilters = Object.values(filters).some(value => value != null && value !== '' && (!Array.isArray(value) || value.length > 0))
  const filterOptions = showFilters ? instance.getFilters() : []
  const available = filterOptions.filter(filter => !Object.hasOwn(filters, filter.id))
  const addTrigger = useRef<HTMLButtonElement>(null)
  const openingFilter = useRef(false)
  const cleared = useRef(false)
  useEffect(() => {
    if (!hasFilters && cleared.current) {
      cleared.current = false
      if (document.activeElement === document.body) addTrigger.current?.focus({ preventScroll: true })
    }
  }, [hasFilters])

  const searchControl = (search || searchLabel) && <div className="w-64 min-w-0 max-w-full shrink">
    {search ?? <DataTable.Search aria-label={searchLabel} compact={tableMode} />}
  </div>
  const progress = refreshing && <Text size="xsmall" className="text-muted-foreground" role="status">{t('collections.table.updating')}</Text>
  const filterControls = <>
    {filterOptions.length > 0 && <DropdownMenu>
      <Tooltip content={t('collections.table.addFilter')}>
        <DropdownMenu.Trigger asChild>
          <IconButton ref={addTrigger} type="button" size="icon-sm" variant="ghost" aria-label={t('collections.table.addFilter')} disabled={available.length === 0}>
            <icons.action.filter aria-hidden="true" />
          </IconButton>
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Content align={tableMode ? 'start' : 'end'} className={`${editorialMenuDensity} max-h-[var(--available-height)]`}
        onCloseAutoFocus={event => {
          if (!openingFilter.current) return
          openingFilter.current = false
          event.preventDefault()
        }}>
        {available.map(filter => <DropdownMenu.Item key={filter.id} onSelect={() => {
          openingFilter.current = true
          instance.addFilter({ id: filter.id, value: filter.type === 'select' || filter.type === 'multiselect' ? [] : filter.type === 'string' ? '' : null })
        }}>{filter.label}</DropdownMenu.Item>)}
      </DropdownMenu.Content>
    </DropdownMenu>}
    {hasActiveFilters && <Tooltip content={t('collections.table.clearAllFilters')}>
      <IconButton type="button" size="icon-sm" variant="ghost" aria-label={t('collections.table.clearAllFilters')} onClick={() => {
        cleared.current = true
        instance.clearFilters()
      }}><icons.control.close aria-hidden="true" /></IconButton>
    </Tooltip>}
  </>
  return <div className="min-w-0">
    {tableMode ? <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">{filterControls}{progress}</div>
      <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-2">{searchControl}{views}</div>
    </div> : <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-5 gap-y-3">
      <div className="flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-3">{searchControl}{progress}</div>
      <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-3">{filterControls}{views}</div>
    </div>}
    {hasFilters && <div className={tableMode ? 'border-t border-border px-6 py-2' : undefined}>{filterRow ?? <div role="region" aria-label={t('collections.table.activeFilters')} tabIndex={0}
      className={clx(!tableMode && 'mt-3 [&>div]:justify-end', 'max-w-full overflow-x-auto overscroll-x-contain outline-hidden focus-visible:ring-3 focus-visible:ring-ring/30 [&>div]:w-max [&>div]:min-w-full [&>div]:flex-nowrap [&>div>div]:whitespace-nowrap')}>
      <DataTable.FilterBar />
    </div>}</div>}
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

/** Keeps the table header in its horizontal scrollport and follows the outer sticky toolbar. */
export function CollectionLayout({ heading, toolbar, beforeTable, children, tableSurface = true, tableToolbar = tableSurface }: {
  heading: ReactNode; toolbar?: ReactNode; beforeTable?: ReactNode; children: ReactNode; tableSurface?: boolean; tableToolbar?: boolean
}) {
  const layoutRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const hasToolbar = Boolean(toolbar)
  useLayoutEffect(() => {
    const layout = layoutRef.current
    const toolbarElement = toolbarRef.current
    const surface = surfaceRef.current
    if (!layout || !surface) return
    const scrollContainer = layout.closest('[data-scroll-restoration-id="dashboard-main"]')
    const topbar = scrollContainer?.querySelector('[data-slot="workspace-topbar"]')
    const scrollOwner = scrollContainer ?? window
    let frame = 0
    let previousOffset = -1
    const update = () => {
      const scrollport = surface.querySelector('table')?.parentElement
      if (!scrollport) return
      // Sticky top is relative to the table's scrollport, even when only the Dashboard main scrolls vertically.
      const boundary = toolbarElement?.getBoundingClientRect().bottom
        ?? topbar?.getBoundingClientRect().bottom ?? scrollContainer?.getBoundingClientRect().top ?? 0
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
    if (toolbarElement) resize.observe(toolbarElement)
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
  }, [hasToolbar, tableSurface, tableToolbar])

  const toolbarElement = toolbar && <div ref={toolbarRef} className={clx('sticky top-[var(--workspace-header-height,0px)] z-20 min-w-0 bg-background',
    !tableToolbar && 'border-b border-b-transparent py-4 after:pointer-events-none after:absolute after:-bottom-px after:start-[calc((100%-100cqw)/2)] after:w-[calc(100cqw+var(--scroll-area-gutter,0px))] after:border-b after:border-border')}>{toolbar}</div>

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
    <div className="flex min-h-12 items-center border-b border-border px-4"><Skeleton className="h-5 w-32" /></div>
    {Array.from({ length: 7 }, (_, index) => <div className="grid h-12 grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-4 border-b border-border px-4" key={index}>
      <Skeleton className="h-4 w-56 max-w-full" /><Skeleton className="h-4 w-16 max-w-full" /><Skeleton className="h-4 w-20 max-w-full" />
    </div>)}
  </div>
}


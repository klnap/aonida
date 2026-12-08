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

export function CollectionToolbar({ instance, views, search, searchLabel, refreshing, filterRow, showFilters = true }: {
  instance: Pick<UseDataTableReturn<DataTableRowData>, 'getFilters' | 'getFiltering' | 'addFilter' | 'clearFilters'>
  views: ReactNode
  search?: ReactNode
  searchLabel?: string | undefined
  refreshing?: boolean
  filterRow?: ReactNode
  showFilters?: boolean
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

  // Keep the native filter editors in their own row and share their state with the toolbar actions.
  return <div className="min-w-0">
    <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-5 gap-y-3">
      <div className="flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-3">
        {(search || searchLabel) && <div className="w-64 min-w-0 max-w-full shrink">
          {search ?? <DataTable.Search aria-label={searchLabel} />}
        </div>}
        {refreshing && <Text size="xsmall" className="text-muted-foreground" role="status">{t('collections.table.updating')}</Text>}
      </div>
      {(filterOptions.length > 0 || hasActiveFilters || views) && <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
        {filterOptions.length > 0 && <DropdownMenu>
          <Tooltip content={t('collections.table.addFilter')}>
            <DropdownMenu.Trigger asChild>
              <IconButton ref={addTrigger} type="button" size="icon-sm" variant="ghost" aria-label={t('collections.table.addFilter')} disabled={available.length === 0}>
                <icons.action.filter aria-hidden="true" />
              </IconButton>
            </DropdownMenu.Trigger>
          </Tooltip>
          <DropdownMenu.Content align="end" className={`${editorialMenuDensity} max-h-[var(--available-height)]`}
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
        {views}
      </div>}
    </div>
    {/* Hide the native bar's duplicate Clear all control. */}
    {hasFilters && (filterRow ?? <div role="region" aria-label={t('collections.table.activeFilters')} tabIndex={0}
      className="mt-3 max-w-full overflow-x-auto overscroll-x-contain outline-hidden focus-visible:ring-3 focus-visible:ring-ring/30 [&>div]:w-max [&>div]:min-w-full [&>div]:justify-end [&>div]:overflow-visible [&>div]:border-t-0 [&>div]:px-0 [&>div]:py-1 [&>div>div:first-child]:flex-nowrap [&>div>div:first-child]:whitespace-nowrap [&>div>div:first-child>button]:hidden [&>div>div:first-child>div>button:focus-visible]:outline-1 [&>div>div:first-child>div>button:focus-visible]:-outline-offset-2 [&>div>div:first-child>div>button:focus-visible]:outline-ring">
      <DataTable.FilterBar />
    </div>)}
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
export function CollectionLayout({ heading, toolbar, beforeTable, children, tableSurface = true }: {
  heading: ReactNode; toolbar?: ReactNode; beforeTable?: ReactNode; children: ReactNode; tableSurface?: boolean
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
  }, [hasToolbar, tableSurface])

  return <div ref={layoutRef} className="flex w-full min-w-0 flex-col gap-y-4 sm:gap-y-5">
    {heading}
    {toolbar && <div ref={toolbarRef} className="sticky top-[var(--workspace-header-height,0px)] z-10 min-w-0 border-b border-b-transparent bg-background py-4 after:pointer-events-none after:absolute after:-bottom-px after:start-[calc((100%-100cqw)/2)] after:w-[calc(100cqw+var(--scroll-area-gutter,0px))] after:border-b after:border-border">{toolbar}</div>}
    {beforeTable}
    {tableSurface ? <CollectionSurface ref={surfaceRef} stickyHeaders>{children}</CollectionSurface> : children}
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


import { useTranslation } from 'react-i18next'
import { useEffect, useId, useRef } from 'react'
import type { CSSProperties, PropsWithChildren, ReactNode, Ref, RefObject } from 'react'
import { icons } from '../components/icons.js'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '../components/ui/sidebar.js'
import { ScrollArea } from '../components/ui/scroll-area.js'
import { Progress } from '../components/ui/progress.js'

export function Shell({ sidebar, rail, sidebarOpen, onSidebarOpenChange, breadcrumbs, published, children }: PropsWithChildren<{
  sidebar(launch: (open: () => void) => void, onMobileOpenChangeComplete: (open: boolean) => void, mobileTriggerRef: RefObject<HTMLButtonElement | null>): ReactNode
  /** Optional primary navigation rail. Rendered inside the official sidebar shell. */
  rail?: ReactNode
  sidebarOpen: boolean
  onSidebarOpenChange(open: boolean): void
  breadcrumbs: ReactNode
  published: boolean
}>) {
  return <SidebarProvider open={sidebarOpen} onOpenChange={onSidebarOpenChange}
    className="h-dvh min-h-0 overflow-hidden"
    style={rail ? { '--sidebar-width': '19.25rem' } as CSSProperties : undefined}>
    <ShellFrame sidebar={sidebar} rail={rail} breadcrumbs={breadcrumbs} published={published}>{children}</ShellFrame>
  </SidebarProvider>
}

function ShellFrame({ sidebar, rail, breadcrumbs, published, children }: PropsWithChildren<{
  sidebar(launch: (open: () => void) => void, onMobileOpenChangeComplete: (open: boolean) => void, mobileTriggerRef: RefObject<HTMLButtonElement | null>): ReactNode
  rail?: ReactNode
  breadcrumbs: ReactNode
  published: boolean
}>) {
  const { t } = useTranslation('dashboard')
  const { isMobile, openMobile, setOpenMobile, state } = useSidebar()
  const mainId = useId()
  const main = useRef<HTMLElement>(null)
  const mobileTrigger = useRef<HTMLButtonElement>(null)
  const afterMobileClose = useRef<(() => void) | null>(null)
  const pathname = useRouterState({ select: state => state.location.pathname })
  const previousPathname = useRef(pathname)
  const loading = useRouterState({ select: state => state.isLoading })
  useEffect(() => {
    if (previousPathname.current !== pathname) {
      previousPathname.current = pathname
      if (isMobile) setOpenMobile(false)
    }
  }, [pathname, isMobile, setOpenMobile])

  const launch = (open: () => void) => {
    if (!isMobile) {
      open()
      return
    }
    afterMobileClose.current = open
    setOpenMobile(false)
  }
  const onMobileOpenChangeComplete = (open: boolean) => {
    if (open) return
    const action = afterMobileClose.current
    afterMobileClose.current = null
    action?.()
  }

  return <div data-dashboard-shell className="flex h-full min-h-0 w-full min-w-0 overflow-hidden bg-sidebar">
    <a href={`#${mainId}`} className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:p-2 focus:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onClick={event => { if (main.current) { event.preventDefault(); main.current.focus({ preventScroll: true }) } }}>{t('navigation.skipToContent')}</a>
    {loading && <Progress value={null} aria-label={t('editor.fields.loadingContent')}
      className="pointer-events-none absolute inset-x-0 top-0 z-50" trackClassName="h-1 rounded-none" />}
    {sidebar(launch, onMobileOpenChangeComplete, mobileTrigger)}
    <SidebarInset id={mainId} ref={main} tabIndex={-1}
      className="min-h-0 min-w-0 overflow-clip outline-none">
      <ScrollArea className="w-full flex-1 rounded-[inherit] bg-background [--workspace-header-height:--spacing(16)]
        [&>[data-orientation=vertical][data-slot=scroll-area-scrollbar]]:[--scrollbar-edge-inset:5px]
        [&>[data-orientation=vertical][data-slot=scroll-area-scrollbar]]:[--scrollbar-end-inset:12px]
        [&>[data-orientation=vertical][data-slot=scroll-area-scrollbar]]:mt-[max(var(--workspace-header-height),var(--workspace-scrollbar-top,0px))]"
        viewportProps={{ render: <div data-scroll-restoration-id="dashboard-main" />,
          className: '@container overscroll-contain scroll-pt-(--workspace-header-height)' }}
        contentClassName="flex min-h-full w-full flex-col items-center">
        <Topbar sticky published={published} navigation={<>
          <SidebarTrigger ref={mobileTrigger} label={isMobile && !openMobile ? t('navigation.openNavigation') : t('navigation.toggleSidebar')} className="-ml-1"
            aria-label={isMobile && !openMobile ? t('navigation.openNavigation') : t('navigation.toggleSidebar')}
            data-dashboard-mobile-navigation={isMobile ? '' : undefined}
            aria-expanded={isMobile ? openMobile : state === 'expanded'} />
          {breadcrumbs}
        </>}>{children}</Topbar>
        <div className="flex w-full min-w-0 max-w-[1600px] shrink-0 flex-col gap-y-5 px-4 pt-4 pb-6 sm:px-6 sm:pt-6 sm:pb-8 lg:px-8" data-content-gutter>
          <Outlet />
        </div>
      </ScrollArea>
    </SidebarInset>
  </div>
}

export function Topbar({ navigation, published, children, ref, sticky = false }: PropsWithChildren<{
  navigation: ReactNode; published: boolean; ref?: Ref<HTMLElement>; sticky?: boolean
}>) {
  return <header ref={ref} data-slot={sticky ? 'workspace-topbar' : undefined}
    className={`flex h-16 w-full shrink-0 items-center justify-between gap-3 bg-background px-3 sm:px-6 lg:px-8 ${sticky ? 'sticky top-0 z-[15]' : ''}`}
    data-perspective={published ? 'published' : 'all-content'}>
    <div className="flex min-w-0 items-center gap-3">{navigation}</div>
    <div className="flex min-w-0 items-center justify-end gap-2 empty:hidden sm:gap-3">{children}</div>
  </header>
}

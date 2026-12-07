import { useTranslation } from 'react-i18next'
import { useEffect, useId, useRef } from 'react'
import type { CSSProperties, PropsWithChildren, ReactNode, Ref, RefObject } from 'react'
import { IconLayoutSidebar } from '@tabler/icons-react'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '../components/ui/sidebar.js'
import { Separator } from '../components/ui/separator.js'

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
    {loading && <progress aria-label={t('editor.fields.loadingContent')} className="pointer-events-none absolute inset-x-0 top-0 z-50 h-1 w-full accent-primary" />}
    {sidebar(launch, onMobileOpenChangeComplete, mobileTrigger)}
    <SidebarInset id={mainId} ref={main} tabIndex={-1}
      className="min-h-0 min-w-0 overflow-hidden outline-none">
      <Topbar published={published} navigation={<>
        <SidebarTrigger ref={mobileTrigger} label={isMobile && !openMobile ? t('navigation.openNavigation') : t('navigation.toggleSidebar')} className="-ml-1"
          aria-label={isMobile && !openMobile ? t('navigation.openNavigation') : t('navigation.toggleSidebar')}
          data-dashboard-mobile-navigation={isMobile ? '' : undefined}
          aria-expanded={isMobile ? openMobile : state === 'expanded'} />
        <Separator orientation="vertical" className="mx-1 h-4" />
        {breadcrumbs}
      </>}>{children}</Topbar>
      <div data-scroll-restoration-id="dashboard-main" className="@container flex min-h-0 w-full flex-1 flex-col items-center overflow-x-hidden overflow-y-auto overscroll-contain bg-background [scrollbar-gutter:stable]">
        <div className="flex w-full min-w-0 max-w-[1600px] shrink-0 flex-col gap-y-3 p-3 sm:px-4" data-content-gutter>
          <Outlet />
        </div>
      </div>
    </SidebarInset>
  </div>
}

export function Topbar({ navigation, published, children, ref }: PropsWithChildren<{ navigation: ReactNode; published: boolean; ref?: Ref<HTMLElement> }>) {
  return <header ref={ref} className="flex h-16 w-full shrink-0 items-center justify-between gap-2 bg-background"
    data-perspective={published ? 'published' : 'all-content'}>
    <div className="flex min-w-0 items-center gap-2 px-4">{navigation}</div>
    <div className="flex min-w-0 items-center justify-end gap-2 px-4 empty:hidden">{children}</div>
  </header>
}

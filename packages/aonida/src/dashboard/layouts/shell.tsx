import { InjectionZone } from '../extensions/injection-zone.js'
import { useTranslation } from 'react-i18next'
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, ComponentType, PropsWithChildren, ReactNode, Ref, RefObject } from 'react'
import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import { SidebarProvider, SidebarTrigger, useSidebar } from '../components/ui/sidebar.js'
import { ScrollArea } from '../components/ui/scroll-area.js'
import { NavigationFeedback } from './navigation-progress.js'

import { Sidebar as Panel, SidebarContent, SidebarFooter, SidebarHeader, SidebarSeparator, SidebarGroup, SidebarGroupLabel } from '../components/ui/sidebar.js'
import { Icon } from '../components/ui/icon.js'
import { icons as dashboardIcons } from '../components/icons.js'
import { dashboardRoutes } from '../navigation/dashboard-routes.js'
import { NavigationTree } from './navigation-tree.js'
import type { NavigationRow } from './navigation-tree.js'
import { useDashboardBranding } from './branding.js'

type Host = PropsWithChildren<{
  component?: ComponentType | undefined
  rows: readonly NavigationRow[]
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, value: boolean): void
  modelRow(model: string): NavigationRow | undefined
  sidebar(launch: (open: () => void) => void, onMobileOpenChangeComplete: (open: boolean) => void, mobileTriggerRef: RefObject<HTMLButtonElement | null>): ReactNode
  /** Optional primary navigation rail. Rendered inside the official sidebar shell. */
  rail?: ReactNode
  sidebarOpen: boolean
  onSidebarOpenChange(open: boolean): void
  breadcrumbs: ReactNode
  published: boolean
}>
const HostContext = createContext<Host | null>(null)
const Frame = createContext<{
  mainId: string
  main: RefObject<HTMLElement | null>
  mobileTrigger: RefObject<HTMLButtonElement | null>
  loading: boolean
  launch(open: () => void): void
  onMobileOpenChangeComplete(open: boolean): void
  hasSidebar: boolean
  setHasSidebar(value: boolean): void
} | null>(null)

function useHost() {
  const host = useContext(HostContext)
  if (!host) throw new Error('Shell requires the Dashboard workspace.')
  return host
}

function useFrame() {
  const frame = useContext(Frame)
  if (!frame) throw new Error('Shell components require Shell.')
  return frame
}

export function ShellHost(props: Host) {
  const Layout = props.component
  return <HostContext.Provider value={props}>{Layout ? <Layout /> : <Shell>
    <Shell.Sidebar />
    <Shell.Header />
    <Shell.Content>
      <Outlet />
      <InjectionZone name="application.footer" />
    </Shell.Content>
  </Shell>}</HostContext.Provider>
}

function Root({ children }: PropsWithChildren) {
  const { sidebarOpen, onSidebarOpenChange, rail } = useHost()
  return <SidebarProvider open={sidebarOpen} onOpenChange={onSidebarOpenChange}
    className="h-dvh min-h-0"
    style={{ '--sidebar-width': rail ? '17rem' : '13.75rem' } as CSSProperties}>
    <ShellFrame>{children}</ShellFrame>
  </SidebarProvider>
}

function ShellFrame({ children }: PropsWithChildren) {
  const [hasSidebar, setHasSidebar] = useState(false)
  const { t } = useTranslation('dashboard')
  const { isMobile, setOpenMobile } = useSidebar()
  const mainId = useId()
  const main = useRef<HTMLElement>(null)
  const mobileTrigger = useRef<HTMLButtonElement>(null)
  const afterMobileClose = useRef<(() => void) | null>(null)
  const pathname = useRouterState({ select: state => state.location.pathname })
  const previousPathname = useRef(pathname)
  const loading = useRouterState({ select: state => state.isLoading && !!state.resolvedLocation && state.location.pathname !== state.resolvedLocation.pathname })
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

  return <div data-dashboard-shell className="grid h-full min-h-0 w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] bg-ui-bg-subtle">
    <a href={`#${mainId}`} className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-2 focus:z-50 focus:rounded-md focus:bg-ui-bg-base focus:p-2 focus:text-ui-fg-base focus-visible:ring-2 focus-visible:ring-ui-border-interactive"
      onClick={event => { if (main.current) { event.preventDefault(); main.current.focus({ preventScroll: true }) } }}>{t('navigation.skipToContent')}</a>
    <NavigationFeedback navigating={loading}>
      <Frame.Provider value={{ mainId, main, mobileTrigger, loading, launch, onMobileOpenChangeComplete, hasSidebar, setHasSidebar }}>
        {children}
      </Frame.Provider>
    </NavigationFeedback>
  </div>
}

function HeaderActions({ children }: PropsWithChildren) {
  return <div className="ms-auto flex min-w-0 items-center gap-2 empty:hidden sm:gap-3">{children}</div>
}

function Header({ children }: PropsWithChildren) {
  const { t } = useTranslation('dashboard')
  const { mobileTrigger, hasSidebar } = useFrame()
  const { isMobile, openMobile } = useSidebar()
  const { published, breadcrumbs, children: actions } = useHost()
  const label = isMobile && !openMobile ? t('navigation.openNavigation') : t('navigation.toggleSidebar')
  return <Topbar sticky published={published} navigation={<>
    {hasSidebar && <SidebarTrigger ref={mobileTrigger} label={label} className="shrink-0 text-ui-fg-muted"
      aria-label={label} data-dashboard-mobile-navigation={isMobile ? '' : undefined} />}
    {children ?? <>{breadcrumbs}<InjectionZone name="shell.header.start" /></>}
  </>}>{children === undefined ? actions : null}</Topbar>
}

function Content({ children }: PropsWithChildren) {
  const { mainId, main, loading } = useFrame()
  return <main id={mainId} ref={main} tabIndex={-1} className="col-start-2 row-start-2 grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] outline-none">
    <ScrollArea className="w-full [--workspace-header-height:0px]"
      viewportProps={{ render: <div data-scroll-restoration-id="dashboard-main" />, className: '@container overscroll-contain' }}
      contentClassName="flex min-h-full w-full flex-col">
      <div className="flex w-full min-w-0 grow flex-col gap-y-2 px-(--workspace-gutter) pt-2 pb-3 [--workspace-gutter:--spacing(3)]" data-content-gutter
        inert={loading} aria-busy={loading} data-navigating={loading || undefined}>
        {children}
      </div>
    </ScrollArea>
  </main>
}

function SidebarRoot({ children }: PropsWithChildren) {
  const { sidebar } = useHost()
  const { mobileTrigger, launch, onMobileOpenChangeComplete, setHasSidebar } = useFrame()
  const { t, i18n } = useTranslation('dashboard')
  useEffect(() => {
    setHasSidebar(true)
    return () => setHasSidebar(false)
  }, [setHasSidebar])
  return <div data-shell-sidebar className="col-start-1 row-span-2 row-start-1 min-h-0">{children === undefined ? sidebar(launch, onMobileOpenChangeComplete, mobileTrigger) : <Panel variant="sidebar" collapsible="icon" mobileTriggerRef={mobileTrigger}
    side={i18n.dir() === 'rtl' ? 'right' : 'left'} dir={i18n.dir()}
    mobileLabel={t('navigation.primary')} mobileDescription={t('navigation.navigationDescription')}
    onMobileOpenChangeComplete={onMobileOpenChangeComplete}>{children}</Panel>}</div>
}

function Group({ label, children }: PropsWithChildren<{ label?: string }>) {
  return <SidebarGroup>{label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}{children}</SidebarGroup>
}

function Navigation({ children }: PropsWithChildren) {
  const { rows, expanded, onToggle } = useHost()
  return children ?? <NavigationTree rows={rows} expanded={expanded} onToggle={onToggle} />
}

function Item({ model }: { model: string }) {
  const { modelRow, expanded, onToggle } = useHost()
  const { launch } = useFrame()
  const entry = modelRow(model)
  if (!entry) return null
  const visit = entry.onNavigate
  return <NavigationTree rows={[visit ? { ...entry, onNavigate: () => launch(visit) } : entry]} expanded={expanded} onToggle={onToggle} />
}

function Brand() {
  const branding = useDashboardBranding()
  return (
        <Link to={dashboardRoutes.home} aria-label={branding.name}
          className="flex h-13 w-full min-w-0 items-center rounded-md px-0.5 text-ui-fg-base outline-hidden focus-visible:shadow-borders-focus group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          <span className="flex w-full min-w-0 items-center overflow-hidden group-data-[collapsible=icon]:hidden [&>[data-slot=dashboard-wordmark]]:block [&>[data-slot=dashboard-wordmark]]:h-auto [&>[data-slot=dashboard-wordmark]]:w-full [&>[data-slot=dashboard-wordmark]]:max-w-24 [&_svg:not([data-slot=dashboard-wordmark])]:h-6 [&_svg:not([data-slot=dashboard-wordmark])]:w-auto [&_img]:h-6 [&_img]:w-auto">{branding.logo}</span>
          <span className="hidden group-data-[collapsible=icon]:inline-flex" aria-hidden="true"><Icon icon={dashboardIcons.navigation.dashboard} /></span>
        </Link>
  )
}

const Sidebar = Object.assign(SidebarRoot, {
  Header: SidebarHeader, Brand, Content: SidebarContent, Navigation, Group, Item,
  Separator: SidebarSeparator, Footer: SidebarFooter,
})

export const Shell = Object.assign(Root, { Sidebar, Header: Object.assign(Header, { Actions: HeaderActions }), Content })

export function Topbar({ navigation, published, children, ref, sticky = false }: PropsWithChildren<{
  navigation: ReactNode; published: boolean; ref?: Ref<HTMLElement>; sticky?: boolean
}>) {
  return <header ref={ref} data-slot={sticky ? 'workspace-topbar' : undefined}
    className={`grid w-full shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-b border-ui-border-base bg-ui-bg-subtle p-3 max-[400px]:gap-1 max-[400px]:px-1.5 lg:grid-cols-2 ${sticky ? 'col-start-2 row-start-1 z-[15]' : ''}`}
    data-perspective={published ? 'published' : 'all-content'}>
    <div className="flex min-h-7 min-w-7 items-center gap-1.5">{navigation}</div>
    <div className="flex min-w-0 items-center justify-end gap-2 empty:hidden max-[400px]:gap-1 sm:gap-3">{children}</div>
  </header>
}

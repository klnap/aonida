import { ExtensionPoint, InjectionZone } from '../extensions/injection-zone.js'
import { useTranslation } from 'react-i18next'
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, ComponentType, PropsWithChildren, ReactNode, Ref, RefObject } from 'react'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '../components/ui/sidebar.js'
import { TagDropDock } from '../components/native-tags.js'
import { ScrollArea } from '../components/ui/scroll-area.js'
import { NavigationFeedback } from './navigation-progress.js'
import { Presentation, isPresentationShare } from '../components/presentation.js'

import { Sidebar as Panel, SidebarContent, SidebarFooter, SidebarHeader, SidebarSeparator, SidebarGroup, SidebarGroupLabel } from '../components/ui/sidebar.js'
import { IconButton } from '../components/ui/button.js'
import { Breadcrumb } from '../components/ui/breadcrumb.js'
import type { CommandEntry } from '../extensions/dashboard-actions.js'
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
  search?: CommandEntry
  published: boolean
  presentationUrl?: string | undefined
  presentationPanel?: import('../../contracts/dashboard/types.js').DashboardBootstrap | undefined
  presentationDefaultLocale?: string | undefined
  presentationAllowed?: boolean | undefined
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
  if (!frame) throw new Error('Shell components require Shell.Root.')
  return frame
}

export function ShellHost(props: Host) {
  const Layout = props.component ?? Shell
  return <HostContext.Provider value={props}><Layout /></HostContext.Provider>
}

function Root({ children, composed = false }: PropsWithChildren<{ composed?: boolean }>) {
  const { sidebarOpen, onSidebarOpenChange, rail } = useHost()
  return <ExtensionPoint name="shell.root"><SidebarProvider open={sidebarOpen} onOpenChange={onSidebarOpenChange}
    className="h-dvh min-h-0 overflow-hidden"
    style={rail ? { '--sidebar-width': '19.75rem' } as CSSProperties : undefined}>
    <ShellFrame composed={composed}>{children}</ShellFrame>
  </SidebarProvider></ExtensionPoint>
}

function ShellFrame({ children, composed }: PropsWithChildren<{ composed: boolean }>) {
  const { expanded, onToggle } = useHost()
  const [hasSidebar, setHasSidebar] = useState(false)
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

  return <div data-dashboard-shell className={composed
    ? 'grid h-full min-h-0 w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-ui-bg-subtle [&>[data-slot=sidebar]]:row-span-2 [&>header]:col-start-2 [&>main]:col-start-2 [&>main]:row-start-2'
    : 'flex h-full min-h-0 w-full min-w-0 overflow-hidden bg-ui-bg-subtle'}>
    <NavigationFeedback navigating={loading}>
      <Frame.Provider value={{ mainId, main, mobileTrigger, loading, launch, onMobileOpenChangeComplete, hasSidebar, setHasSidebar }}>
        {!composed && <SkipLink />}
        {children}
        <TagDropDock expanded={expanded} onToggle={onToggle} />
      </Frame.Provider>
    </NavigationFeedback>
  </div>
}

function SkipLink() {
  const { t } = useTranslation('dashboard')
  const { mainId, main } = useFrame()
  return <a href={`#${mainId}`} className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-2 focus:z-50 focus:rounded-md focus:bg-ui-bg-base focus:p-2 focus:text-ui-fg-base focus-visible:ring-2 focus-visible:ring-ui-border-interactive"
      onClick={event => { if (main.current) { event.preventDefault(); main.current.focus({ preventScroll: true }) } }}>{t('navigation.skipToContent')}</a>
}

export function Breadcrumbs({ children, ...props }: React.ComponentProps<'nav'>) {
  const host = useContext(HostContext)
  const { t } = useTranslation('dashboard')
  if (children === undefined) return host?.breadcrumbs ?? null
  return <Breadcrumb aria-label={t('navigation.breadcrumb')} {...props}>{children}</Breadcrumb>
}

function Search() {
  const { search } = useHost()
  if (!search) return null
  const Glyph = search.icon
  return <IconButton type="button" variant="ghost" aria-label={search.label} aria-haspopup="dialog"
    onClick={() => search.run()}>{Glyph ? <Icon icon={Glyph} /> : search.label}</IconButton>
}

function Account({ children }: PropsWithChildren) {
  return children ?? <InjectionZone name="sidebar.footer" />
}

function Actions({ children }: PropsWithChildren) {
  const host = useHost()
  return <HeaderActions><ExtensionPoint name="shell.header.actions">{children ?? host.children}</ExtensionPoint></HeaderActions>
}

function Main({ children }: PropsWithChildren) {
  const { mainId, main } = useFrame()
  return (
    <ExtensionPoint name="shell.main"><SidebarInset id={mainId} ref={main} tabIndex={-1}
      className="min-h-0 min-w-0 overflow-clip outline-none">
      <ScrollArea className="w-full flex-1 rounded-[inherit] bg-ui-bg-base [--workspace-header-height:--spacing(12)] sm:[--workspace-header-height:--spacing(14)]"
        viewportProps={{ render: <div data-scroll-restoration-id="dashboard-main" />,
          className: '@container overscroll-contain scroll-pt-(--workspace-header-height)' }}
        contentClassName="flex min-h-full w-full flex-col items-center">
        {children}
      </ScrollArea>
    </SidebarInset></ExtensionPoint>
  )
}

function HeaderActions({ children }: PropsWithChildren) {
  return <div className="ms-auto flex min-w-0 items-center gap-2 empty:hidden sm:gap-3">{children}</div>
}

function SitePresentation() {
  const host = useHost()
  const navigate = useNavigate()
  const panel = host.presentationPanel
  if (!host.presentationUrl || !host.presentationAllowed || !panel) return null
  const locale = host.presentationDefaultLocale ?? 'en'
  function openDocument(model: string, id: string, field?: string) {
    if (!panel?.models.some(item => item.id === model && item.presentation)) return
    const site = localStorage.getItem('aonida.presentation.site')
    if (site) localStorage.setItem('aonida.presentation.session', site)
    localStorage.removeItem('aonida.presentation.site')
    window.dispatchEvent(new Event('aonida:open-presentation-document'))
    if (field) sessionStorage.setItem('aonida.presentation.field', field)
    void navigate({ to: dashboardRoutes.document, params: { model, id }, search: { locale, stage: 'draft' } })
  }
  return <Presentation
    endpoint={new URL('/api/presentation', host.presentationUrl).toString()}
    breakpoints={panel.presentationBreakpoints} panel={panel.administrator ? panel : undefined}
    onMessage={message => {
      if (message.type === 'focus-field') openDocument(message.model, message.documentId, message.field)
      if (message.type !== 'navigate' || !message.model || !message.params || !Object.keys(message.params).length) return
      const model = message.model
      void fetch('/api/admin/presentation', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'resolve', model, params: message.params, locale }),
      }).then(async response => {
        if (!response.ok) return
        const data: unknown = await response.json()
        if (data && typeof data === 'object' && 'documentId' in data && typeof data.documentId === 'string') openDocument(model, data.documentId)
      }).catch(() => undefined)
    }}
    onIssueToken={async (perspective, surface, shareOptions) => {
      const response = await fetch('/api/admin/presentation', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'site', mode: surface, locale: host.presentationDefaultLocale ?? 'en', perspective,
          ...(shareOptions?.password ? { password: shareOptions.password } : {}),
          ...(shareOptions?.useLimit ? { useLimit: shareOptions.useLimit } : {}) }),
      })
      if (!response.ok) throw new Error('Unable to issue a site Presentation token')
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('token' in result) || typeof result.token !== 'string') {
        throw new Error('Invalid Presentation token response')
      }
      return result.token
    }}
    onListShares={async () => {
      const response = await fetch('/api/admin/presentation', { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'list' }) })
      if (!response.ok) throw new Error('Unable to list Presentation shares')
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('shares' in result) || !Array.isArray(result.shares)) throw new Error('Invalid Presentation share response')
      return result.shares.filter(isPresentationShare)
    }}
    onRevokeShare={async jti => {
      const response = await fetch('/api/admin/presentation', { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'revoke', jti }) })
      if (!response.ok) throw new Error('Unable to revoke Presentation share')
    }} />
}

function Header({ children }: PropsWithChildren) {
  const { t } = useTranslation('dashboard')
  const { mobileTrigger, hasSidebar } = useFrame()
  const { isMobile, openMobile } = useSidebar()
  const { published, breadcrumbs, children: actions, presentationAllowed, presentationUrl } = useHost()
  const label = isMobile && !openMobile ? t('navigation.openNavigation') : t('navigation.toggleSidebar')
  return <ExtensionPoint name="shell.header"><Topbar sticky published={published} navigation={<>
    {hasSidebar && <SidebarTrigger ref={mobileTrigger} label={label} className="-ml-1"
      aria-label={label} data-dashboard-mobile-navigation={isMobile ? '' : undefined} />}
    {children ?? <>{breadcrumbs}<InjectionZone name="shell.header.start" /></>}
  </>}>{presentationAllowed && presentationUrl && <SitePresentation />}{children === undefined ? <ExtensionPoint name="shell.header.actions">{actions}</ExtensionPoint> : null}</Topbar></ExtensionPoint>
}

function Content({ children }: PropsWithChildren) {
  const { loading } = useFrame()
  return (
        <div className="flex w-full min-w-0 max-w-[1600px] shrink-0 flex-col gap-y-3 px-3 pt-3 pb-6 sm:px-5 sm:pt-5 sm:pb-8" data-content-gutter
          inert={loading} aria-busy={loading} data-navigating={loading || undefined}>
          {children}
        </div>
  )
}

function DefaultShell({ children }: PropsWithChildren) {
  if (children !== undefined) return <Root composed>{children}</Root>
  return <Shell.Root>
    <Sidebar />
    <Shell.Main>
      <Shell.Header />
      <Shell.Content>
        <Shell.Outlet />
        <InjectionZone name="application.footer" />
      </Shell.Content>
    </Shell.Main>
  </Shell.Root>
}

export const Shell = Object.assign(DefaultShell, {
  Root, SkipLink, Sidebar: SidebarRoot, Search, Actions, Account, Main, Header: Object.assign(Header, { Actions: HeaderActions }), Content, Outlet,
})

function SidebarRoot({ children }: PropsWithChildren) {
  const { sidebar } = useHost()
  const { mobileTrigger, launch, onMobileOpenChangeComplete, setHasSidebar } = useFrame()
  const { t, i18n } = useTranslation('dashboard')
  useEffect(() => {
    setHasSidebar(true)
    return () => setHasSidebar(false)
  }, [setHasSidebar])
  if (children === undefined) return <ExtensionPoint name="shell.sidebar">{sidebar(launch, onMobileOpenChangeComplete, mobileTrigger)}</ExtensionPoint>
  return <ExtensionPoint name="shell.sidebar"><Panel variant="inset" collapsible="offcanvas" mobileTriggerRef={mobileTrigger}
    side={i18n.dir() === 'rtl' ? 'right' : 'left'} dir={i18n.dir()}
    mobileLabel={t('navigation.primary')} mobileDescription={t('navigation.navigationDescription')}
    onMobileOpenChangeComplete={onMobileOpenChangeComplete}>{children}</Panel></ExtensionPoint>
}

function Group({ label, children }: PropsWithChildren<{ label?: string }>) {
  return <SidebarGroup>{label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}{children}</SidebarGroup>
}

function Navigation({ children }: PropsWithChildren) {
  const { rows, expanded, onToggle } = useHost()
  return <ExtensionPoint name="sidebar.navigation">{children ?? <NavigationTree rows={rows} expanded={expanded} onToggle={onToggle} />}</ExtensionPoint>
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
          className="flex min-h-12 w-full min-w-0 items-center rounded-md text-ui-fg-base outline-hidden focus-visible:ring-3 focus-visible:ring-ui-border-interactive group-data-[collapsible=icon]:min-h-8 group-data-[collapsible=icon]:justify-center">
          <span className="flex w-full min-w-0 items-center overflow-hidden group-data-[collapsible=icon]:hidden [&>[data-slot=dashboard-wordmark]]:block [&>[data-slot=dashboard-wordmark]]:h-auto [&>[data-slot=dashboard-wordmark]]:w-full [&>[data-slot=dashboard-wordmark]]:max-w-40 [&_svg:not([data-slot=dashboard-wordmark])]:h-6 [&_svg:not([data-slot=dashboard-wordmark])]:w-auto [&_img]:h-6 [&_img]:w-auto">{branding.logo}</span>
          <span className="hidden group-data-[collapsible=icon]:inline-flex" aria-hidden="true"><Icon icon={dashboardIcons.navigation.dashboard} /></span>
        </Link>
  )
}

function NavigationHeader({ children, ...props }: React.ComponentProps<typeof SidebarHeader>) {
  return <SidebarHeader {...props}><ExtensionPoint name="sidebar.header">{children}</ExtensionPoint></SidebarHeader>
}

function NavigationFooter({ children, ...props }: React.ComponentProps<typeof SidebarFooter>) {
  return <SidebarFooter {...props}><ExtensionPoint name="sidebar.footer">{children}</ExtensionPoint></SidebarFooter>
}

export const Sidebar = Object.assign(SidebarRoot, {
  Header: NavigationHeader, Brand, Content: SidebarContent, Navigation, Group, Item,
  Separator: SidebarSeparator, Footer: NavigationFooter,
})

export function Topbar({ navigation, published, children, ref, sticky = false }: PropsWithChildren<{
  navigation: ReactNode; published: boolean; ref?: Ref<HTMLElement>; sticky?: boolean
}>) {
  return <header ref={ref} data-slot={sticky ? 'workspace-topbar' : undefined}
    className={`flex h-12 w-full shrink-0 items-center justify-between gap-3 border-b border-ui-border-base bg-ui-bg-base px-3 max-[400px]:gap-1 max-[400px]:px-1.5 sm:h-14 sm:px-5 ${sticky ? 'sticky top-0 z-[15]' : ''}`}
    data-perspective={published ? 'published' : 'all-content'}>
    <div className="flex min-w-7 flex-1 items-center gap-3">{navigation}</div>
    <div className="flex min-w-0 items-center justify-end gap-2 empty:hidden max-[400px]:gap-1 sm:gap-3">{children}</div>
  </header>
}

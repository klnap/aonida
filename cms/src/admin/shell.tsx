import { useTranslation } from 'react-i18next'
// Adapted from Medusa v2.23.1 dashboard/src/components/layout/shell/shell.tsx.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { PropsWithChildren, ReactNode, Ref } from 'react'
import { SidebarLeft } from '@medusajs/icons'
import { clx, Drawer, IconButton } from '@medusajs/ui'
import { Outlet, useRouterState } from '@tanstack/react-router'

export function Shell({ sidebar, collapsedSidebar, rail, sidebarOpen, onSidebarOpenChange, breadcrumbs, published, children }: PropsWithChildren<{
  sidebar(launch?: (open: () => void) => void): ReactNode
  collapsedSidebar: ReactNode
  /** Optional desktop primary navigation. Mobile placement remains owned by the sidebar caller. */
  rail?: ReactNode
  sidebarOpen: boolean
  onSidebarOpenChange(open: boolean): void
  breadcrumbs: ReactNode
  published: boolean
}>) {
  const { t } = useTranslation('dashboard')
  const [desktopViewport, setDesktopViewport] = useState(() => globalThis.matchMedia?.('(min-width: 64rem)').matches ?? false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const mainId = useId()
  const main = useRef<HTMLElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const topbar = useRef<HTMLElement>(null)
  const mobileTrigger = useRef<HTMLButtonElement>(null)
  const afterMobileClose = useRef<(() => void) | null>(null)
  const pathname = useRouterState({ select: state => state.location.pathname })
  const loading = useRouterState({ select: state => state.isLoading })
  useEffect(() => setMobileOpen(false), [pathname])
  useLayoutEffect(() => {
    const root = shell.current
    const header = topbar.current
    if (!root || !header) return
    const sync = () => root.style.setProperty('--dashboard-topbar-height', `${header.getBoundingClientRect().height}px`)
    const observer = new ResizeObserver(sync)
    observer.observe(header, { box: 'border-box' })
    sync()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)')
    const sync = () => {
      setDesktopViewport(desktop.matches)
      if (desktop.matches) setMobileOpen(false)
    }
    sync()
    desktop.addEventListener('change', sync)
    return () => desktop.removeEventListener('change', sync)
  }, [])

  return <Drawer open={mobileOpen} onOpenChange={setMobileOpen}>
    <div ref={shell} data-dashboard-shell className="relative isolate flex h-dvh min-h-0 flex-col overflow-clip bg-ui-bg-subtle lg:flex-row">
      <a href={`#${mainId}`} className="sr-only focus:not-sr-only focus:absolute focus:start-3 focus:top-2 focus:z-20 focus:rounded-md focus:bg-ui-bg-base focus:p-2 focus:text-ui-fg-base focus:shadow-borders-focus"
        onClick={event => { if (main.current) { event.preventDefault(); main.current.focus({ preventScroll: true }) } }}>{t('navigation.skipToContent')}</a>
      {loading && <progress aria-label={t('editor.fields.loadingContent')} className="pointer-events-none absolute inset-x-0 top-0 z-10 h-1 w-full accent-ui-fg-interactive" />}
      {desktopViewport && rail && <div className="hidden h-full shrink-0 lg:flex">{rail}</div>}
      {desktopViewport && <div className={clx('hidden h-full shrink-0 border-e border-ui-border-base lg:flex', sidebarOpen ? 'w-[220px]' : 'w-10 flex-col items-center pt-3')}>
        {sidebarOpen ? sidebar() : collapsedSidebar}
      </div>}
      <Drawer.Content className="start-2 end-auto max-w-[304px] overflow-hidden sm:end-auto sm:max-w-[304px]" onCloseAutoFocus={event => {
        const open = afterMobileClose.current
        afterMobileClose.current = null
        if (!open) return
        event.preventDefault()
        mobileTrigger.current?.focus({ preventScroll: true })
        open()
      }}>
        <Drawer.Header>
          <Drawer.Title>{t('navigation.primary')}</Drawer.Title>
          <Drawer.Description className="sr-only">{t('navigation.navigationDescription')}</Drawer.Description>
        </Drawer.Header>
        <Drawer.Body className="flex min-h-0 flex-col overflow-hidden p-0">{sidebar(open => {
          afterMobileClose.current = open
          setMobileOpen(false)
        })}</Drawer.Body>
      </Drawer.Content>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
        <Topbar ref={topbar} published={published} navigation={<>
          <IconButton type="button" className="hidden lg:inline-flex" variant="transparent" size="small"
            aria-label={t('navigation.toggleSidebar')} aria-expanded={sidebarOpen} onClick={() => onSidebarOpenChange(!sidebarOpen)}>
            <SidebarLeft />
          </IconButton>
          <Drawer.Trigger asChild>
            <IconButton ref={mobileTrigger} type="button" className="lg:hidden" variant="transparent" size="small" aria-label={t('navigation.openNavigation')}>
              <SidebarLeft />
            </IconButton>
          </Drawer.Trigger>
          {breadcrumbs}
        </>}>{children}</Topbar>
        <main id={mainId} ref={main} data-scroll-restoration-id="dashboard-main" tabIndex={-1}
          className="@container flex min-h-0 w-full flex-1 flex-col items-center overflow-x-hidden overflow-y-auto overscroll-contain bg-(--dashboard-content-bg) [--dashboard-content-bg:color-mix(in_srgb,var(--color-ui-bg-subtle)_55%,var(--color-ui-bg-base))] [scrollbar-gutter:stable]">
          <div className="flex w-full min-w-0 max-w-[1600px] shrink-0 flex-col gap-y-3 p-3 sm:px-4" data-content-gutter>
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  </Drawer>
}

export function Topbar({ navigation, published, children, ref }: PropsWithChildren<{ navigation: ReactNode; published: boolean; ref?: Ref<HTMLElement> }>) {
  return <header ref={ref} className="grid w-full shrink-0 grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 border-b border-ui-border-base bg-ui-bg-subtle px-3 py-2 sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,auto)] lg:py-3"
    data-perspective={published ? 'published' : 'all-content'}>
    <div className="flex min-h-7 min-w-0 items-center gap-x-1.5">{navigation}</div>
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 empty:hidden">{children}</div>
  </header>
}

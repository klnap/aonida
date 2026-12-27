import { Outlet } from '@tanstack/react-router'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { ShellHost, Shell } from './shell.js'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key, i18n: { dir: () => 'ltr' } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }) => h('a', null, children),
  Outlet: () => h('div', null, 'Current route'),
  useRouterState: ({ select }) => select({ location: { pathname: '/' }, isLoading: false }),
}))

function render(component, sidebarOpen = true) {
  return renderToStaticMarkup(h(ShellHost, {
    component, sidebar: () => 'Automatic navigation', sidebarOpen,
    onSidebarOpenChange() {}, rows: [], expanded: {}, onToggle() {}, published: false,
    breadcrumbs: 'Automatic breadcrumbs',
    modelRow: model => model === 'loan'
      ? { id: model, label: 'Loans', href: '/loan', children: [], current: true, onNavigate() {} }
      : undefined,
  }))
}

test('the automatic shell keeps breadcrumbs, the main scroll target and one outlet', () => {
  const html = render()
  expect(html).toContain('Automatic navigation')
  expect(html).toContain('Automatic breadcrumbs')
  expect(html).toContain('data-scroll-restoration-id="dashboard-main"')
  expect(html.indexOf('data-slot="workspace-topbar"')).toBeLessThan(html.indexOf('data-scroll-restoration-id="dashboard-main"'))
  expect(html.match(/Current route/g)).toHaveLength(1)
})

test('a collapsed sidebar retains its navigation links in the icon rail', () => {
  const html = render(() => h(Shell, null,
    h(Shell.Sidebar, null, h(Shell.Sidebar.Content, null, h(Shell.Sidebar.Item, { model: 'loan' })))), false)
  expect(html).toContain('data-collapsible="icon"')
  expect(html).toContain('href="/loan"')
  expect(html).not.toContain(' inert')
})

test('custom shell without sidebar retains the skip link and header actions', () => {
  const html = render(() => h(Shell, null,
    h(Shell.Header, null, h(Shell.Header.Actions, null, 'Tools')),
    h(Shell.Content, null, h(Outlet))))
  expect(html).toContain('navigation.skipToContent')
  expect(html).toContain('Tools')
  expect(html).not.toContain('Automatic')
  expect(html).toContain('Current route')
})

test('custom groups show only resolved model destinations', () => {
  const html = render(() => h(Shell, null,
    h(Shell.Sidebar, null, h(Shell.Sidebar.Content, null, h(Shell.Sidebar.Group, { label: 'Operations' },
      h(Shell.Sidebar.Item, { model: 'loan' }), h(Shell.Sidebar.Item, { model: 'secret' }))))))
  expect(html).toContain('Operations')
  expect(html).toContain('Loans')
  expect(html).toContain('href="/loan"')
  expect(html).not.toContain('secret')
})

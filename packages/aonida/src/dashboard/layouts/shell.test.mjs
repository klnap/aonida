import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { Breadcrumbs, ShellHost, Shell, Sidebar } from './shell.js'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key, i18n: { dir: () => 'ltr' } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }) => h('a', null, children),
  Outlet: () => h('div', null, 'Current route'),
  useRouterState: ({ select }) => select({ location: { pathname: '/' }, isLoading: false }),
}))

function render(component) {
  return renderToStaticMarkup(h(ShellHost, {
    component, sidebar: () => 'Automatic navigation', sidebarOpen: true,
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
  expect(html.match(/Current route/g)).toHaveLength(1)
})

test('custom shell without sidebar retains the skip link and header actions', () => {
  const html = render(() => h(Shell.Root, null, h(Shell.Main, null,
    h(Shell.Header, null, h(Shell.Header.Actions, null, 'Tools')),
    h(Shell.Content, null, h(Shell.Outlet)))))
  expect(html).toContain('navigation.skipToContent')
  expect(html).toContain('Tools')
  expect(html).not.toContain('Automatic')
  expect(html).toContain('Current route')
})

test('custom groups show only resolved model destinations', () => {
  const html = render(() => h(Shell.Root, null,
    h(Sidebar, null, h(Sidebar.Content, null, h(Sidebar.Group, { label: 'Operations' },
      h(Sidebar.Item, { model: 'loan' }), h(Sidebar.Item, { model: 'secret' }))))))
  expect(html).toContain('Operations')
  expect(html).toContain('Loans')
  expect(html).toContain('href="/loan"')
  expect(html).not.toContain('secret')
})

test('the composed shell separates its header and exactly one main landmark', () => {
  const html = render(() => h(Shell, null,
    h(Shell.SkipLink), h(Shell.Sidebar),
    h(Shell.Header, null, h(Breadcrumbs), h(Shell.Search), h(Shell.Actions, null, 'Save'), h(Shell.Account)),
    h(Shell.Main, null, 'Body')))
  expect(html.match(/navigation.skipToContent/g)).toHaveLength(1)
  expect(html.match(/<main\b/g)).toHaveLength(1)
  expect(html).toMatch(/Automatic navigation.*<header.*Automatic breadcrumbs.*Save.*<\/header>.*<main.*Body/)
  const id = html.match(/href="#([^"]+)"/)[1]
  expect(html).toContain('id="' + id + '"')
  expect(html).toContain('tabindex="-1"')
})

// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react'
import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vite-plus/test'
import { DashboardBrandingProvider, useDashboardBranding, useDashboardTheme } from './branding.js'

function description() {
  const branding = useDashboardBranding()
  const theme = useDashboardTheme()
  return createElement('output', { 'data-mode': theme.mode }, `${branding.name}:${theme.accent ?? 'default'}`)
}

function app(theme: { mode?: 'light' | 'dark' | 'system'; accent?: string; storageKey?: string }, children?: ReactNode) {
  return createElement(DashboardBrandingProvider, { branding: { name: 'Catalog', theme }, storageKey: theme.storageKey ?? 'catalog', children: children ?? createElement(description) })
}

test('dashboard mode and accent stay scoped to each application root', () => {
  const html = renderToStaticMarkup(createElement('main', null,
    app({ mode: 'dark', accent: '#7c3aed', storageKey: 'one' }),
    app({ mode: 'light', accent: '#eab308', storageKey: 'two' }),
  ))
  expect(html).toContain('class="dashboard-theme-root min-h-screen bg-ui-bg-base text-ui-fg-base" data-mode="dark" data-theme-preference="dark"')
  expect(html).not.toContain('--bg-interactive:#7c3aed')
  expect(html).toContain('--fg-on-color:#ffffff')
  expect(html).toContain('data-mode="dark">Catalog:#')
  expect(html).toContain('data-mode="light">Catalog:#')
  expect(html).not.toContain('--bg-interactive:#eab308')
  expect(html).toContain('--fg-on-color:#18181b')
  const accents = [...html.matchAll(/data-mode="(dark|light)"[^>]*style="[^"]*--bg-interactive:(#[\da-f]{6})/gi)]
  expect(accents).toHaveLength(2)
  for (const [, mode, accent] of accents) expect(contrast(accent!, mode === 'dark' ? '#1f2023' : '#f2f2f2')).toBeGreaterThanOrEqual(4.5)
})

function contrast(first: string, second: string): number {
  const luminance = (color: string) => {
    const channels = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255)
    return channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0)
  }
  const a = luminance(first)
  const b = luminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

test('invalid accents do not become CSS values and default identity remains available', () => {
  const html = renderToStaticMarkup(createElement(DashboardBrandingProvider, {
    branding: { theme: { accent: 'url(javascript:alert(1))' } }, storageKey: 'default', children: createElement(description),
  }))
  expect(html).toContain('aonida.')
  expect(html).not.toContain('javascript:')
  expect(html).not.toContain('--bg-interactive')
})

test('theme selection updates only its application-scoped preference', async () => {
  window.localStorage.clear()
  const host = document.createElement('div')
  const root = createRoot(host)
  function ThemeSwitch() {
    const { mode, setMode } = useDashboardTheme()
    return createElement('button', { onClick: () => setMode(mode === 'dark' ? 'light' : 'dark') }, mode)
  }
  await act(async () => { root.render(app({ mode: 'light', storageKey: 'tenant-a' }, createElement(ThemeSwitch))) })
  expect(host.querySelector('.dashboard-theme-root')?.getAttribute('data-mode')).toBe('light')
  await act(async () => { host.querySelector('button')?.click() })
  expect(host.querySelector('.dashboard-theme-root')?.getAttribute('data-mode')).toBe('dark')
  expect(window.localStorage.getItem('aonida-dashboard-theme:tenant-a')).toBe('dark')
  expect(window.localStorage.getItem('aonida-dashboard-theme:tenant-b')).toBeNull()
  await act(async () => { root.unmount() })
})

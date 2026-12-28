// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { DashboardClient } from 'aonida/dashboard/api/client.js'
import { DashboardClientContext } from 'aonida/dashboard/api/dashboard-queries.js'
import { notificationQueryRoot, NotificationPreferences } from './notifications.js'
import type { ReactNode } from 'react'

vi.mock('aonida/ui', async () => {
  const React = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => React.createElement('div', {}, children)
  return {
    IconButton: pass, Icon: pass, Button: pass, Empty: pass, EmptyDescription: pass, EmptyHeader: pass, EmptyMedia: pass,
    EmptyTitle: pass, Heading: pass, Text: pass, Popover: { Trigger: pass, Content: pass }, Skeleton: pass,
    Switch: ({ checked, disabled, onCheckedChange, ...props }: { checked: boolean; disabled?: boolean; onCheckedChange(value: boolean): void; 'aria-label'?: string }) =>
      React.createElement('button', { role: 'switch', 'aria-checked': checked, disabled, ...props, onClick: () => onCheckedChange(!checked) }),
  }
})

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))

let root: ReturnType<typeof createRoot> | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('shows a registered custom notification channel ID as text', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = {
    async notificationPreferences() {
      return { preferences: [
        { category: 'editorial.review', channel: 'inApp', enabled: true },
        { category: 'editorial.review', channel: 'email', enabled: false },
        { category: 'editorial.review', channel: 'sms', enabled: true },
        { category: 'editorial.review', channel: 'orders:receipt', enabled: true },
      ] }
    },
  } as unknown as DashboardClient
  const query = new QueryClient()
  query.setQueryData([...notificationQueryRoot, 'preferences'], {
    preferences: [
      { category: 'editorial.review', channel: 'inApp', enabled: true },
      { category: 'editorial.review', channel: 'email', enabled: false },
      { category: 'editorial.review', channel: 'sms', enabled: true },
      { category: 'editorial.review', channel: 'orders:receipt', enabled: true },
    ],
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => {
    root!.render(h(QueryClientProvider, { client: query },
      h(DashboardClientContext.Provider, { value: client }, h(NotificationPreferences))))
  })
  expect(document.body.textContent).toContain('orders:receipt')
  expect([...document.querySelectorAll('[role="switch"]')].some(item => item.getAttribute('aria-label')?.endsWith(': orders:receipt'))).toBe(true)
})

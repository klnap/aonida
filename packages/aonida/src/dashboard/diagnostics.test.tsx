// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { useQuery } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import { DashboardClientContext } from './api/dashboard-queries.js'
import type { DashboardClient } from './api/client.js'
import { diagnosticsDashboardPage } from './diagnostics.js'

vi.mock('@tanstack/react-query', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQuery: vi.fn(),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => ({
    'settings.diagnostics.lastSuccessfulRefresh': 'Last successful refresh:',
    'settings.diagnostics.evidence.not-probed': 'No live probe performed',
  }[key] ?? key) }),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('shows localized successful refresh time and hides stale protected diagnostics after an error', async () => {
  const updatedAt = Date.UTC(2026, 11, 29, 13, 30, 45)
  const result = {
    checks: [{ capability: 'storage', code: 'STORAGE_UNKNOWN', severity: 'info', status: 'unknown',
      message: 'Storage availability was not checked.', evidence: 'not-probed' }],
  } as unknown as Awaited<ReturnType<DashboardClient['getDiagnostics']>>
  const query = vi.mocked(useQuery)
  query.mockReturnValue({ isPending: false, error: null, data: result, dataUpdatedAt: updatedAt } as never)
  const element = document.createElement('div')
  const root = createRoot(element)
  const Page = diagnosticsDashboardPage.component
  const tree = () => h(DashboardClientContext.Provider, { value: {} as never }, h(Page))

  try {
    await act(async () => root.render(tree()))
    const time = element.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe(new Date(updatedAt).toISOString())
    expect(time?.textContent).toBe(new Date(updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }))
    expect(element.textContent).toContain('Last successful refresh:')
    expect(element.textContent).toContain('No live probe performed')

    query.mockReturnValue({ isPending: false, error: new Error('authorization denied'), data: result, dataUpdatedAt: updatedAt } as never)
    await act(async () => root.render(tree()))
    expect(element.querySelector('[role="alert"]')).not.toBeNull()
    expect(element.querySelector('time')).toBeNull()
    expect(element.textContent).not.toContain('Storage availability was not checked.')
  } finally {
    await act(async () => root.unmount())
    query.mockReset()
  }
})

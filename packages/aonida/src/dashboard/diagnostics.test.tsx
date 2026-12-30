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
vi.mock('react-i18next', async () => {
  const { en } = await import('./i18n/translations/en.js')
  return { useTranslation: () => ({ t: (key: string) => key.split('.').reduce<unknown>((node, part) =>
    node && typeof node === 'object' ? Reflect.get(node, part) : undefined, en) ?? key }) }
})
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('shows only safe source positions and clears startup evidence on recovery', async () => {
  const query = vi.mocked(useQuery)
  const element = document.createElement('div')
  const root = createRoot(element)
  const render = async (file?: string) => {
    const diagnostic = { capability: 'application', status: 'misconfigured', severity: 'error',
      code: 'INVALID_CONFIG', message: 'Configuration failed.', location: { file: file ?? '', line: 12, column: 3 } } as const
    const development = file ? { status: 'failed', phase: 'configuration', diagnostic } : { status: 'resolved' }
    const data = { development, checks: file
      ? [{ ...diagnostic, severity: 'warning', location: { file: '/home/secret-sentinel/config.ts', line: 1, column: 1 } }]
      : [] }
    query.mockReturnValue({ isPending: false, error: null, data } as never)
    await act(async () => root.render(h(DashboardClientContext.Provider, { value: {} as never }, h(diagnosticsDashboardPage.component))))
    expect(element.innerHTML).not.toContain('secret-sentinel')
  }
  try {
    await render('src/app.config.ts')
    for (const detail of ['Phase: Configuration', 'Severity: Error', 'Severity: Warning', 'src/app.config.ts:12:3']) {
      expect(element.textContent).toContain(detail)
    }
    await render()
    for (const detail of ['INVALID_CONFIG', 'Phase:', 'Severity:', 'src/app.config.ts']) expect(element.textContent).not.toContain(detail)
    for (const file of ['/home/secret-sentinel/config.ts', 'C:\\secret-sentinel\\config.ts', '../secret-sentinel.ts', 'config.ts?token=secret-sentinel']) {
      await render(file)
    }
  } finally {
    await act(async () => root.unmount())
    query.mockReset()
  }
})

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

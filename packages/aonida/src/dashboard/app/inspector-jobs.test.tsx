// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'
import { DashboardInspectorRuntime } from './inspector-runtime.js'

const listJobs = vi.hoisted(() => vi.fn())
vi.mock('../api/dashboard-queries.js', () => ({ useDashboardClient: () => ({ listJobs }) }))
vi.mock('@tanstack/react-router', () => ({ useRouterState: () => ({ routeId: '/', status: 'idle' }) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

test('a late jobs response cannot restore data after switching inspector scope', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = new QueryClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (scope: string) => act(() => root.render(
    <QueryClientProvider client={client}>
      <DashboardInspectorRuntime jobsScope={scope} />
    </QueryClientProvider>,
  ))
  const open = () => act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click())
  const response = (name: string) => ({
    results: [{ id: name, name, status: 'queued', attempts: 0, scheduledAt: '2026-01-02T03:04:05.000Z' }],
  })
  // Simulate a transport that completes even after cancellation.
  let resolveFirst!: (result: ReturnType<typeof response>) => void
  const pending = new Promise<ReturnType<typeof response>>(resolve => { resolveFirst = resolve })
  listJobs.mockReturnValueOnce(pending).mockResolvedValueOnce(response('current-job'))
  try {
    render('first')
    open()
    const signal: AbortSignal = listJobs.mock.calls[0]![1]
    expect(signal.aborted).toBe(false)
    render('second')
    expect(signal.aborted).toBe(true)
    open()
    await act(async () => {
      await vi.waitFor(() => expect(client.isFetching()).toBe(0))
    })
    expect(host.textContent).toContain('current-job')

    await act(async () => {
      resolveFirst(response('stale-job'))
      await pending
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(host.textContent).toContain('current-job')
    expect(host.textContent).not.toContain('stale-job')
    expect(client.getQueryCache().getAll().map(query => query.queryKey)).toEqual([
      ['dashboard', 'inspector', 'jobs', 'second'],
    ])
    expect(listJobs).toHaveBeenCalledTimes(2)
  } finally {
    act(() => root.unmount())
    client.clear()
    vi.unstubAllGlobals()
  }
})

// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'
import { DashboardInspectorRuntime } from './inspector-runtime.js'

const { listJobs, getJob } = vi.hoisted(() => ({ listJobs: vi.fn(), getJob: vi.fn() }))
vi.mock('../api/dashboard-queries.js', () => ({ useDashboardClient: () => ({ listJobs, getJob }) }))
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
    expect(getJob).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    client.clear()
    vi.unstubAllGlobals()
  }
})

test('closing the jobs section cancels its request before reopening with fresh data', async () => {
  listJobs.mockReset()
  getJob.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = new QueryClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = () => act(() => root.render(
    <QueryClientProvider client={client}>
      <DashboardInspectorRuntime jobsScope="first" />
    </QueryClientProvider>,
  ))
  const clickJobs = () => act(() => {
    Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.startsWith('extensionInspector.jobsTitle'))!.click()
  })
  const response = (name: string) => ({
    results: [{ id: name, name, status: 'queued', attempts: 0, scheduledAt: '2026-01-02T03:04:05.000Z' }],
  })
  // Simulate a transport that completes even after the section closes.
  let resolveFirst!: (result: ReturnType<typeof response>) => void
  const pending = new Promise<ReturnType<typeof response>>(resolve => { resolveFirst = resolve })
  listJobs.mockReturnValueOnce(pending).mockResolvedValueOnce(response('fresh-job'))
  try {
    render()
    clickJobs()
    await act(async () => {
      await vi.waitFor(() => expect(listJobs).toHaveBeenCalledTimes(1))
    })
    const firstSignal: AbortSignal = listJobs.mock.calls[0]![1]
    expect(firstSignal.aborted).toBe(false)

    clickJobs()
    expect(firstSignal.aborted).toBe(true)
    await act(async () => {
      await vi.waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0))
    })
    expect(host.textContent).not.toContain('stale-job')

    clickJobs()
    await act(async () => {
      await vi.waitFor(() => expect(listJobs).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(client.isFetching()).toBe(0))
    })
    expect(host.textContent).toContain('fresh-job')
    await act(async () => {
      resolveFirst(response('stale-job'))
      await pending
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(host.textContent).toContain('fresh-job')
    expect(host.textContent).not.toContain('stale-job')
    expect(listJobs).toHaveBeenCalledTimes(2)
    expect(getJob).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    client.clear()
    vi.unstubAllGlobals()
  }
})

test('loads only the requested last attempt and drops pending detail on close or scope change', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = new QueryClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (scope: string) => act(() => root.render(
    <QueryClientProvider client={client}>
      <DashboardInspectorRuntime jobsScope={scope} />
    </QueryClientProvider>,
  ))
  const click = (key: string) => act(() => {
    Array.from(host.querySelectorAll('button')).find(button => button.textContent?.startsWith(`extensionInspector.${key}`))!.click()
  })
  const settle = () => act(async () => {
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))
  })
  const reopenAttempt = () => {
    click('lastAttempt')
    click('lastAttempt')
  }
  const startedAt = '2026-01-02T03:04:05.000Z'
  const finishedAt = '2026-01-02T03:05:05.000Z'
  const last = { attempt: 2, status: 'lease_lost', startedAt, finishedAt }
  const detailQueryKey = ['dashboard', 'inspector', 'jobs', 'first', 'job-1']
  listJobs.mockResolvedValueOnce({ results: [
    { id: 'job-1', name: 'reindex', status: 'queued', attempts: 2, scheduledAt: finishedAt },
  ] })
  let resolveLate!: (value: unknown) => void
  const late = new Promise(resolve => { resolveLate = resolve })
  getJob.mockResolvedValueOnce({
    result: 'private-result', error: { message: 'private-error' },
    attemptHistory: [{ ...last, attempt: 1, status: 'failed' }, { ...last, error: { message: 'private-attempt' } }],
  }).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('private-error'))
    .mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(late)
  try {
    render('first')
    click('jobsTitle')
    await settle()
    expect(getJob).not.toHaveBeenCalled()
    click('lastAttempt')
    await settle()
    expect(getJob).toHaveBeenCalledWith('job-1', expect.any(AbortSignal))
    expect(client.getQueryData(detailQueryKey)).toEqual(last)
    expect(host.textContent).toContain('#2 · extensionInspector.jobLeaseLost')
    const calls = listJobs.mock.calls.length
    await act(async () => {
      onlineManager.setOnline(false)
      onlineManager.setOnline(true)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(listJobs).toHaveBeenCalledTimes(calls)
    expect(getJob).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain(startedAt)
    expect(host.textContent).not.toContain('private-')
    reopenAttempt()
    await settle()
    expect(host.textContent).not.toContain('#2')
    expect(client.getQueryData(detailQueryKey)).toBeNull()
    reopenAttempt()
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('settings.jobs.loadFailed')
    expect(host.textContent).not.toContain('private-')
    expect(client.getQueryState(detailQueryKey)?.error?.message).not.toContain('private-')
    reopenAttempt()
    click('lastAttempt')
    expect(getJob.mock.calls[3]![1].aborted).toBe(true)
    click('lastAttempt')
    expect(getJob.mock.calls[4]![1].aborted).toBe(false)
    render('second')
    expect(getJob.mock.calls[4]![1].aborted).toBe(true)
    await act(async () => {
      resolveLate({ attemptHistory: [last] })
      await late
      await vi.waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0))
    })
    expect(host.textContent).not.toContain('#2')
    expect(getJob).toHaveBeenCalledTimes(5)
  } finally {
    act(() => root.unmount())
    client.clear()
    vi.unstubAllGlobals()
  }
})

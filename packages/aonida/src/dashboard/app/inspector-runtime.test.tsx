// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vite-plus/test'

const fixtures = vi.hoisted(() => {
  const cache = {
    getAll: () => [
      { state: { status: 'success', fetchStatus: 'fetching' } },
      { state: { status: 'pending', fetchStatus: 'paused' } },
      { state: { status: 'error', fetchStatus: 'idle' } },
    ],
    subscribe: vi.fn(),
  }
  const routerState = {
    status: 'idle',
    isLoading: false,
    matches: [{ routeId: '/documents/$id', status: 'success' }],
  }
  const queryClient = { getQueryCache: () => cache }
  const listJobs = vi.fn()
  const refetchJobs = vi.fn()
  const jobQuery = {
    data: [{
      id: 'job-1', name: 'content.reindex', status: 'running', scheduledAt: '2026-01-02T03:04:05.000Z', attempts: 2,
      percent: 0, result: { private: 'job-result-secret' }, error: { code: 'PRIVATE', message: 'job-error-secret' },
    }],
    isLoading: false, isFetching: false, isError: false, refetch: refetchJobs,
  }
  const useQuery = vi.fn((_options: {
    queryKey: readonly unknown[]
    refetchInterval: false
    gcTime: number
    queryFn: (context: { signal: AbortSignal }) => Promise<unknown>
  }) => jobQuery)
  return { cache, routerState, queryClient, listJobs, refetchJobs, jobQuery, useQuery }
})
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => fixtures.queryClient, useQuery: fixtures.useQuery }))
vi.mock('@tanstack/react-router', () => ({ useRouterState: ({ select }: { select: (state: typeof fixtures.routerState) => unknown }) => select(fixtures.routerState) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../api/dashboard-queries.js', () => ({ useDashboardClient: () => ({ listJobs: fixtures.listJobs }) }))

import { DashboardInspectorRuntime, queryLifecycle } from './inspector-runtime.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('summarizes query lifecycle without reading query identity or data', () => {
  expect(queryLifecycle({ getQueryCache: () => fixtures.cache })).toEqual({
    pending: 1,
    success: 1,
    error: 1,
    fetching: 1,
    paused: 1,
  })
})

test('shows only route identity and lifecycle counts, and unsubscribes on unmount', async () => {
  const unsubscribe = vi.fn()
  fixtures.cache.subscribe.mockReturnValue(unsubscribe)
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(DashboardInspectorRuntime)))
  expect(host.textContent).toContain('/documents/$id')
  expect(host.textContent).toContain('extensionInspector.pendingQueries1')
  expect(host.textContent).not.toContain('pathname')
  expect(host.textContent).not.toContain('queryKey')
  expect(fixtures.cache.subscribe).toHaveBeenCalledTimes(1)
  const read = vi.spyOn(fixtures.cache, 'getAll')
  const notify = fixtures.cache.subscribe.mock.calls[0]![0]
  await act(async () => {
    notify()
    notify()
    expect(read).not.toHaveBeenCalled()
  })
  expect(read).toHaveBeenCalledTimes(1)
  notify()
  act(() => root.unmount())
  await Promise.resolve()
  expect(read).toHaveBeenCalledTimes(1)
  read.mockRestore()
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

test('isolates query updates when the client changes or the inspector reopens', async () => {
  function clientWith(records: { state: { status: string; fetchStatus: string } }[]) {
    const listeners = new Set<() => void>()
    const cache = {
      getAll: vi.fn(() => records),
      subscribe: vi.fn((listener: () => void) => {
        listeners.add(listener)
        return vi.fn(() => {
          listeners.delete(listener)
        })
      }),
    }
    return {
      cache,
      client: { getQueryCache: () => cache },
      notify: () => {
        for (const listener of listeners) listener()
      },
    }
  }
  const first = clientWith([{ state: { status: 'success', fetchStatus: 'idle' } }])
  const second = clientWith([
    { state: { status: 'error', fetchStatus: 'idle' } },
    { state: { status: 'pending', fetchStatus: 'fetching' } },
    { state: { status: 'success', fetchStatus: 'paused' } },
  ])
  const host = document.createElement('div')
  let root = createRoot(host)
  const count = (label: string) => {
    const term = [...host.querySelectorAll('dt')].find((node) => node.textContent === label)
    return term?.nextElementSibling?.textContent
  }
  const inspector = createElement(DashboardInspectorRuntime)
  try {
    fixtures.queryClient = first.client
    await act(async () => root.render(inspector))
    expect(count('extensionInspector.queries')).toBe('1')
    expect(first.cache.subscribe).toHaveBeenCalledTimes(1)
    const firstListener = first.cache.subscribe.mock.calls[0]![0]

    await act(async () => {
      first.notify()
      fixtures.queryClient = second.client
      root.render(inspector)
      await Promise.resolve()
    })
    expect(first.cache.subscribe.mock.results[0]!.value).toHaveBeenCalledTimes(1)
    expect(second.cache.subscribe).toHaveBeenCalledTimes(1)
    expect(count('extensionInspector.queries')).toBe('3')
    const firstReadCount = first.cache.getAll.mock.calls.length
    firstListener()
    await act(async () => {
      await Promise.resolve()
    })
    expect(first.cache.getAll).toHaveBeenCalledTimes(firstReadCount)
    expect(count('extensionInspector.queries')).toBe('3')

    second.cache.getAll.mockClear()
    await act(async () => {
      second.notify()
      second.notify()
      await Promise.resolve()
    })
    expect(second.cache.getAll).toHaveBeenCalledTimes(1)

    const secondListener = second.cache.subscribe.mock.calls[0]![0]
    await act(async () => {
      second.notify()
      root.unmount()
      root = createRoot(host)
      root.render(inspector)
    })
    expect(second.cache.subscribe).toHaveBeenCalledTimes(2)
    expect(second.cache.subscribe.mock.results[0]!.value).toHaveBeenCalledTimes(1)
    expect(count('extensionInspector.queries')).toBe('3')
    const reopenedReadCount = second.cache.getAll.mock.calls.length
    secondListener()
    await act(async () => {
      await Promise.resolve()
    })
    expect(second.cache.getAll).toHaveBeenCalledTimes(reopenedReadCount)
  } finally {
    await act(async () => root.unmount())
    fixtures.queryClient = { getQueryCache: () => fixtures.cache }
  }
})

test('shows bounded read-only job status and refreshes without exposing result or error details', async () => {
  fixtures.useQuery.mockClear()
  fixtures.listJobs.mockClear()
  fixtures.refetchJobs.mockClear()
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(DashboardInspectorRuntime)))
  expect(host.textContent).not.toContain('extensionInspector.jobsTitle')
  act(() => root.render(createElement(DashboardInspectorRuntime, { jobsScope: false })))
  expect(host.textContent).toContain('extensionInspector.jobsDisabled')
  act(() => root.render(createElement(DashboardInspectorRuntime, {
    jobsScope: 'first', registrations: [{ name: 'content.reindex', owner: 'search-module' }],
  })))
  expect(fixtures.useQuery).not.toHaveBeenCalled()
  act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click())

  expect(host.textContent).toContain('content.reindex')
  expect(host.textContent).toContain('search-module')
  expect(host.textContent).toContain('job-1')
  expect(host.textContent).toContain('extensionInspector.jobsPartial')
  expect(host.textContent).toContain('extensionInspector.jobStatus')
  expect(host.textContent).toContain('settings.jobs.statuses.running')
  expect(host.textContent).toContain('extensionInspector.jobAttempts2')
  expect(host.textContent).toContain('settings.jobs.progress0%')
  expect(host.textContent).toContain('2026-01-02T03:04:05.000Z')
  expect(host.textContent).not.toContain('job-result-secret')
  expect(host.textContent).not.toContain('job-error-secret')

  const options = fixtures.useQuery.mock.calls[0]![0]
  expect(options.queryKey).toEqual(['dashboard', 'inspector', 'jobs', 'first'])
  expect(options.gcTime).toBe(0)
  expect(options.refetchInterval).toBe(false)
  const controller = new AbortController()
  fixtures.listJobs.mockResolvedValueOnce({ results: [{
    ...fixtures.jobQuery.data[0], progress: { percent: 42, metadata: { private: 'job-progress-secret' } },
  }] })
  expect(await options.queryFn({ signal: controller.signal })).toEqual([{
    percent: 42,
    id: 'job-1', name: 'content.reindex', status: 'running', scheduledAt: '2026-01-02T03:04:05.000Z', attempts: 2,
  }])
  expect(fixtures.listJobs).toHaveBeenCalledWith({ pagination: { page: 1, limit: 10 } }, controller.signal)
  fixtures.listJobs.mockResolvedValueOnce({
    results: [-1, 0, 100, 101, '42'].map(percent => ({ ...fixtures.jobQuery.data[0], progress: { percent } })),
  })
  expect(await options.queryFn({ signal: controller.signal })).toMatchObject([
    { percent: undefined }, { percent: 0 }, { percent: 100 }, { percent: undefined }, { percent: undefined },
  ])

  const refresh = [...host.querySelectorAll('button')].find(button => button.textContent === 'extensionInspector.jobsRefresh')
  expect(refresh).toBeTruthy()
  await act(async () => { refresh?.click() })
  expect(fixtures.refetchJobs).toHaveBeenCalledTimes(1)
  act(() => root.render(createElement(DashboardInspectorRuntime, { jobsScope: 'second' })))
  expect(host.textContent).not.toContain('content.reindex')
  act(() => root.render(createElement(DashboardInspectorRuntime)))
  expect(host.textContent).not.toContain('extensionInspector.jobsTitle')
  await act(async () => root.unmount())
})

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
  let queryClient = { getQueryCache: () => cache }
  return {
    cache,
    routerState,
    get queryClient() {
      return queryClient
    },
    set queryClient(next) {
      queryClient = next
    },
  }
})
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => fixtures.queryClient }))
vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (state: typeof fixtures.routerState) => unknown }) =>
    select(fixtures.routerState),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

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

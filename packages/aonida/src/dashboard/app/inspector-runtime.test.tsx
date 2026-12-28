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
    status: 'idle', isLoading: false,
    matches: [{ routeId: '/documents/$id', status: 'success' }],
  }
  const queryClient = { getQueryCache: () => cache }
  return { cache, routerState, queryClient }
})
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => fixtures.queryClient }))
vi.mock('@tanstack/react-router', () => ({ useRouterState: ({ select }: { select: (state: typeof fixtures.routerState) => unknown }) => select(fixtures.routerState) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { DashboardInspectorRuntime, queryLifecycle } from './inspector-runtime.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('summarizes query lifecycle without reading query identity or data', () => {
  expect(queryLifecycle({ getQueryCache: () => fixtures.cache })).toEqual({
    pending: 1, success: 1, error: 1, fetching: 1, paused: 1,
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

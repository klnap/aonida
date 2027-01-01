// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { createInstance } from 'i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import { en } from '../i18n/translations/en.js'
import { DropSurface } from './drop-surface.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const state = vi.hoisted(() => ({
  assigned: vi.fn(),
  tags: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

vi.mock('../api/dashboard-queries.js', () => ({
  useDashboardClient: () => ({ tags: state.tags }),
  useBootstrap: () => ({ data: { mutationsAllowed: true, permissions: ['tags:read', 'tags:assignments-read', 'tags:assign', 'tags:remove', 'tags:bulk'] } }),
}))
vi.mock('./dashboard-toast.js', () => ({ useDashboardToast: () => state.toast }))
vi.mock('./ui/sidebar.js', () => ({ useSidebar: () => ({ isMobile: false, state: 'expanded' }) }))

test('a collection drop opens Tags from Browse and reconciles a lost response with the same request ID', async () => {
  const { TagNavigation, TagDropHandle } = await import('./native-tags.js')
  let attempts = 0
  state.tags.mockImplementation(async (command: { action: string }) => {
    if (command.action === 'list') return {
      results: [{ id: 'tag_art', name: 'Art Deco', color: '#334455', description: null, parentId: null,
        createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' }],
      pagination: { nav: { pages: { next: null } } },
    }
    if (++attempts === 1) throw Object.assign(new DashboardRequestError(0, 'NETWORK', 'Connection lost.'), { outcome: 'unknown' })
    return { added: 1, unchanged: 0, undo: { receipt: 'receipt', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  })
  const element = document.createElement('div')
  const root = createRoot(element)
  const query = new QueryClient()
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { dashboard: en } } })
  const render = (expanded: Readonly<Record<string, boolean>>) => act(async () => root.render(
    <I18nextProvider i18n={i18n}><QueryClientProvider client={query}><DropSurface scope="collection">
      <TagNavigation expanded={expanded} onToggle={() => {}}>{null}</TagNavigation>
      <TagDropHandle resources={[{ model: 'articles', id: 'article_1' }]} />
    </DropSurface></QueryClientProvider></I18nextProvider>))
  document.body.append(element)
  try {
    await render({})
    const handle = [...element.querySelectorAll('button')].find(button => button.textContent?.includes('1 resources'))
    expect(handle).toBeTruthy()
    await act(async () => handle!.click())
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(element.querySelector('[data-slot="tabs-trigger"][data-active]')?.textContent).toBe('Tags')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    const target = element.querySelector<HTMLElement>('[data-drop-compatible]')
    expect(target).toBeTruthy()
    vi.spyOn(target!, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList)
    target!.scrollIntoView = vi.fn()
    await act(async () => handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    await act(async () => handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    const assignments = state.tags.mock.calls.map(([command]) => command).filter(command => command.action === 'assign')
    expect(assignments).toHaveLength(2)
    expect(assignments[0]).toEqual({
      action: 'assign', model: 'articles', documentIds: ['article_1'], ids: ['tag_art'], requestId: expect.stringMatching(/^\d{13}:[0-9a-f-]{36}$/),
    })
    expect(assignments[1]).toEqual(assignments[0])
    expect(state.toast.success).toHaveBeenCalledTimes(1)
    expect(state.toast.success.mock.calls[0]?.[0]).toMatchObject({ key: 'nativeTags.assignmentSummary', args: { added: 1, unchanged: 0 } })
    expect(state.toast.success.mock.calls[0]?.[1]).toMatchObject({ contextAction: { label: { key: 'common.actions.undo' } } })
  } finally {
    await act(async () => root.unmount())
    query.clear()
    element.remove()
    state.tags.mockReset()
    state.toast.success.mockClear()
    state.toast.info.mockClear()
  }
})

test('mixed collections and selections above 100 cannot submit an assignment', async () => {
  const { TagNavigation, TagDropHandle } = await import('./native-tags.js')
  state.tags.mockResolvedValue({
    results: [{ id: 'target', name: 'Target tag', color: '#334455', description: null, parentId: null,
      createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' }],
    pagination: { nav: { pages: { next: null } } },
  })
  const element = document.createElement('div')
  const root = createRoot(element)
  const query = new QueryClient()
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { dashboard: en } } })
  document.body.append(element)
  try {
    for (const resources of [
      [{ model: 'articles', id: 'article_1' }, { model: 'assets', id: 'asset_1' }],
      Array.from({ length: 101 }, (_, index) => ({ model: 'articles', id: String(index) })),
    ]) {
      await act(async () => root.render(
        <I18nextProvider i18n={i18n}><QueryClientProvider client={query}><DropSurface scope="collection">
          <TagNavigation expanded={{ 'tags:panel': true }} onToggle={() => {}}>{null}</TagNavigation>
          <div data-resource-source><TagDropHandle resources={resources} /></div>
        </DropSurface></QueryClientProvider></I18nextProvider>))
      const handle = element.querySelector<HTMLButtonElement>('[data-resource-source] [data-drop-handle]')!
      await act(async () => handle.click())
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
      const target = element.querySelector<HTMLElement>('[data-drop-compatible="false"]')!
      const rects = vi.spyOn(target, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList)
      target.scrollIntoView = vi.fn()
      const key = (key: string) => handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await act(async () => { key('ArrowDown') })
      expect(element.querySelector('[aria-atomic="true"]')?.textContent).toBe(en.nativeTags.limit)
      await act(async () => { key('Enter') })
      rects.mockRestore()
    }
    expect(state.tags.mock.calls.filter(([command]) => command.action === 'assign')).toHaveLength(0)
  } finally {
    await act(async () => root.unmount())
    query.clear()
    element.remove()
    state.tags.mockReset()
  }
})

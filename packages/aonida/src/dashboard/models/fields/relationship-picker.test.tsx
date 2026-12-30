// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import { RelatedDocuments, RelationshipPicker } from './relationship-picker.js'

const fixtures = vi.hoisted(() => ({
  client: { listDocuments: vi.fn(), resolveSearchReferences: vi.fn() },
  bootstrap: { accessScope: 'first', locales: ['en'], defaultLocale: 'en', models: [{ id: 'authors', label: 'Author', titleField: 'name', fields: [], searchable: true }] },
}))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../extensions/model-contributions.js', () => ({ useModelContributions: () => ({}) }))
vi.mock('../../api/dashboard-queries.js', () => ({
  useDashboardClient: () => fixtures.client,
  useBootstrap: () => ({ data: fixtures.bootstrap }),
  dashboardAccessScope: (bootstrap: { accessScope: string }) => bootstrap.accessScope,
}))
vi.mock('../../components/dashboard-toast.js', () => ({ useDashboardToast: () => ({ error: vi.fn(), info: vi.fn() }) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

test('relationship search isolates late results and cached options across access changes', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = deferred<{ results: { id: string; name: string }[]; pagination: false }>()
  const second = deferred<{ results: { id: string; name: string }[]; pagination: false }>()
  const third = deferred<{ results: { id: string; name: string }[]; pagination: false }>()
  fixtures.client.listDocuments.mockReset().mockImplementation((_model, request) => {
    if (request.search === 'old') return first.promise
    if (request.search === 'new') return fixtures.client.listDocuments.mock.calls.filter(call => call[1].search === 'new').length === 1 ? second.promise : third.promise
    return Promise.resolve({ results: [], pagination: false })
  })
  let value: string | null = null
  const changed = vi.fn(next => { value = next })
  const render = () => root.render(
    <QueryClientProvider client={queryClient}>
      <RelationshipPicker client={fixtures.client as never} model="authors" label={fixtures.bootstrap.models[0]!.label}
        value={value} onChange={changed} />
    </QueryClientProvider>,
  )
  const search = async (term: string) => {
    const input = element.querySelector('input[type="search"]') ?? element.querySelector('input')
    expect(input).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, term)
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => new Promise(resolve => setTimeout(resolve, 250)))
  }
  try {
    await act(async () => render())
    await search('old')
    expect(fixtures.client.listDocuments).toHaveBeenCalledWith('authors', expect.objectContaining({ search: 'old' }), expect.anything())
    await search('new')
    expect(fixtures.client.listDocuments).toHaveBeenCalledWith('authors', expect.objectContaining({ search: 'new' }), expect.anything())
    await act(async () => { second.resolve({ results: [{ id: 'author-new', name: 'New result' }], pagination: false }); await second.promise })
    await expect.poll(() => element.textContent).toContain('New result')
    await act(async () => { first.resolve({ results: [{ id: 'author-old', name: 'Stale result' }], pagination: false }); await first.promise })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(element.textContent).toContain('New result')
    expect(element.textContent).not.toContain('Stale result')
    fixtures.client.resolveSearchReferences.mockResolvedValue({ references: [] })
    await act(async () => element.querySelector<HTMLElement>('[role="radio"]')!.click())
    expect(value).toBe('author-new')
    fixtures.bootstrap.accessScope = 'second'
    await act(async () => render())
    expect(fixtures.client.listDocuments).toHaveBeenCalledTimes(4)
    expect(element.textContent).not.toContain('New result')
    await act(async () => { third.resolve({ results: [], pagination: false }); await third.promise })
    await expect.poll(() => queryClient.isFetching()).toBe(0)
    await expect.poll(() => element.textContent).toContain('editor.relationships.targetUnavailable')
    await expect.poll(() => element.textContent).not.toContain('New result')
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
    fixtures.bootstrap.accessScope = 'first'
  }
})

test('relationship search ignores a delayed result from the previous access scope', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const previousScope = deferred<{ results: { id: string; name: string }[]; pagination: false }>()
  const currentScope = deferred<{ results: { id: string; name: string }[]; pagination: false }>()
  fixtures.client.listDocuments.mockReset().mockImplementation((_model, request) => {
    if (request.search !== 'authors') return Promise.resolve({ results: [], pagination: false })
    return fixtures.bootstrap.accessScope === 'first' ? previousScope.promise : currentScope.promise
  })
  const render = () => root.render(
    <QueryClientProvider client={queryClient}>
      <RelationshipPicker client={fixtures.client as never} model="authors" label={fixtures.bootstrap.models[0]!.label}
        value={null} onChange={vi.fn()} />
    </QueryClientProvider>,
  )
  const search = async () => {
    const input = element.querySelector('input[type="search"]') ?? element.querySelector('input')
    expect(input).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'authors')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => new Promise(resolve => setTimeout(resolve, 250)))
  }
  try {
    fixtures.bootstrap.accessScope = 'first'
    await act(async () => render())
    await search()
    expect(fixtures.client.listDocuments).toHaveBeenCalledTimes(2)

    fixtures.bootstrap.accessScope = 'second'
    await act(async () => render())
    expect(fixtures.client.listDocuments).toHaveBeenCalledTimes(3)
    await act(async () => {
      currentScope.resolve({ results: [{ id: 'current-author', name: 'Current scope result' }], pagination: false })
      await currentScope.promise
    })
    await expect.poll(() => element.textContent).toContain('Current scope result')
    await act(async () => {
      previousScope.resolve({ results: [{ id: 'previous-author', name: 'Previous scope result' }], pagination: false })
      await previousScope.promise
    })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(element.textContent).toContain('Current scope result')
    expect(element.textContent).not.toContain('Previous scope result')
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
    fixtures.bootstrap.accessScope = 'first'
  }
})

test.each(['permission', 'scope'])('relationship preview rechecks %s after its action menu opens', async change => {
  const element = document.body.appendChild(document.createElement('div'))
  const root = createRoot(element)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let peekPermission = () => true
  const open = vi.fn()
  fixtures.client.listDocuments.mockReset().mockResolvedValue({ results: [], pagination: false })
  fixtures.client.resolveSearchReferences.mockReset().mockResolvedValue({
    references: [{ model: 'authors', id: 'author-1', available: true, title: 'Ada' }],
  })
  const render = () => root.render(
    <QueryClientProvider client={queryClient}>
      <RelatedDocuments.Provider value={{
        canCreate: () => false,
        canEdit: () => false,
        canPeek: peekPermission,
        open,
      }}>
        <RelationshipPicker client={fixtures.client as never} model="authors" label={fixtures.bootstrap.models[0]!.label}
          multiple ordered value={['author-1']} onChange={vi.fn()} />
      </RelatedDocuments.Provider>
    </QueryClientProvider>,
  )
  try {
    await act(async () => render())
    await expect.poll(() => element.textContent).toContain('Ada')
    await act(async () => element.querySelector<HTMLElement>('[data-list-item-action]')!.click())
    await expect.poll(() => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .some(item => item.textContent?.includes('common.actions.peek'))).toBe(true)
    const menuItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find(item => item.textContent?.includes('common.actions.peek'))!

    const pendingFrames: FrameRequestCallback[] = []
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      pendingFrames.push(callback)
      return pendingFrames.length
    })
    try {
      await act(async () => {
        menuItem.click()
        await Promise.resolve()
      })
      pendingFrames.splice(0).forEach(callback => callback(performance.now()))
      expect(open).toHaveBeenCalledTimes(1)

      await act(async () => element.querySelector<HTMLElement>('[data-list-item-action]')!.click())
      await expect.poll(() => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .some(item => item.textContent?.includes('common.actions.peek'))).toBe(true)
      const secondMenuItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find(item => item.textContent?.includes('common.actions.peek'))!
      secondMenuItem.click()
      if (change === 'permission') peekPermission = () => false
      else fixtures.bootstrap.accessScope = 'second'
      await act(async () => render())
      pendingFrames.splice(0).forEach(callback => callback(performance.now()))
      expect(open).toHaveBeenCalledTimes(1)
    } finally {
      requestFrame.mockRestore()
      fixtures.bootstrap.accessScope = 'first'
    }
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
    element.remove()
  }
})

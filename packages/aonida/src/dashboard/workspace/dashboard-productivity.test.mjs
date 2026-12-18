import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { DashboardClientContext } from '../api/dashboard-queries.js'
import { DashboardExtensionsContext } from '../extensions/dashboard-actions.js'
import { workspacePreferenceScope } from './workspace-preferences.js'
import { useDashboardProductivity } from './dashboard-productivity.js'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }))
const article = { id: 'articles', label: 'Articles', publishing: true, singleton: false }
const media = { id: 'images', upload: {}, singleton: false }
const models = [
  article,
  media,
  { id: 'hidden', access: { read: false } },
  { id: 'draftOnly', publishing: false, singleton: false },
]
const endpoint = '/admin'
const scope = workspacePreferenceScope(endpoint, 'editor')
const ref = { model: 'articles', id: 'one', locale: 'pl' }
const result = { ...ref, stage: 'draft', available: true, title: 'One' }
const storage = new Map()
afterEach(() => {
  storage.clear()
  vi.unstubAllGlobals()
})

function open({
  bootstrap = {},
  options = {},
  actions = [],
  references,
  resolveSearchReferences = vi.fn(),
} = {}) {
  vi.stubGlobal('localStorage', {
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  })
  const navigate = vi.fn()
  const query = new QueryClient()
  if (references)
    query.setQueryData(
      ['dashboard', 'search-references', scope, 'draft', 'pl', false, [ref]],
      references,
    )
  let state
  function Shell() {
    state = useDashboardProductivity({
      bootstrap: {
        workspaceIdentity: 'editor',
        dashboardSearch: true,
        mutationsAllowed: true,
        models,
        ...bootstrap,
      },
      stage: 'draft',
      surface: 'document',
      model: article,
      documentId: 'one',
      openedId: 'one',
      pathname: '/articles/one',
      locale: 'pl',
      navigationLocale: 'pl',
      allLocales: false,
      canFavorite: true,
      destinations: [{ id: 'home', label: 'Home', value: { kind: 'home' } }],
      navigate,
      ...options,
    })
    return null
  }
  renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client: query },
      h(
        DashboardClientContext.Provider,
        { value: { recoveryEndpoint: endpoint, resolveSearchReferences } },
        h(DashboardExtensionsContext.Provider, { value: [{ id: 'tools', actions }] }, h(Shell)),
      ),
    ),
  )
  return { ...state, navigate }
}
test('search navigation enforces model availability, perspective, singleton identity and asset kind', () => {
  const { overlay, navigate } = open()
  const document = { ...result, singleton: false }
  for (const patch of [
    { stage: 'published' },
    { model: 'images' },
    { model: 'hidden' },
    { singleton: true },
    { model: 'missing' },
  ])
    overlay.onDocument({ ...document, ...patch })
  overlay.onMedia({ model: 'articles', id: 'one' })
  overlay.onMedia({ model: 'missing', id: 'unavailable' })
  expect(navigate).not.toHaveBeenCalled()
  overlay.onDocument(document)
  overlay.onMedia({ model: 'images', id: 'photo' })
  expect(navigate.mock.calls).toEqual([
    [{ kind: 'model', model: 'articles', singleton: false, id: 'one' }],
    [{ kind: 'asset', model: 'images', id: 'photo' }],
  ])
  const published = open({
    bootstrap: { models: [...models, { id: 'publishedMedia', publishing: true, upload: {} }] },
    options: { stage: 'published' },
  })
  published.overlay.onDocument({ ...document, model: 'draftOnly', stage: 'published' })
  published.overlay.onMedia({ model: 'publishedMedia', id: 'photo' })
  expect(published.navigate).not.toHaveBeenCalled()
  const disabled = open({ bootstrap: { dashboardSearch: false } })
  disabled.overlay.onDocument(document)
  disabled.overlay.onMedia({ model: 'images', id: 'photo' })
  expect(disabled.navigate).not.toHaveBeenCalled()
})
test('write commands disappear for read-only contexts and recheck availability before invocation', () => {
  const run = vi.fn()
  let permitted = true
  const actions = [
    {
      id: 'save',
      contexts: ['document'],
      requires: 'write',
      available: () => permitted,
      label: 'save',
      run,
    },
  ]
  for (const context of [
    { bootstrap: { mutationsAllowed: false } },
    { options: { stage: 'published' } },
    { options: { openedId: undefined } },
    { options: { surface: 'collection' } },
  ]) {
    expect(open({ ...context, actions }).workspace.actions.map((item) => item.id)).not.toContain(
      'tools:save',
    )
  }
  const command = open({ actions }).workspace.actions.find((item) => item.id === 'tools:save')
  command.run()
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ documentId: 'one', model: 'articles', locale: 'pl', canWrite: true }),
  )
  permitted = false
  command.run()
  expect(run).toHaveBeenCalledTimes(1)
})
test('favorite writes stay scoped to the endpoint and user and are reversible from another shell', () => {
  const favorite = (view) => view.workspace.actions.find((item) => item.id === 'favorite')
  favorite(open()).run()
  expect(JSON.parse(storage.get(scope)).favorites).toEqual([ref])
  expect(open({ bootstrap: { workspaceIdentity: 'second' } }).favorites).toEqual([])
  expect(favorite(open({ bootstrap: { workspaceIdentity: undefined } }))).toBeUndefined()
  expect(favorite(open({ options: { openedId: undefined } }))).toBeUndefined()
  expect(favorite(open({ bootstrap: { dashboardSearch: false } }))).toBeUndefined()
  const second = open({ references: [result] })
  expect(second.favorites.map((item) => item.reference)).toEqual([ref])
  second.favorites[0].remove()
  expect(JSON.parse(storage.get(scope)).favorites).toEqual([])
})
test('unresolved, inaccessible and stale references cannot become navigation commands', () => {
  storage.set(scope, JSON.stringify({ favorites: [ref, { model: 'hidden' }], recents: [ref] }))
  expect(open().favoriteStatus).toBe('loading')
  expect(open({ bootstrap: { dashboardSearch: false } }).recentStatus).toBe('unavailable')
  for (const patch of [
    { available: false },
    { id: 'other' },
    { stage: 'published' },
    { model: 'other' },
    { title: '' },
  ]) {
    const view = open({ references: [{ ...result, ...patch }] })
    expect(view.favoriteStatus).toBe('ready')
    expect(view.favorites).toEqual([])
    expect(view.recents).toEqual([])
  }
})
test('a late recent lookup cannot supersede explicit navigation even if transport ignores cancellation', async () => {
  storage.set(scope, JSON.stringify({ recents: [ref] }))
  for (const kind of ['document', 'media', 'home', 'shortcut', 'close', 'unchanged']) {
    const pending = Promise.withResolvers()
    const resolveSearchReferences = vi.fn(() => pending.promise)
    const { recents, navigate, overlay } = open({ references: [result], resolveSearchReferences })
    recents[0].run()
    const [input, signal] = resolveSearchReferences.mock.calls[0]
    expect(input).toMatchObject({ ids: [ref], stage: 'draft', locale: 'pl' })
    if (kind === 'document') overlay.onDocument({ ...result, id: 'two', singleton: false })
    if (kind === 'media') overlay.onMedia({ model: 'images', id: 'photo' })
    if (kind === 'home') overlay.destinations[0].run()
    if (kind === 'shortcut') overlay.shortcuts.find((entry) => entry.id === 'home').run()
    if (kind === 'close') overlay.onClose()
    pending.resolve({ references: [result] })
    await pending.promise
    expect(signal.aborted, kind).toBe(kind !== 'unchanged')
    const expected = {
      document: ['two'],
      media: ['photo'],
      home: ['home'],
      shortcut: ['home'],
      close: [],
      unchanged: ['one'],
    }
    expect(
      navigate.mock.calls.map(([value]) => value.id ?? value.kind),
      kind,
    ).toEqual(expected[kind])
  }
})

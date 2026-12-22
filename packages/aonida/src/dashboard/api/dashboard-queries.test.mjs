import { QueryObserver } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import { DashboardClient } from './client.js'
import {
  bootstrapKey,
  collectionOptions,
  createDashboardQueryClient,
  dashboardAccessScope,
  retireDashboardQueries,
  documentOptions,
  editorialFeedKey,
  prefetchDocument,
  prefetchCollection,
  prefetchMedia,
  refreshEditorialFeed,
  refreshMediaQueries,
  refreshWorkspaceSearch,
} from './dashboard-queries.js'
import { mediaQueryKey, mediaUsageKey } from './media-state.js'

function workspace(client, models = []) {
  const queryClient = createDashboardQueryClient()
  queryClient.setQueryData(bootstrapKey, { models, locales: ['en', 'pl'], defaultLocale: 'en' })
  return { client, queryClient }
}
const article = {
  id: 'article',
  publishing: true,
  localization: 'field',
  fields: [{ name: 'headline', previousName: 'title' }],
}
test('delayed document reads coalesce within one view and cannot replace another locale, stage or singleton', async () => {
  const gate = Promise.withResolvers()
  const client = {
    getDocument: vi.fn(async (model, id, locale, signal, stage, all) =>
      id === 'first' && locale === 'en' && stage === 'draft' && !all
        ? gate.promise
        : { model, id, locale, stage, all },
    ),
    getSingleton: vi.fn(async () => ({ singleton: true })),
  }
  const { queryClient } = workspace(client)
  const options = (id, locale = 'en', stage = 'draft', all = false) =>
    documentOptions(client, 'article', id, locale, stage, all)
  const first = options('first')
  const pending = [queryClient.fetchQuery(first), queryClient.fetchQuery(first)]
  const others = [
    options('second'),
    options('first', 'pl'),
    options('first', 'en', 'published'),
    options('first', 'en', 'draft', true),
    options(undefined),
  ]
  const views = await Promise.all(others.map((o) => queryClient.fetchQuery(o)))
  expect(views).toMatchObject([
    { id: 'second' },
    { locale: 'pl' },
    { stage: 'published' },
    { all: true },
    { singleton: true },
  ])
  gate.resolve({ id: 'first' })
  expect(await Promise.all(pending)).toEqual([{ id: 'first' }, { id: 'first' }])
  expect(others.map((o) => queryClient.getQueryData(o.queryKey))).toEqual(views)
  expect(client.getDocument).toHaveBeenCalledTimes(5)
  queryClient.clear()
})
test('navigation skips forbidden perspectives, unsupported languages and incompatible routes', async () => {
  const client = {
    getDocument: vi.fn(async () => ({})),
    getSingleton: vi.fn(async () => ({})),
    listDocuments: vi.fn(async () => ({})),
  }
  const context = workspace(client, [
    { ...article, effectiveLocales: ['pl'], access: { published: false } },
    { ...article, id: 'hidden', access: { read: false } },
    { ...article, id: 'home', singleton: true },
  ])
  for (const [model, id, search] of [
    ['article', 'id', { locale: 'en' }],
    ['article', 'id', { locale: 'pl', stage: 'published' }],
    ['hidden', 'id', {}],
    ['home', 'id', {}],
    ['article', undefined, {}],
    ['missing', 'id', {}],
  ])
    prefetchDocument(context, model, id, search)
  prefetchCollection(context, 'home', {}, false)
  for (const request of Object.values(client)) expect(request).not.toHaveBeenCalled()
  prefetchDocument(context, 'home', undefined, { locale: 'pl' })
  expect(client.getSingleton).toHaveBeenCalledWith(
    'home',
    'pl',
    expect.any(AbortSignal),
    'draft',
    false,
  )
  prefetchCollection(
    context,
    'article',
    { locale: 'all', filters: { title: 'A' }, sort: '-title', translation: 'missing' },
    false,
  )
  expect(client.listDocuments).toHaveBeenCalledWith(
    'article',
    expect.objectContaining({
      locale: 'pl',
      allLocales: true,
      filters: { headline: 'A' },
      sort: '-headline',
      translation: 'missing',
    }),
    expect.any(AbortSignal),
  )
  context.queryClient.clear()
})
test('refresh cancels a stale editorial feed before a newer response populates the cache', async () => {
  const { queryClient } = workspace({})
  const gate = Promise.withResolvers()
  const key = [...editorialFeedKey, 'activity']
  let observed
  const pending = queryClient
    .fetchQuery({
      queryKey: key,
      queryFn: ({ signal }) => {
        observed = signal
        return gate.promise
      },
    })
    .catch(() => undefined)
  await refreshEditorialFeed(queryClient)
  expect(observed.aborted).toBe(true)
  queryClient.setQueryData(key, ['new'])
  gate.resolve(['old'])
  await pending
  expect(queryClient.getQueryData(key)).toEqual(['new'])
  queryClient.clear()
})
test('media usage, asset changes and workspace search invalidate only dependent results', async () => {
  const client = { mediaCatalog: vi.fn(async () => ({ items: [] })) }
  const context = workspace(client, [article, { ...article, id: 'images', upload: {} }])
  const { queryClient } = context
  prefetchMedia(context, { minBytes: 80, maxBytes: 40 })
  expect(client.mediaCatalog).not.toHaveBeenCalled()
  prefetchMedia(context, { q: 'cats', kind: 'image' })
  expect(client.mediaCatalog).toHaveBeenCalledWith(
    expect.objectContaining({ model: ['images'], search: 'cats', kinds: ['image'] }),
    expect.any(AbortSignal),
  )
  const keys = [
    mediaUsageKey,
    mediaQueryKey,
    ['dashboard', 'global-search'],
    ['dashboard', 'search-references'],
    bootstrapKey,
  ].map((k) => [...k, 'item'])
  keys.forEach((key) => queryClient.setQueryData(key, []))
  const stale = () => keys.map((key) => queryClient.getQueryState(key).isInvalidated)
  refreshMediaQueries(queryClient)
  expect(stale()).toEqual([true, false, false, false, false])
  await refreshWorkspaceSearch(queryClient)
  expect(stale()).toEqual([true, false, true, true, false])
  refreshMediaQueries(queryClient, true)
  expect(stale()).toEqual([true, true, true, true, false])
  queryClient.clear()
})

test('identity and permission changes retire pending reads and isolate a new workspace', async () => {
  const identity = { workspaceIdentity: 'a', permissions: ['write', 'read'] }
  const scope = dashboardAccessScope(identity)
  expect(dashboardAccessScope({ ...identity, permissions: ['read', 'write'] })).toBe(scope)
  expect(dashboardAccessScope({ ...identity, permissions: ['read'] })).not.toBe(scope)
  expect(dashboardAccessScope({ ...identity, workspaceIdentity: 'b' })).not.toBe(scope)
  expect(dashboardAccessScope({ ...identity, sessionRow: 'next' })).not.toBe(scope)
  const old = createDashboardQueryClient()
  const fresh = createDashboardQueryClient()
  const deferred = Promise.withResolvers()
  let signal
  const getDocument = vi.fn((_model, _id, _locale, abort) => { signal = abort; return deferred.promise })
  const options = documentOptions({ getDocument }, 'article', '1', 'pl', 'draft', false)
  const pending = Promise.allSettled([old.fetchQuery(options), old.fetchQuery(options)])
  expect(getDocument).toHaveBeenCalledTimes(1)
  retireDashboardQueries(old)
  expect(signal.aborted).toBe(true)
  deferred.resolve({ title: 'private' })
  await pending
  expect(old.getQueryData(options.queryKey)).toBeUndefined()
  expect(fresh.getQueryData(options.queryKey)).toBeUndefined()
})

test('cold navigation waits, exposes a denial once and still permits explicit recovery', async () => {
  const denied = Object.assign(new Error('Forbidden'), { status: 403 })
  const client = { getDocument: vi.fn().mockRejectedValueOnce(denied).mockResolvedValue({ id: 'one' }) }
  const context = workspace(client, [article])
  const open = () => prefetchDocument(context, 'article', 'one', { locale: 'en' })
  const pending = open()
  expect(pending).toBeInstanceOf(Promise)
  await pending
  const observer = new QueryObserver(context.queryClient, documentOptions(client, 'article', 'one', 'en', 'draft', false))
  const unsubscribe = observer.subscribe(() => {})
  expect(observer.getCurrentResult().error).toBe(denied)
  expect(client.getDocument).toHaveBeenCalledTimes(1)
  expect((await observer.refetch()).data).toEqual({ id: 'one' })
  expect(open()).toBeUndefined()
  expect(client.getDocument).toHaveBeenCalledTimes(2)
  unsubscribe()
  context.queryClient.clear()
})

test('collection observer replay dispatches once and still cancels when the last reader leaves', async () => {
  const request = Promise.withResolvers()
  const fetcher = vi.fn(() => request.promise)
  const client = new DashboardClient('/api/admin', fetcher)
  const queries = createDashboardQueryClient()
  const options = collectionOptions(client, 'loan', {}, undefined, false, undefined)
  const observer = new QueryObserver(queries, options)
  // StrictMode subscribes, disconnects and reconnects within one effect flush.
  observer.subscribe(() => {})()
  const leave = observer.subscribe(() => {})
  const leaveSecond = new QueryObserver(queries, options).subscribe(() => {})
  await Promise.resolve()
  expect(fetcher).toHaveBeenCalledTimes(1)
  const { signal } = fetcher.mock.calls[0][1]
  leave()
  expect(signal.aborted).toBe(false)
  leaveSecond()
  expect(signal.aborted).toBe(true)
  request.reject(signal.reason)
  queries.clear()
})

test('rapid search and page changes skip retired reads and preserve a fresh return to the list', async () => {
  const request = Promise.withResolvers()
  const fetcher = vi.fn(() => request.promise)
  const client = new DashboardClient('/api/admin', fetcher)
  const queries = createDashboardQueryClient()
  const options = (q, page) => collectionOptions(client, 'loan', { q, page }, undefined, false, undefined)
  const first = options('', 1)
  queries.setQueryData(first.queryKey, { results: [] })
  const observer = new QueryObserver(queries, first)
  const leave = observer.subscribe(() => {})
  observer.setOptions(options('a', 1))
  observer.setOptions(options('ab', 1))
  observer.setOptions(options('ab', 2))
  await Promise.resolve()
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, { signal }] = fetcher.mock.calls[0]
  const params = new URL(url, 'https://example.test').searchParams
  expect(params.get('q')).toBe('ab')
  expect(JSON.parse(params.get('pagination')).page).toBe(2)
  observer.setOptions(first)
  expect(signal.aborted).toBe(true)
  request.reject(signal.reason)
  await Promise.resolve()
  expect(observer.getCurrentResult().data).toEqual({ results: [] })
  expect(fetcher).toHaveBeenCalledTimes(1)
  leave()
  queries.clear()
})

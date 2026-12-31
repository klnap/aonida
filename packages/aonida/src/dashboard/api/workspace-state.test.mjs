import { expect, test, vi, afterEach } from 'vite-plus/test'
import { normalizeMediaView, mediaCatalogOptions, mediaViewExpression } from './media-state.js'
import {
  collectionOptions,
  documentOptions,
  collectionFilterPerspective,
  collectionTranslation,
  perspectiveFilterExpression,
  refreshMediaQueries,
  refreshWorkspaceSearch,
  createDashboardQueryClient,
} from './dashboard-queries.js'
import {
  readSavedViews,
  prepareSavedView,
  legacySavedViewKey,
} from '../models/components/saved-views.js'
import { collectionEditable, valueFromInput } from '../models/components/collection-editing.js'

afterEach(() => vi.unstubAllGlobals())
const signal = new AbortController().signal

test('media picker clamps navigation to permitted collections and kinds and includes the final UTC day', async () => {
  const state = normalizeMediaView({
    page: '2',
    kind: 'video',
    collection: 'private',
    q: 'bird\0s',
    from: '2024-02-28',
    to: '2024-02-29',
    minBytes: '0',
    maxBytes: '100',
    view: 'grid',
    sort: 'filename',
  })
  const client = { mediaCatalog: vi.fn() }
  const denied = mediaCatalogOptions(client, state, ['photos'], ['image'])
  expect(denied.options.enabled).toBe(false)
  expect(denied.options.queryKey.at(-1).model).toEqual(['private'])
  const { options } = mediaCatalogOptions(client, { ...state, collection: 'photos' }, ['photos'], ['image'])
  expect(options.enabled).toBe(true)
  await options.queryFn({ signal })
  expect(client.mediaCatalog).toHaveBeenCalledWith(
    {
      model: ['photos'],
      kinds: ['image'],
      search: 'birds',
      sort: 'filename',
      pagination: { mode: 'page', limit: 24, page: 2, total: true },
      minBytes: 0,
      maxBytes: 100,
      from: '2024-02-28T00:00:00.000Z',
      to: '2024-03-01T00:00:00.000Z',
    },
    signal,
  )
  expect(
    normalizeMediaView({
      from: '2025-02-29',
      to: 'tomorrow',
      maxBytes: '1e5',
      minBytes: -1,
      page: '10001',
      kind: 'unknown',
      collection: '../a',
      sort: 'bad',
    }),
  ).toEqual({})
  const picker = mediaCatalogOptions(client, { ...state, collection: 'photos' }, ['photos'], ['image'], { after: 'next' })
  await picker.options.queryFn({ signal })
  expect(client.mediaCatalog).toHaveBeenLastCalledWith(expect.objectContaining({
    pagination: { mode: 'cursor', limit: 24, after: 'next' },
  }), signal)
  expect(mediaCatalogOptions(client, state, []).options.enabled).toBe(false)
  for (const change of [{ minBytes: 101 }, { to: '2024-02-01' }])
    expect(mediaCatalogOptions(client, { ...state, collection: 'photos', ...change }, ['photos']).options.enabled).toBe(
      false,
    )
})

test('fixed picker constraints apply to each alternative in a media filter', () => {
  const first = { field: 'filename', operator: 'contains', value: 'bird' }
  const second = { ...first, value: 'cat' }
  const expression = mediaViewExpression(
    { filterExpression: [first, { ...second, join: 'or' }], minBytes: 0 },
    'photos',
    'image',
  )
  const fixed = [
    { field: 'collection', operator: 'eq', value: 'photos' },
    { field: 'kind', operator: 'eq', value: 'image' },
    { field: 'size', operator: 'gte', value: '0' },
  ]
  expect(expression).toEqual([
    ...fixed,
    first,
    { ...fixed[0], join: 'or' },
    ...fixed.slice(1),
    second,
  ])
})

test('published and unlocalized views drop unavailable status filters while preserving independent alternatives', () => {
  const model = { localization: 'none', publishing: true }
  const perspective = collectionFilterPerspective(model, 'published')
  const title = { field: 'title', operator: 'contains', value: 'news' }
  const expression = [
    { field: '$publication', operator: 'eq', value: 'draft' },
    title,
    { field: '$translation', operator: 'eq', value: 'missing', join: 'or' },
    { ...title, value: 'events' },
  ]
  expect(perspectiveFilterExpression(expression, perspective)).toEqual([
    title,
    { ...title, value: 'events', join: 'or' },
  ])
  expect(collectionTranslation(model, 'missing')).toBeUndefined()
  expect(
    collectionTranslation({ localization: 'field', publishing: false }, 'published'),
  ).toBeUndefined()
  expect(collectionTranslation({ localization: 'field', publishing: false }, 'missing')).toBe(
    'missing',
  )
})

test('cache isolation follows document identity, locale, stage and workspace, including singletons', async () => {
  const client = { getDocument: vi.fn(), getSingleton: vi.fn(), listDocuments: vi.fn() }
  const cache = createDashboardQueryClient()
  try {
    for (const [id, locale, stage, all] of [
      ['one', 'en', 'draft', false],
      ['one', 'fr', 'draft', false],
      ['one', 'en', 'published', false],
      ['one', 'en', 'draft', true],
      ['two', 'en', 'draft', false],
      [undefined, 'en', 'draft', false],
    ]) {
      const options = documentOptions(client, 'news', id, locale, stage, all)
      expect(cache.getQueryData(options.queryKey)).toBeUndefined()
      cache.setQueryData(options.queryKey, { id, locale, stage })
      await options.queryFn({ signal })
      if (id)
        expect(client.getDocument).toHaveBeenLastCalledWith('news', id, locale, signal, stage, all)
      else expect(client.getSingleton).toHaveBeenCalledWith('news', locale, signal, stage, all)
    }
    const search = {
      stage: 'published',
      publication: 'modified',
      page: 3,
      sort: 'title',
      q: 'policy',
    }
    const options = collectionOptions(client, 'news', search, 'en', false, 'exists')
    await options.queryFn({ signal })
    expect(client.listDocuments).toHaveBeenCalledWith(
      'news',
      expect.objectContaining({
        publication: undefined,
        translation: 'exists',
        search: 'policy',
        pagination: { mode: 'page', page: 3, limit: 20, total: true },
        sort: 'title',
        locale: 'en',
        stage: 'published',
      }),
      signal,
    )
  } finally {
    cache.clear()
  }
})

test('reference edits invalidate usage and search without evicting catalog results until the asset changes', async () => {
  const cache = createDashboardQueryClient()
  const key = (name) => ['dashboard', name, { id: 'asset' }]
  const stale = (name) => cache.getQueryState(key(name)).isInvalidated
  try {
    for (const name of ['media', 'media-usage', 'search-references', 'global-search', 'document'])
      cache.setQueryData(key(name), ['cached'])
    refreshMediaQueries(cache)
    expect(stale('media-usage')).toBe(true)
    expect(stale('media')).toBe(false)
    await refreshWorkspaceSearch(cache)
    expect(stale('search-references')).toBe(true)
    expect(stale('global-search')).toBe(true)
    refreshMediaQueries(cache, true)
    expect(stale('media')).toBe(true)
    expect(stale('document')).toBe(false)
  } finally {
    cache.clear()
  }
})

test('saved views migrate renamed fields once, preserving explicit new preferences and actor isolation', () => {
  const fields = [{ name: 'title', previousName: 'headline', type: 'text', dataType: 'string' }]
  const origin = 'https://editor.example'
  vi.stubGlobal('window', { location: { origin } })
  const legacy = legacySavedViewKey(origin + '/api/admin', 'local:admin', 'news')
  expect(legacy).toBeTruthy()
  expect(legacySavedViewKey(origin + '/api/admin', 'other', 'news')).toBeUndefined()
  expect(legacySavedViewKey(origin + '/other', 'local:admin', 'news')).toBeUndefined()
  const view = {
    id: 'mine',
    name: 'My news',
    state: {
      sort: '-headline',
      filters: { headline: 'old', title: 'new' },
      columnOrder: ['headline', 'title'],
      columnVisibility: { headline: false, title: true },
      filterExpression: [{ field: 'headline', operator: 'contains', value: 'article' }],
    },
  }
  const storage = new Map([
    [legacy, JSON.stringify([view, null, { ...view, id: 'bad/id' }, { ...view, name: ' ' }])],
  ])
  vi.stubGlobal('localStorage', { getItem: (key) => storage.get(key) ?? null })
  const { views, needsMigration } = readSavedViews('local', 'news', legacy, fields)
  expect(needsMigration).toBe(true)
  expect(views).toMatchObject([
    {
      state: {
        sort: '-title',
        filters: { title: 'new' },
        columnOrder: ['title'],
        columnVisibility: { title: true },
        filterExpression: [{ field: 'title' }],
      },
    },
  ])
  storage.set('tbd-studio:local:news:saved-views:v2', JSON.stringify(views))
  expect(readSavedViews('local', 'news', legacy, fields)).toEqual({ views, needsMigration: false })
  expect(readSavedViews('other', 'news').views).toEqual([])
})

test('a removed OR operand invalidates the entire saved expression and warns before applying', () => {
  const state = {
    q: 'news',
    sort: 'removed',
    columnOrder: ['title', 'removed'],
    columnVisibility: { removed: true, title: false },
    publication: 'modified',
    translation: 'published',
    filterExpression: [
      { field: 'title', operator: 'contains', value: 'a' },
      { field: 'removed', operator: 'contains', value: 'b', join: 'or' },
    ],
  }
  const result = prepareSavedView(
    { state },
    [{ name: 'title', type: 'text', dataType: 'string' }],
    collectionFilterPerspective({ publishing: false, localization: 'none' }, 'draft'),
    ['title'],
  )
  expect(result.criteriaUnavailable).toBe(true)
  expect(result.state).toEqual({
    q: 'news',
    columnOrder: ['title'],
    columnVisibility: { title: false },
  })
})

test('saved views warn before dropping an operator unsupported by its current field', () => {
  const state = {
    q: 'news',
    filterExpression: [{ field: 'score', operator: 'contains', value: '10' }],
  }
  const result = prepareSavedView(
    { state },
    [{ name: 'score', type: 'integer', dataType: 'number' }],
    collectionFilterPerspective({ publishing: false, localization: 'none' }, 'draft'),
    ['score'],
  )
  expect(result).toEqual({ state: { q: 'news' }, criteriaUnavailable: true })
})

test('bulk editing excludes unsafe fields and rejects ambiguous or invalid values', () => {
  const title = { type: 'text' }
  expect(collectionEditable(title)).toBe(true)
  for (const field of [
    { unique: true },
    { hasMany: true },
    { admin: { condition: {} } },
    { trackChanges: false },
    { type: 'relationship' },
  ])
    expect(collectionEditable({ ...title, ...field })).toBe(false)
  const parse = (type, value) =>
    valueFromInput({ type }, value, {
      finiteNumber: { key: 'number' },
      chooseBoolean: { key: 'boolean' },
      validDateTime: { key: 'date' },
      enterValue: { key: 'required' },
    })
  expect(parse('checkbox', 'false')).toBe(false)
  expect(parse('number', ' -1.50 ')).toBe(-1.5)
  expect(parse('text', '')).toBe('')
  expect(parse('datetime', '2026-01-01T01:30:00+02:00')).toBe('2025-12-31T23:30:00.000Z')
  for (const [type, value] of [
    ['checkbox', '0'],
    ['number', ' '],
    ['number', '1e500'],
    ['datetime', 'broken'],
    ['select', ''],
  ])
    expect(() => parse(type, value)).toThrow()
})

test.each([
  [{ publication: 'modified' }, { publishing: true, localization: 'field' }, 'published'],
  [{ publication: 'draft' }, { publishing: false, localization: 'field' }, 'draft'],
  [{ translation: 'exists' }, { publishing: true, localization: 'none' }, 'draft'],
  [{ translation: 'missing' }, { publishing: false, localization: 'none' }, 'draft'],
  [{ translation: 'unpublished' }, { publishing: false, localization: 'field' }, 'draft'],
])('saved views require confirmation before dropping the only restriction %j', (state, model, stage) => {
  const view = { state: Object.freeze({ ...state }) }
  const reduced = prepareSavedView(view, [], collectionFilterPerspective(model, stage), [])
  expect(reduced.state[Object.keys(state)[0]]).toBeUndefined()
  expect(reduced.criteriaUnavailable).toBe(true)
  const restored = collectionFilterPerspective({ publishing: true, localization: 'field' }, 'draft')
  expect(prepareSavedView(view, [], restored, [])).toMatchObject({ state, criteriaUnavailable: false })
})

test('translation presence survives loss of publishing without prompting', () => {
  const state = { translation: 'exists', q: 'review' }
  const perspective = collectionFilterPerspective({ publishing: false, localization: 'field' }, 'draft')
  expect(prepareSavedView({ state }, [], perspective, [])).toMatchObject({
    state, criteriaUnavailable: false,
  })
})

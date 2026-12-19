import { expect, test, vi } from 'vite-plus/test'
import { createContentAPI } from './index.js'
import { bindContentCredential } from './credential-access.js'

const id = 'doc_01ar8z5nr9rdqag8m75zcdr001'
const resource = { id, model: 'images' }
const article = {
  id: 'article',
  localization: 'field',
  contentPublic: true,
  publishing: true,
  singleton: false,
  fields: [
    { name: 'title', path: 'title', type: 'text', dataType: 'string', content: { public: true } },
  ],
}
const schema = {
  models: [
    article,
    { ...article, id: 'internal', contentPublic: false },
    { ...article, id: 'images', upload: {}, contentPublic: false },
  ],
}
const state = {
  initialized: true,
  defaultLocale: 'en',
  locales: ['en', 'pl', 'de'].map((code) => ({
    code,
    label: code,
    direction: 'ltr',
    internal: true,
  })),
  modelLocaleSelections: [{ model: 'article', locales: ['en', 'pl'] }],
}
function service({ session = {}, options = {}, resolve, read = async () => state } = {}) {
  return createContentAPI(
    schema,
    { read: (_, run) => run({ localization: () => state, ...session }) },
    options,
    [],
    { read },
    resolve && { resolve },
    true,
  )
}
test('public delivery hides storage metadata, refuses unsafe URLs and skips unlisted lookups', async () => {
  const record = {
    id,
    filename: 'hero.jpg',
    mimeType: 'image/jpeg',
    width: 200,
    height: 100,
    duration: null,
    size: 4321,
  }
  const assets = vi.fn(async () => [{ ...record, objectKey: 'private', checksum: 'internal' }])
  const url = 'https://cdn.example.test/hero?w=100'
  const publicMediaUrl = vi.fn(() => url)
  const session = { assets }
  expect(
    await service({ session, options: { publicMediaUrl } }).resolvePublicMedia(resource),
  ).toBeNull()
  const api = service({ session, options: { publicMediaUrl, publicMediaCollections: ['images'] } })
  expect(await api.resolvePublicMedia({ ...resource, id: 'bad id' })).toBeNull()
  expect(assets).not.toHaveBeenCalled()
  assets.mockResolvedValueOnce([])
  expect(await api.resolvePublicMedia(resource)).toBeNull()
  expect(publicMediaUrl).not.toHaveBeenCalled()
  for (const unsafe of [
    'https://cdn.example.test/image?token=private',
    'https://user@cdn.example.test/i',
    url + '&w=200',
    '/local',
  ]) {
    publicMediaUrl.mockReturnValueOnce(unsafe)
    expect(await api.resolvePublicMedia(resource)).toBeNull()
  }
  expect(await api.resolvePublicMedia(resource)).toEqual({ ...record, url })
  expect(() => service({ options: { publicMediaCollections: ['article'] } })).toThrow(
    expect.objectContaining({ code: 'INVALID_CONFIG' }),
  )
})

test('redirect and media traffic share capacity and release failed and cancelled slots', async () => {
  const gate = Promise.withResolvers()
  const assets = vi.fn(async () => [])
  const resolve = vi.fn(() => gate.promise)
  const api = service({
    session: { assets },
    options: {
      publicMediaCollections: ['images'],
      publicMediaUrl: () => null,
      redirectsPublic: true,
    },
    resolve,
  })
  const controller = new AbortController()
  const requests = Array.from({ length: 8 }, (_, i) =>
    api.resolveRedirect('/old', i === 0 ? controller.signal : undefined),
  )
  await expect(api.resolvePublicMedia(resource)).rejects.toMatchObject({
    code: 'QUERY_LIMIT',
    status: 503,
  })
  await expect(api.resolveRedirect('/old')).rejects.toMatchObject({ code: 'QUERY_LIMIT' })
  expect(assets).not.toHaveBeenCalled()
  expect(resolve).toHaveBeenCalledTimes(8)
  controller.abort()
  gate.resolve({ scopeFound: true, redirect: null })
  await expect(requests[0]).rejects.toMatchObject({ status: 503 })
  expect(await Promise.all(requests.slice(1))).toEqual(Array(7).fill(null))
  resolve.mockRejectedValueOnce(new Error('private storage detail'))
  await expect(api.resolveRedirect('/old')).rejects.toMatchObject({
    status: 503,
    message: 'Redirect lookup is temporarily unavailable.',
  })
  expect(await api.resolvePublicMedia(resource)).toBeNull()
  expect(assets).toHaveBeenCalledTimes(1)
})
test('redirect lookups enforce project-wide grants and preserve repeated query parameters', async () => {
  const redirect = { destinationPath: '/new', status: 301 }
  const resolve = vi.fn(async () => ({ scopeFound: true, redirect }))
  const api = service({ options: { redirectsPublic: true }, resolve })
  const lookup = (models, locales) =>
    bindContentCredential(
      api,
      schema,
      { access: { permissions: ['redirects:resolve'], models, locales } },
      true,
      true,
    )
  for (const scope of [
    ['*', ['pl']],
    [['article'], '*'],
  ])
    expect(() => lookup(...scope)).toThrow(expect.objectContaining({ status: 403 }))
  await expect(service({ resolve }).resolveRedirect('/old')).rejects.toMatchObject({
    code: 'NOT_PUBLIC',
  })
  for (const input of [
    'https://example.test/',
    '/' + 'a'.repeat(4096),
    { scope: 'Bad scope', path: '/old' },
  ])
    await expect(api.resolveRedirect(input)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  expect(resolve).not.toHaveBeenCalled()
  expect(await lookup('*', '*').resolveRedirect({ scope: 'shop', path: '/old?a=1&a=2' })).toEqual(
    redirect,
  )
  expect(resolve).toHaveBeenCalledWith('shop', '/old?a=1&a=2')
  resolve.mockResolvedValueOnce({ scopeFound: false })
  await expect(api.resolveRedirect('/missing')).rejects.toMatchObject({
    code: 'UNKNOWN_SCOPE',
    status: 404,
  })
})
test('locale discovery and composite reads intersect project, model and credential scopes before execution', async () => {
  const query = vi.fn(async () => ({ rows: [], total: 7 }))
  const api = service({ session: { query } })
  const scoped = (locales, grant) =>
    bindContentCredential(
      api,
      schema,
      {
        kind: 'publishable',
        access: {
          permissions: ['content:read'],
          models: ['article'],
          locales,
          content: [{ model: 'article', locales: grant, operations: ['count'], fields: [] }],
        },
      },
      false,
      false,
    )
  for (const key of [scoped(['pl'], '*'), scoped('*', ['pl'])]) {
    expect(await key.getLocalizationConfig()).toEqual({
      defaultLocale: 'pl',
      locales: [{ code: 'pl', label: 'pl', direction: 'ltr' }],
      models: [{ model: 'article', locales: ['pl'] }],
    })
    const count = { operation: 'count', model: 'article', locale: 'pl' }
    query.mockClear()
    await expect(
      key.query({ queries: { first: count, denied: { ...count, locale: 'en' } } }),
    ).rejects.toMatchObject({ code: 'CONTENT_KEY_FORBIDDEN', details: { queryKey: 'denied' } })
    expect(query).not.toHaveBeenCalled()
    expect(await key.query(count)).toBe(7)
  }
  await expect(scoped(['de'], '*').getLocalizationConfig()).rejects.toMatchObject({ status: 403 })
  for (const read of [
    async () => ({ initialized: false }),
    async () => {
      throw new Error('private')
    },
  ])
    await expect(service({ read }).getLocalizationConfig()).rejects.toMatchObject({
      status: 503,
      code: 'INTERNAL_ERROR',
    })
})
test('query errors retain composite attribution and hide provider diagnostics', async () => {
  const query = vi.fn()
  const api = service({ session: { query } })
  for (const [cause, status, code] of [
    ['55P03', 504, 'DATABASE_TIMEOUT'],
    ['SEARCH_INDEX_INCOMPLETE', 503, 'SEARCH_INCOMPLETE'],
    ['SEARCH_UNAVAILABLE', 503, 'SEARCH_UNAVAILABLE'],
    ['QUERY_VALIDATION_ERROR', 400, 'INVALID_REQUEST'],
    ['unknown', 500, 'INTERNAL_ERROR'],
  ]) {
    query.mockRejectedValueOnce(new Error('private', { cause: { code: cause } }))
    await expect(
      api.query({ queries: { total: { operation: 'count', model: 'article' } } }),
    ).rejects.toMatchObject({
      status,
      code,
      message: expect.not.stringContaining('private'),
      details: { queryKey: 'total' },
    })
  }
})

test('point batches keep one effective grant, fall back by ID and release failed work', async () => {
  const other = 'doc_01ar8z5nr9rdqag8m75zcdr002'
  const point = (id) => ({ model: 'article', operation: 'findById', id, select: { title: true } })
  const queries = { first: point(other), second: point(id), duplicate: point(other) }
  const query = vi.fn(async ({ id }) => ({ rows: [{ value: { title: id }, keys: [] }] }))
  const queryByIds = vi.fn(async () => undefined).mockRejectedValueOnce(Error('unavailable'))
  const api = service({ session: { query, queryByIds } })
  const grant = {
    model: 'article',
    locales: ['en'],
    operations: ['findById'],
    fields: [{ path: 'title', read: true }],
  }
  const context = { publishableGrants: [grant] }
  const request = { locale: 'en', queries }
  await expect(api.query(request, context)).rejects.toMatchObject({ details: { queryKey: 'first' } })
  expect(query).not.toHaveBeenCalled()
  expect(await api.query(request, context)).toEqual({
    first: { title: other },
    second: { title: id },
    duplicate: { title: other },
  })
  expect(query).toHaveBeenCalledTimes(2)
  expect(queryByIds.mock.calls[1][1]).toEqual([other, id])
  await expect(api.query(request, { publishableGrants: [{ ...grant, fields: [] }] })).rejects.toBeDefined()
  await expect(api.query({ ...request, locale: 'pl' }, context)).rejects.toMatchObject({ code: 'CONTENT_KEY_FORBIDDEN' })
  expect(queryByIds).toHaveBeenCalledTimes(2)
  expect(query).toHaveBeenCalledTimes(2)
})

test('dynamic models never join a point batch or reuse a previous result', async () => {
  const query = vi.fn(async () => ({ rows: [] }))
  const queryByIds = vi.fn()
  const dynamic = { ...article, access: { read: () => true } }
  const api = createContentAPI({ models: [dynamic] }, {
    read: (_, run) => run({ localization: () => state, query, queryByIds }),
  }, {}, [])
  const first = { model: 'article', operation: 'findById', id, select: { title: true } }
  const second = { ...first, id: 'doc_01ar8z5nr9rdqag8m75zcdr002' }
  expect(await api.query({ queries: { first, second, again: first } })).toEqual({
    first: null,
    second: null,
    again: null,
  })
  expect(query).toHaveBeenCalledTimes(3)
  expect(queryByIds).not.toHaveBeenCalled()
})

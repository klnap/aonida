import { expect, test, vi } from 'vite-plus/test'
import { ContentRequestError, createClient, pagination } from '../src/index.js'
import { createContentTransport, createRedirectTransport } from '../src/transport.js'

const url = 'https://example.test'
test('the client serializes typed reads with request-local locale and header overrides', async () => {
  const shape = {
    fields: [],
    search: false,
    searchFields: [],
    publishing: false,
    lifecycle: { drafts: false, revisions: false },
    localization: 'document',
  } as const
  const schema = {
    cursor: true,
    locales: ['pl', 'en'],
    models: [{ ...shape, id: 'post', single: false }],
  } as const
  const replies = [{ id: 'a' }, null, 2, { destinationPath: '/new', statusCode: 301 }]
  const calls: Request[] = []
  const client = createClient<typeof schema>({
    url,
    locale: 'en',
    headers: { 'x-test': 'default' },
    fetch: async (target, init) => {
      calls.push(new Request(target, init))
      return Response.json(replies.shift())
    },
  })
  expect(
    await client.findById(
      { model: 'post', id: 'a' },
      { method: 'GET', headers: { 'x-test': 'custom' } },
    ),
  ).toEqual({ id: 'a' })
  expect(await client.findOne({ model: 'post', locale: 'pl' })).toBeNull()
  expect(await client.count({ model: 'post' })).toBe(2)
  expect(await client.resolveRedirect({ path: '/a?x=1&b=2', scope: 'web' })).toEqual({
    destinationPath: '/new',
    statusCode: 301,
  })
  expect(JSON.parse(new URL(calls[0]!.url).searchParams.get('query')!)).toEqual({
    operation: 'findById',
    model: 'post',
    id: 'a',
    locale: 'en',
  })
  expect(calls[0]!.body).toBeNull()
  expect(calls.map((call) => call.headers.get('x-test'))).toEqual([
    'custom',
    'default',
    'default',
    'default',
  ])
  expect(await calls[1]!.json()).toEqual({ model: 'post', operation: 'findOne', locale: 'pl' })
  expect(await calls[2]!.json()).toEqual({ model: 'post', operation: 'count', locale: 'en' })
  expect(Object.fromEntries(new URL(calls[3]!.url).searchParams)).toEqual({
    path: '/a?x=1&b=2',
    scope: 'web',
  })
})

test('invalid origins and unserializable requests fail before transport', async () => {
  for (const create of [createContentTransport, createRedirectTransport])
    for (const url of ['file:///tmp', 'https://user@example.test', 'https://:secret@example.test'])
      expect(() => create({ url })).toThrow(TypeError)
  const send = vi.fn()
  await expect(createContentTransport({ url, fetch: send })(undefined)).rejects.toThrow(TypeError)
  expect(send).not.toHaveBeenCalled()
  for (const value of [
    false,
    { destinationPath: '/x', statusCode: 307 },
    { destinationPath: 1, statusCode: 301 },
  ])
    await expect(
      createRedirectTransport({ url, fetch: async () => Response.json(value) })('/'),
    ).rejects.toMatchObject({ category: 'invalid_response' })
})

test('canonical page and cursor envelopes and composite member shapes are checked independently', async () => {
  const read = (value: unknown) =>
    createContentTransport({ url, fetch: async () => Response.json(value) })
  const cursor = { pagination: pagination.infinite({ limit: 1 }) }
  const page = { pagination: pagination.pages({ total: true }) }
  const result = (pagination: unknown) => ({ results: [{ id: 'a' }], pagination })
  for (const [next, cursorValue] of [
    [true, 'next'],
    [false, null],
  ] as const) {
    const info = { mode: 'cursor', limit: 1, nav: { has: { prev: false, next }, cursors: { prev: null, next: cursorValue } } }
    expect(await read(result(info))(cursor)).toEqual(result(info))
    await expect(read(result({ ...info, nav: { ...info.nav, cursors: { ...info.nav.cursors, next: '' } } }))(cursor)).rejects.toMatchObject({
      category: 'invalid_response',
    })
  }
  const info = {
    mode: 'page',
    page: 1,
    limit: 1,
    range: { from: 1, to: 1 },
    nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } },
    total: { items: 1, pages: 1 },
  }
  expect(await read(result(info))(page)).toEqual(result(info))
  for (const invalid of [
    { page: 0 },
    { limit: 0 },
    { total: { items: -1, pages: 1 } },
    { total: { items: 1, pages: 1.5 } },
    { nav: { has: { prev: null, next: false }, pages: { prev: null, next: null } } },
  ])
    await expect(read(result({ ...info, ...invalid }))(page)).rejects.toMatchObject({
      category: 'invalid_response',
    })
  for (const query of [null, { queries: { a: null } }, { queries: { a: { operation: 'count' } } }])
    await expect(read({ a: 'invalid' })(query)).rejects.toMatchObject({
      category: 'invalid_response',
    })
})

test('server errors omit internal fields and invalid correlation identifiers', async () => {
  const payload = {
    code: 'not valid',
    title: 'private',
    detail: 'private',
    path: 'private',
    queryKey: 'private',
    limit: 9,
    requestId: 'bad id',
  }
  const read = createContentTransport({
    url,
    fetch: async () => Response.json(payload, { status: 503 }),
  })
  const error = await read({}).catch((error) => error)
  if (!(error instanceof ContentRequestError)) throw Error('Expected a typed Content API failure')
  expect(error.problem).toEqual({ status: 503 })
  expect(error.message).not.toContain('private')
})

test('pagination rejects mixed modes, fractional page numbers and invalid cursor navigation', async () => {
  for (const [mode, overrides] of [
    ['cursor', { mode: 'page' }],
    ['cursor', { nav: { has: { prev: false, next: true }, cursors: { prev: null, next: ['token'] } } }],
    ['page', { mode: 'cursor' }],
    ['page', { page: 1.5 }],
  ] as const) {
    const info = Object.assign({ mode, limit: 1, page: 1, range: { from: 0, to: 0 }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } }, overrides)
    const read = createContentTransport({
      url,
      fetch: async () => Response.json({ results: [], pagination: info }),
    })
    await expect(read({ pagination: { mode } })).rejects.toMatchObject({
      category: 'invalid_response',
    })
  }
})

test('content and redirect transports honor an API base path', async () => {
  const requests: URL[] = []
  const send = async (input: RequestInfo | URL) => {
    requests.push(new URL(input instanceof Request ? input.url : input.toString()))
    return Response.json(null)
  }
  await createContentTransport({ url: 'https://cms.example/backend/', fetch: send })({ operation: 'findOne', model: 'article' })
  await createRedirectTransport({ url: 'https://cms.example/backend/', fetch: send })('/')
  expect(requests.map(request => request.pathname)).toEqual([
    '/backend/content/v1/query', '/backend/content/v1/redirects',
  ])
  expect(() => createContentTransport({ url: 'https://cms.example/backend/../api' })).toThrow(/normalized/)
  expect(() => createRedirectTransport({ url: 'https://cms.example//attacker.example' })).toThrow(/normalized/)
})

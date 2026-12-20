import { expect, test } from 'vite-plus/test'
import { createClient } from '../src/index.js'

test('many and single document requests share the model target', async () => {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: false, locales: [], models: [
    { ...shape, id: 'product', single: false },
    { ...shape, id: 'homepage', single: true },
  ] } as const
  const sent: unknown[] = []
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)))
    const list = { results: [], pagination: { mode: 'page', page: 1, limit: 20, range: { from: 0, to: 0 }, nav: { has: { next: false, prev: false }, pages: { next: null, prev: null } } } }
    return Response.json([list, null, { home: null, list }][sent.length - 1])
  } })
  expect((await client.find({ model: 'product' })).results).toEqual([])
  expect(await client.single({ model: 'homepage' })).toBeNull()
  await client.query({ queries: { home: { operation: 'single', model: 'homepage' }, list: { model: 'product' } } })
  expect(sent).toEqual([
    { operation: 'find', model: 'product' },
    { operation: 'single', model: 'homepage' },
    { queries: { home: { operation: 'single', model: 'homepage' }, list: { model: 'product' } } },
  ])
})

test('public search keeps each model in its own GET or composite POST query', async () => {
  const shape = { fields: [], search: true, searchFields: ['title'], single: false, publishing: false,
    lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: false, locales: [], models: [{ ...shape, id: 'article' }, { ...shape, id: 'author' }] } as const
  const sent: unknown[] = []
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async (url, init) => {
    const get = init?.method === 'GET'
    const payload = get ? new URL(url instanceof Request ? url.url : url).searchParams.get('query') : init?.body
    if (typeof payload !== 'string') throw new Error('Expected a serialized Content query.')
    sent.push(JSON.parse(payload))
    const list = { results: [], pagination: { mode: 'page', page: 1, limit: 20, range: { from: 0, to: 0 }, nav: { has: { next: false, prev: false }, pages: { next: null, prev: null } } } }
    return Response.json(get ? list : { articles: list, authors: list })
  } })
  const articles = { model: 'article', search: 'design' } as const
  const authors = { model: 'author', search: 'design' } as const
  await client.find(articles, { method: 'GET' })
  await client.query({ queries: { articles, authors } })
  expect(sent).toEqual([{ ...articles, operation: 'find' }, { queries: { articles, authors } }])
})

test('search serializes the singular model selector and grouped pagination', async () => {
  const shape = { fields: [], search: true, searchFields: [], single: false, publishing: false,
    lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: true, locales: [], models: [{ ...shape, id: 'article' }, { ...shape, id: 'product' }] } as const
  const sent: unknown[] = []
  const page = { results: [], pagination: { mode: 'page', page: 1, limit: 20, range: { from: 0, to: 0 }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } } }
  const cursorPage = { mode: 'cursor', limit: 3, nav: { has: { prev: false, next: false }, cursors: { prev: null, next: null } } }
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json(sent.length === 1 ? page : { results: { article: [] }, pagination: { article: cursorPage }, meta: { highlights: { article: [] } } })
  } })
  await client.search({ query: 'cms', model: ['article', 'product'] as const, pagination: { page: 1 } })
  await client.search({ query: 'cms', highlight: true, groupBy: 'model', model: { article: {} }, pagination: { mode: 'cursor', limit: 3 } })
  expect(sent).toEqual([
    { operation: 'search', query: 'cms', model: ['article', 'product'], pagination: { page: 1 } },
    { operation: 'search', query: 'cms', highlight: true, groupBy: 'model', model: { article: {} }, pagination: { mode: 'cursor', limit: 3 } },
  ])
})

test('paginate is lazy and follows bounded cursor pages', async () => {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: true, locales: [], models: [{ ...shape, id: 'product', single: false }] } as const
  const sent: unknown[] = []
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as { pagination: { after?: string } }
    sent.push(request)
    const first = request.pagination.after === undefined
    return Response.json({ results: [{ id: first ? 'a' : 'b' }], pagination: { mode: 'cursor', limit: 1,
      nav: { has: { prev: !first, next: first }, cursors: { prev: first ? null : 'cursor-a', next: first ? 'cursor-a' : null } } } })
  } })
  const sequence = client.paginate({ model: 'product', pagination: { mode: 'cursor', limit: 1 } })
  expect(sent).toEqual([])
  const values: string[] = []
  for await (const item of sequence) values.push(item.id)
  expect(values).toEqual(['a', 'b'])
  expect(sent).toEqual([
    { model: 'product', pagination: { mode: 'cursor', limit: 1 }, operation: 'find' },
    { model: 'product', pagination: { mode: 'cursor', limit: 1, after: 'cursor-a' }, operation: 'find' },
  ])
})

test('paginate maxItems, early break and iterator controls stay off the wire', async () => {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: true, locales: [], models: [{ ...shape, id: 'product', single: false }] } as const
  const sent: unknown[] = []
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({ results: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], pagination: { mode: 'cursor', limit: 20,
      nav: { has: { prev: false, next: true }, cursors: { prev: null, next: 'more' } } } })
  } })
  const limited: string[] = []
  for await (const item of client.paginate({ model: 'product' }, { maxItems: 2 })) limited.push(item.id)
  expect(limited).toEqual(['a', 'b'])
  expect(sent).toEqual([{ model: 'product', operation: 'find', pagination: { mode: 'cursor', limit: 2 } }])
  sent.length = 0
  for await (const item of client.paginate({ model: 'product' })) { expect(item.id).toBe('a'); break }
  expect(sent).toHaveLength(1)
  expect(sent[0]).not.toHaveProperty('maxItems')
})

test('paginate honors cancellation and rejects empty non-terminal windows', async () => {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: true, locales: [], models: [{ ...shape, id: 'product', single: false }] } as const
  const controller = new AbortController()
  let calls = 0
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async () => {
    calls++
    return Response.json({ results: [], pagination: { mode: 'cursor', limit: 20,
      nav: { has: { prev: false, next: true }, cursors: { prev: null, next: 'more' } } } })
  } })
  controller.abort()
  const cancelled: string[] = []
  for await (const item of client.paginate({ model: 'product' }, { signal: controller.signal })) cancelled.push(item.id)
  expect(cancelled).toEqual([])
  expect(calls).toBe(0)
  await expect(async () => {
    for await (const _item of client.paginate({ model: 'product' })) void _item
  }).rejects.toThrow('Invalid pagination response.')
  expect(calls).toBe(1)
})

test('paginate detects a repeated continuation cursor without an unbounded cursor history', async () => {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: true, locales: [], models: [{ ...shape, id: 'product', single: false }] } as const
  let calls = 0
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async () => {
    calls++
    return Response.json({ results: [{ id: 'a' }], pagination: { mode: 'cursor', limit: 20,
      nav: { has: { prev: false, next: true }, cursors: { prev: null, next: 'same' } } } })
  } })
  await expect(async () => {
    for await (const _item of client.paginate({ model: 'product', pagination: { mode: 'cursor', after: 'same' } })) void _item
  }).rejects.toThrow('Pagination cursor did not advance.')
  expect(calls).toBe(1)
})

test('page iteration is lazy, exposes envelopes and obeys maxPages', async () => {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const schema = { cursor: true, locales: [], models: [{ ...shape, id: 'product', single: false }] } as const
  let calls = 0
  const client = createClient<typeof schema>({ url: 'https://example.test', fetch: async () => {
    calls++
    return Response.json({ results: [{ id: String(calls) }], pagination: { mode: 'cursor', limit: 20,
      nav: { has: { prev: false, next: calls < 2 }, cursors: { prev: null, next: calls < 2 ? `cursor-${calls}` : null } } } })
  } })
  const pages = client.paginate({ model: 'product' }).pages()
  expect(calls).toBe(0)
  const values: string[] = []
  for await (const page of pages) values.push(page.results[0]!.id)
  expect(values).toEqual(['1', '2'])
  expect(calls).toBe(2)
  calls = 0
  const bounded: string[] = []
  for await (const page of client.paginate({ model: 'product' }, { maxPages: 1 }).pages()) bounded.push(page.results[0]!.id)
  expect(bounded).toEqual(['1'])
  expect(calls).toBe(1)
})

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
    const list = { items: [], pageInfo: { mode: 'page', page: 1, limit: 20, hasNextPage: false, hasPreviousPage: false } }
    return Response.json([list, null, { home: null, list }][sent.length - 1])
  } })
  expect((await client.find({ model: 'product' })).items).toEqual([])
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
    const list = { items: [], pageInfo: { mode: 'page', page: 1, limit: 20, hasNextPage: false, hasPreviousPage: false } }
    return Response.json(get ? list : { articles: list, authors: list })
  } })
  const articles = { model: 'article', search: 'design' } as const
  const authors = { model: 'author', search: 'design' } as const
  await client.find(articles, { method: 'GET' })
  await client.query({ queries: { articles, authors } })
  expect(sent).toEqual([{ ...articles, operation: 'find' }, { queries: { articles, authors } }])
})

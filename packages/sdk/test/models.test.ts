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

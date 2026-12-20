import { expect, test } from 'vite-plus/test'
import { createContentTransport, createRedirectTransport } from '../src/transport.js'

test('both read endpoints preserve correlation and classify HTTP and transport failures', async () => {
  const url = 'https://cms.example'
  for (const create of [createContentTransport, createRedirectTransport]) {
    for (const [status, category] of [[400,'invalid_request'],[401,'authentication'],[403,'authorization'],[404,'not_found'],[409,'conflict'],[422,'validation'],[429,'rate_limit'],[503,'server']] as const) {
      const read = create({ url, fetch: async () => Response.json({ code: 'FAILED', status: 200 }, { status, headers: { 'X-Request-Id': 'response-1' } }) })
      await expect(read('/')).rejects.toMatchObject({ category, problem: { status, requestId: 'response-1' } })
    }
    const failure = new Error('private provider text')
    const read = create({ url, fetch: async () => { throw failure } })
    await expect(read('/')).rejects.toMatchObject({ category: 'transport', cause: failure })
    await expect(read('/', { signal: AbortSignal.abort() })).rejects.toMatchObject({ category: 'cancelled' })
    await expect(create({ url, fetch: async () => new Response('bad') })('/')).rejects.toMatchObject({ category: 'invalid_response' })
  }
})

test('successful HTTP status cannot disguise a malformed read', async () => {
  const read = (body: unknown) => createContentTransport({ url: 'https://cms.example',
    fetch: async () => Response.json(body, { headers: { 'x-request-id': 'read-1' } }) })
  for (const [query, body] of [
    [{ operation: 'find' }, null], [{ operation: 'count' }, false], [{ operation: 'count' }, -1],
    [{ operation: 'findOne' }, { error: 'private' }], [{ operation: 'findById', select: { title: true } }, {}],
    [{ queries: { total: { operation: 'count' } } }, {}], [{ operation: 'find' }, { results: [], pagination: {} }],
  ]) await expect(read(body)(query)).rejects.toMatchObject({ category: 'invalid_response', problem: { status: 200, requestId: 'read-1' } })
  expect(await read(0)({ operation: 'count' })).toBe(0)
  expect(await read(null)({ operation: 'findOne' })).toBeNull()
})

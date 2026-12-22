import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { Operation, OperationError } from '../src/index.js'
import { scenario } from './testing/management.mjs'

test('Management and Dashboard share authenticated operation admission and bounded serialization', async () => {
  const definition = {
    name: 'shipping.quote', management: true,
    access: { permission: 'documents:read', model: true },
    input: z.strictObject({ model: z.string(), quantity: z.string().transform(Number) }),
    output: z.object({ units: z.number().int() }),
    run: ({ input }) => ({ units: input.quantity, internal: 'private-value' }),
  }
  const quote = Operation.query(definition)
  const codes = ['BUSINESS_CONFLICT', 'CONCURRENCY_CONFLICT', 'UNIQUE_CONFLICT', 'REFERENCE_BUSY',
    'OPERATION_IN_PROGRESS', 'IDEMPOTENCY_CONFLICT', 'LIMIT_UNAVAILABLE']
  const operations = [quote,
    Operation.mutation({ ...definition, name: 'shipping.hidden', management: false }),
    Operation.mutation({ ...definition, name: 'shipping.human', access: { ...definition.access, humanOnly: true },
      rateLimit: { limit: 1, window: 60 } }),
    Operation.mutation({ ...definition, name: 'shipping.fail', run() { throw Error('private-value') } }),
    Operation.mutation({ ...definition, name: 'shipping.invalid', run: () => ({ units: 'private-value' }) }),
    ...codes.map((code, index) => Operation.mutation({ ...definition, name: 'shipping.error' + index,
      run() { throw new OperationError(code, 'private-value') } })),
  ]
  await scenario(async ({ anonymous, request, dashboard, sql }) => {
    const input = { model: 'categories', quantity: '2' }
    const body = { contractVersion: 1, input }
    const route = 'operations/shipping.'
    const call = (name, status, data = body, headers = {}) => request(route + name, 'POST', data, status, headers)
    await anonymous(route + 'quote', 'POST', body, 401)
    for (const name of ['hidden', 'absent', 'disabled']) await call(name, 404)
    await call('quote', 403, body, { origin: 'https://other.invalid' })
    await call('quote', 403, body, { 'sec-fetch-site': 'cross-site' })
    await call('quote', 415, body, { 'content-type': 'text/plain' })
    await call('quote', 413, body, { 'content-length': '1048577' })
    await call('quote', 400, { ...body, actor: 'admin' })
    await call('quote', 400, { ...body, input: { ...input, quantity: 2 } })
    await call('quote', 400, body, { 'Idempotency-Key': crypto.randomUUID() })
    expect(await call('quote', 200)).toEqual({ contractVersion: 1, result: { units: 2 } })
    for (const [index, code] of codes.entries()) {
      const error = await call('error' + index, code === 'LIMIT_UNAVAILABLE' ? 503 : 409)
      expect(error.error.code).toBe(code)
      expect(JSON.stringify(error)).not.toContain('private-value')
    }
    for (const name of ['fail', 'invalid']) expect(JSON.stringify(await call(name, 500))).not.toContain('private-value')
    const client = await dashboard()
    expect(await client.execute(quote.name, input)).toEqual({ units: 2 })
    await call('human', 200)
    const limited = await call('human', 'raw')
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(limited.headers.get('x-request-id')).toBeTruthy()
    expect((await limited.json()).error.code).toBe('RATE_LIMITED')
    const { credential, secret } = await client.createCredential({
      name: 'Scoped reader', kind: 'secret', permissions: ['documents:read'], models: ['categories'],
      locales: ['en'], expiresInDays: 1, fieldGrants: [{ model: 'categories', fields: [{ path: 'name', read: true, write: false }] }],
    })
    const key = { 'x-api-key': secret }
    await anonymous(route + 'quote', 'POST', body, 200, key)
    await anonymous(route + 'human', 'POST', body, 403, key)
    await anonymous(route + 'quote', 'POST', { ...body, input: { ...input, model: 'other' } }, 403, key)
    await client.revokeCredential(credential.id)
    await anonymous(route + 'quote', 'POST', body, 401, key)
    const spec = await (await request('openapi.json', 'GET', undefined, 'raw')).json()
    const paths = Object.keys(spec.paths).filter(path => path.includes('/operations/shipping.'))
    expect(paths).toHaveLength(operations.length - 1)
    expect(spec.paths['/api/admin/management/v1/operations/shipping.human'].post.security).toEqual([{ sessionCookie: [] }])
    await sql`UPDATE public.session SET "expiresAt"=now()-interval '1 minute'`
    await call('quote', 401)
  }, [{ name: 'shipping', operations }, { name: 'offline', enabled: false,
    operations: [Operation.mutation({ ...definition, name: 'shipping.disabled' })] }])
}, 45000)

import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { Module, Operation, OperationError } from '../src/index.js'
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

test('production Dashboard sessions execute only opted-in Module.services methods by canonical name', async () => {
  const definition = {
    access: { permission: 'documents:read', humanOnly: true },
    management: true,
    input: z.strictObject({ quantity: z.number().int().positive('private-value') }),
    output: z.strictObject({ quantity: z.number(), correlation: z.string() }),
    run: ({ input, ctx }) => {
      ctx.signal.throwIfAborted()
      return { quantity: input.quantity, correlation: ctx.correlationId }
    },
  }
  const shipping = Module({ name: 'shipping', services: {
    quote: Operation.query(definition),
    reserve: Operation.mutation(definition),
    internal: Operation.query({ ...definition, management: false }),
  } })
  await scenario(async ({ request, dashboard, sql }) => {
    const client = await dashboard()
    const input = { quantity: 3 }
    const route = 'operations/shipping.'
    const call = (name, status, value = input) =>
      request(route + name, 'POST', { contractVersion: 1, input: value }, status)
    const result = await call('quote', 'raw')
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ contractVersion: 1, result: { quantity: 3, correlation: result.headers.get('x-request-id') } })
    expect(await client.execute('shipping.reserve', input)).toMatchObject(input)
    expect(await call('internal', 404)).toEqual(await call('missing', 404))
    const invalid = await call('reserve', 400, { quantity: -1 })
    expect(invalid.error.validationIssues).toEqual([{ path: 'quantity', code: 'invalid', message: 'Invalid field.' }])
    expect(JSON.stringify(invalid)).not.toContain('private-value')
    await expect(client.execute('shipping.reserve', { quantity: -1 })).rejects.toMatchObject({
      status: 400, code: 'VALIDATION_FAILED', validationIssues: invalid.error.validationIssues,
    })
    const extra = await call('reserve', 400, { ...input, privateField: 'private-value' })
    expect(extra.error.validationIssues).toBeUndefined()
    expect(JSON.stringify(extra)).not.toContain('privateField')
    await sql`UPDATE public.session SET "expiresAt"=now()-interval '1 minute'`
    await call('reserve', 401)
  }, [shipping], undefined, undefined, undefined, { productionAPI: true })
}, 45000)

test('Dashboard invalidation observes only the successful request transaction, once per model', async () => {
  const access = { permission: 'human' }
  const input = z.strictObject({ action: z.enum(['commit', 'rollback']) })
  const output = z.object({ count: z.number() })
  const count = async ctx => ({ count: await ctx.documents.count({ model: 'categories', locale: 'en' }) })
  const inventory = Module({ name: 'inventory', services: {
    count: Operation.query({ access, management: true, input, output, run: ({ ctx }) => count(ctx) }),
    add: Operation.mutation({ access, input: z.string(), async run({ ctx, input }) {
      await ctx.documents.create({ model: 'categories', locale: 'en', data: { name: input, identifier: input, slug: input } })
    } }),
    batch: Operation.mutation({ access, management: true, input, output, async run({ ctx, input }) {
      await ctx.app.api.execute('inventory.add', 'confidential')
      await ctx.app.api.execute('inventory.add', 'private')
      if (input.action === 'rollback') throw new OperationError('BUSINESS_CONFLICT', 'Rollback')
      return count(ctx)
    } }),
  } })
  await scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const observed = []
    const options = { onChanges: changes => observed.push(changes) }
    const commit = { action: 'commit' }
    await expect(client.execute('inventory.batch', { action: 'rollback' }, options)).rejects.toMatchObject({ status: 409 })
    expect(await client.execute('inventory.count', commit, options)).toEqual({ count: 0 })
    expect(observed).toEqual([])
    expect(await client.execute('inventory.batch', commit, options)).toEqual({ count: 2 })
    expect(await client.execute('inventory.count', commit, options)).toEqual({ count: 2 })
    expect(observed).toEqual([{ models: ['categories'], overflow: false }])
  }, [inventory])
}, 45000)

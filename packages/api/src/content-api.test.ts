import { describe, expect, test } from 'bun:test'
import type { Runtime } from '@aonida/runtime'
import { createExecutionScope, principalOperationContext } from '@aonida/runtime/internal'
import { createContentHTTPAPI } from './content-api.js'
import type { RunManagedRequest } from './execution.js'

function runRequest(runtime: Runtime): RunManagedRequest {
  return (principal, source, work) => runtime.execution.run({
    ...(principal ? { principal } : {}),
    context: principal ? principalOperationContext(principal, source) : { source },
  }, () => work(principal))
}

function fixture(principal: (request: Request) => Promise<unknown>, query: (context?: unknown) => Promise<unknown>, anonymous = true, models: unknown[] = []) {
  let calls = 0
  let observedContext: unknown
  const runtime = {
    execution: createExecutionScope(),
    content: {
      query: async (_input: unknown, context?: unknown) => { calls++; observedContext = context; return query(context) },
      getLocalizationConfig: async () => ({ defaultLocale: 'en', locales: [
        { code: 'en', label: 'English', direction: 'ltr' as const }, { code: 'fr', label: 'French', direction: 'ltr' as const }, { code: 'de', label: 'German', direction: 'ltr' as const },
      ], models: [{ model: 'articles', locales: ['en', 'fr'] }, { model: 'privateRecords', locales: ['en'] }] }),
    },
    schema: { models },
  } as unknown as Runtime
  const app = createContentHTTPAPI(runtime, { principal } as never, runRequest(runtime), anonymous)
  return { app, calls: () => calls, context: () => observedContext }
}

describe('Content API key boundary', () => {
  test('keeps anonymous Content API access enabled by default for compatibility', async () => {
    const { app, calls } = fixture(async () => ({ status: 'unauthenticated' }), async () => null)
    const response = await app.request(new Request('http://localhost/api/content/v1/query', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'find', collection: 'articles' }),
    }))
    expect(response.status).toBe(200)
    expect(calls()).toBe(1)
  })

  test('supports explicitly disabled anonymous access', async () => {
    const { app, calls } = fixture(async () => ({ status: 'unauthenticated' }), async () => [], false)
    const response = await app.request(new Request('http://localhost/api/content/v1/query', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'find', collection: 'articles' }),
    }))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'API_KEY_REQUIRED' })
    expect(calls()).toBe(0)
  })

  test('does not fall back to anonymous access when a supplied key is invalid', async () => {
    let principalCalls = 0
    const { app, calls } = fixture(async () => { principalCalls++; return { status: 'unauthenticated' } }, async () => [])
    const response = await app.request(new Request('http://localhost/api/content/v1/query', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'invalid' },
      body: JSON.stringify({ operation: 'find', collection: 'articles' }),
    }))
    expect(response.status).toBe(401)
    expect(principalCalls).toBe(1)
    expect(calls()).toBe(0)
  })

  test('does not accept an empty supplied key as anonymous', async () => {
    const { app, calls } = fixture(async () => ({ status: 'unauthenticated' }), async () => [])
    const response = await app.request(new Request('http://localhost/api/content/v1/query', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': '' },
      body: JSON.stringify({ operation: 'find', collection: 'articles' }),
    }))
    expect(response.status).toBe(401)
    expect(calls()).toBe(0)
  })

  test('applies Secret Key field grants to published and draft Content API projections', async () => {
    const schema = [{ id: 'articles', singleton: false, contentPublic: true, fields: [
      { name: 'title', path: 'title', type: 'text', content: { public: true, search: true, sort: true, filter: ['equals'] } },
      { name: 'privateNote', path: 'privateNote', type: 'text', content: { public: true, search: true, sort: true, filter: ['equals'] } },
    ] }]
    const machine = { type: 'machine', kind: 'secret', id: 'key:k1', name: 'test', access: {
      permissions: ['content:read', 'content:draft'], models: ['articles'], locales: ['en'],
      fields: [{ model: 'articles', fields: [{ path: 'title', read: true, write: false }, { path: 'privateNote', read: false, write: false }] }],
    } }
    const { app, calls, context } = fixture(async () => ({ status: 'ok', principal: machine, setCookies: [] }), async () => null, true, schema)
    const response = await app.request(new Request('http://localhost/api/content/v1/query', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'secret-test-key' },
      body: JSON.stringify({ operation: 'find', collection: 'articles', locale: 'en', select: { title: true } }),
    }))
    expect(response.status).toBe(200)
    expect(calls()).toBe(1)
    expect(context()).toMatchObject({
      publishableGrants: [{ model: 'articles', fields: [{ path: 'title', read: true }] }],
      keyScope: { models: ['articles'], locales: ['en'] },
      draftGrant: { resources: [{ model: 'articles', locales: ['en'], fields: ['title'] }] },
    })
  })

  test('keeps Publishable Keys inside their explicit model and field allowlist', async () => {
    const grant = { model: 'articles', locales: ['en'], operations: ['find'], fields: [{ path: 'title', read: true, filter: false, sort: false, search: false }] }
    const machine = { type: 'machine', kind: 'publishable', id: 'key:k2', name: 'site', access: {
      permissions: ['content:read'], models: ['articles'], locales: ['en'], content: [grant],
    } }
    const { app, context } = fixture(async () => ({ status: 'ok', principal: machine, setCookies: [] }), async () => null)
    const response = await app.request(new Request('http://localhost/api/content/v1/query', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'publishable-test-key' },
      body: JSON.stringify({ operation: 'find', collection: 'articles', locale: 'en', select: { title: true } }),
    }))
    expect(response.status).toBe(200)
    expect(context()).toMatchObject({ publishableGrants: [grant], keyScope: { models: ['articles'], locales: ['en'] } })
    expect(context()).not.toHaveProperty('draftGrant')
  })

  test('filters Content API locale discovery to the key model and locale grants', async () => {
    const machine = { type: 'machine', kind: 'publishable', id: 'key:k3', name: 'site', access: {
      permissions: ['content:read'], models: ['articles'], locales: ['fr'],
      content: [{ model: 'articles', locales: ['fr'], operations: ['find'], fields: [{ path: 'title', read: true, filter: false, sort: false, search: false }] }],
    } }
    const { app } = fixture(async () => ({ status: 'ok', principal: machine, setCookies: [] }), async () => null)
    const response = await app.request(new Request('http://localhost/api/content/v1/localization', { headers: { 'x-api-key': 'publishable-test-key' } }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ defaultLocale: 'fr', locales: [{ code: 'fr', label: 'French', direction: 'ltr' }], models: [{ model: 'articles', locales: ['fr'] }] })
  })
})

test('redirect lookup requires its own project-wide grant when a key is supplied', async () => {
  const runtime = {
    execution: createExecutionScope(),
    content: { resolveRedirect: async () => ({ destinationPath: '/target', statusCode: 301 }) },
    permissions: { has: (permission: string) => permission === 'redirects:resolve' },
  } as unknown as Runtime
  for (const [permissions, locales, status] of [
    [['content:read'], '*', 403],
    [['redirects:resolve'], ['en'], 403],
    [['redirects:resolve'], '*', 200],
  ] as const) {
    const principal = async () => ({ status: 'ok' as const, setCookies: [], principal: {
      type: 'machine' as const, kind: 'publishable' as const, id: 'key:redirect', name: 'redirect',
      access: { permissions, models: '*' as const, locales },
    } })
    const response = await createContentHTTPAPI(runtime, { principal }, runRequest(runtime), false).request('/api/content/v1/redirects?path=%2Fold', {
      headers: { 'x-api-key': 'fixture-key' },
    })
    expect(response.status).toBe(status)
    if (status === 200) expect(await response.json()).toEqual({ destinationPath: '/target', statusCode: 301 })
  }
})

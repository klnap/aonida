import { describe, expect, it } from 'vite-plus/test'
import { DashboardClient } from './client.js'

it('keeps only the fenced release alive across document navigation', async () => {
  const requests: RequestInit[] = []
  const client = new DashboardClient('/api/admin', async (_url, init) => {
    requests.push(init)
    return Response.json({ version: 1, leases: [], participants: [], now: new Date().toISOString() })
  })
  for (const action of ['acquire', 'sync', 'release'] as const) {
    await client.coordinateDocument('articles', 'id', { clientId: 'editor', action, fences: { title: '1' } })
  }
  expect(requests.map(request => request.keepalive)).toEqual([undefined, undefined, true])
})

describe('Dashboard Redirects management contract', () => {
  it('updates a redirect without sending a scope reassignment field', async () => {
    let requestBody: Record<string, unknown> | undefined
    const redirect = {
      id: 'redir_12345678901234567890123456', scopeId: 'scope-id', scopeKey: 'guide', scopeName: 'Guide',
      sourcePath: '/old', destinationPath: '/new', statusCode: 301, enabled: true, origin: 'manual',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    }
    const client = new DashboardClient('/api/admin', async (_url, init) => {
      requestBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return Response.json({ contractVersion: 1, redirect })
    })
    await client.updateRedirect(redirect.id, {
      sourcePath: '/old', destinationPath: '/new', statusCode: 301, enabled: true,
      expectedUpdatedAt: redirect.updatedAt,
    })
    expect(requestBody).toEqual({ sourcePath: '/old', destinationPath: '/new', statusCode: 301, enabled: true, expectedUpdatedAt: redirect.updatedAt })
    expect(requestBody).not.toHaveProperty('scopeKey')
  })
})

describe('Dashboard diagnostics contract', () => {
  it('reads structured checks through the authenticated Management endpoint', async () => {
    let requested = ''
    const client = new DashboardClient('/api/admin', async url => {
      requested = url
      return Response.json({ contractVersion: 1, components: { checks: [
        { code: 'DATABASE_HEALTHY', severity: 'info', capability: 'database', status: 'healthy', message: 'Database probe succeeded.' },
      ] } })
    })
    expect(await client.getDiagnostics()).toEqual({ checks: [
      { code: 'DATABASE_HEALTHY', severity: 'info', capability: 'database', status: 'healthy', message: 'Database probe succeeded.' },
    ] })
    expect(requested).toContain('/api/admin/management/v1/diagnostics')
  })

  it('preserves sanitized startup dependency diagnostics for the development view', async () => {
    const development = {
      status: 'failed', phase: 'configuration', diagnostic: {
        code: 'MISSING_DEPENDENCY', severity: 'error', capability: 'application', status: 'misconfigured',
        phase: 'configuration', owner: 'orders', declarationPath: 'modules.required',
        dependencyChain: ['orders', 'inventory'], message: 'Missing required module dependency: orders -> inventory.',
      },
    }
    const client = new DashboardClient('/api/admin', async () => Response.json({
      contractVersion: 1, components: { checks: [], development },
    }))
    expect(await client.getDiagnostics()).toMatchObject({ development })
  })

  it('rejects unrecognized diagnostic evidence', async () => {
    const client = new DashboardClient('/api/admin', async () => Response.json({ contractVersion: 1, components: { checks: [
      { code: 'STORAGE', severity: 'info', capability: 'storage', status: 'unknown', message: 'configured', evidence: 'assumed' },
    ] } }))
    await expect(client.getDiagnostics()).rejects.toThrow()
  })

  it('rejects malformed or unknown diagnostic statuses', async () => {
    const client = new DashboardClient('/api/admin', async () => Response.json({ contractVersion: 1, components: { checks: [
      { code: 'DATABASE_HEALTHY', severity: 'info', capability: 'database', status: 'fine', message: 'bad contract' },
    ] } }))
    await expect(client.getDiagnostics()).rejects.toThrow()
  })
})

describe('Dashboard reference resolution contract', () => {
  it('resolves selected reference labels in the requested locale and publication perspective', async () => {
    let requested = ''
    const client = new DashboardClient('/api/admin', async url => {
      requested = url
      return Response.json({ references: [
        { model: 'authors', id: 'author-1', available: true, title: 'Ada', stage: 'published', locale: 'fr' },
        { model: 'authors', id: 'private-author', available: false, stage: 'published', locale: 'fr' },
      ] })
    })
    const result = await client.resolveSearchReferences({
      ids: [{ model: 'authors', id: 'author-1' }, { model: 'authors', id: 'private-author' }],
      locale: 'fr', stage: 'published',
    })
    const query = new URL(requested, 'http://localhost').searchParams
    expect(JSON.parse(query.get('refs') ?? '')).toEqual([
      { model: 'authors', id: 'author-1' }, { model: 'authors', id: 'private-author' },
    ])
    expect(query.get('locale')).toBe('fr')
    expect(query.get('stage')).toBe('published')
    expect(result.references[0]).toMatchObject({ available: true, title: 'Ada' })
    expect(result.references[1]).toEqual({ model: 'authors', id: 'private-author', available: false, stage: 'published', locale: 'fr' })
  })
})

describe('Dashboard notification transport contracts', () => {
  it('accepts registered SMS and owner-scoped transport IDs in preferences and type metadata', async () => {
    const channelList = ['inApp', 'email', 'sms', 'orders:receipt']
    const client = new DashboardClient('/studio/api/admin', async url => url.endsWith('/notifications/types')
      ? Response.json({ types: [{ name: 'orders.placed', category: 'commerce', channels: channelList, optional: false, messageKey: 'orders.placed' }], categories: ['commerce'] })
      : Response.json({ preferences: channelList.map(channel => ({ category: 'commerce', channel, enabled: true })) }))
    const types = await client.notificationTypes()
    const preferences = await client.notificationPreferences()
    expect(types.types[0]?.channels).toEqual(channelList)
    expect(preferences.preferences.map(item => item.channel)).toEqual(channelList)
  })

  it.each(['Orders:receipt', 'orders:', ':receipt', 'orders:receipt:extra', 'orders:' + 'a'.repeat(64)])(
    'rejects malformed custom transport ID %s from the API',
    async channel => {
      const client = new DashboardClient('/api/admin', async () => Response.json({
        preferences: [{ category: 'commerce', channel, enabled: true }],
      }))
      await expect(client.notificationPreferences()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    },
  )
})

it('rejects invalid Job history and treats mismatched mutation receipts as uncertain', async () => {
  const job = { id: 'other', name: 'catalog.sync', status: 'queued', attempts: 0, scheduledAt: new Date().toISOString() }
  const client = new DashboardClient('/api/admin', async () => Response.json({ jobs: [{ ...job, status: 'done' }], job, changed: true }))
  await expect(client.listJobs()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  await expect(client.cancelJob('requested')).rejects.toMatchObject({ code: 'INVALID_RESPONSE', outcome: 'unknown' })
})

it('serializes one bounded model parameter for Dashboard and Media searches', async () => {
  const requests: URL[] = []
  const client = new DashboardClient('https://example.test/api/admin', async url => {
    const target = new URL(url)
    requests.push(target)
    return Response.json({ results: [], pagination: { mode: 'page', page: 1, limit: 20,
      range: { from: 0, to: 0 }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } } })
  })
  for (const search of [
    (input: { model?: string | readonly string[] }) => client.searchDashboard({ q: 'blue', stage: 'draft', ...input }),
    (input: { model?: string | readonly string[] }) => client.mediaCatalog({ search: 'blue', ...input }),
  ]) {
    requests.length = 0
    await search({})
    await search({ model: 'image' })
    await search({ model: ['image'] })
    await search({ model: ['image', 'file', 'image'] as const })
    expect(requests.map(url => url.searchParams.get('model'))).toEqual([null, 'image', 'image', 'image,file'])
    expect(requests[1]?.href).toBe(requests[2]?.href)
    expect(requests.every(url => !url.searchParams.has('models'))).toBe(true)
    for (const invalid of [{ model: [] }, { model: ['image,file'] }, { models: ['file'] }])
      await expect(search(invalid as never)).rejects.toMatchObject({ status: 400 })
    expect(requests).toHaveLength(4)
  }
})

it('revalidates media retirement with the scoped expected asset and source versions', async () => {
  const requests: { url: string; method: string; body?: Record<string, unknown> }[] = []
  const review = {
    model: 'asset', id: 'asset-id', actor: { type: 'user', id: 'editor' }, scope: 'media.permanent-delete',
    expectedVersion: 4, expectedSourceVersion: 'a'.repeat(64), status: 'history-only',
    evidence: { referenceIndex: 'complete', assetVersion: 'verified', currentSource: 'verified', retainedSources: 'verified' },
    impactToken: 'b'.repeat(64),
  } as const
  const client = new DashboardClient('/api/admin', async (url, init) => {
    requests.push({ url, method: init.method ?? 'GET', ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) })
    if (url.endsWith('/retirement/confirm')) return Response.json({ contractVersion: 1, result: { confirmed: true, current: review } })
    return Response.json(requests.at(-1)?.method === 'POST' ? { contractVersion: 1, result: { unchanged: true, current: review } }
      : { contractVersion: 1, review })
  })
  expect(await client.mediaRetirement({ model: review.model, id: review.id })).toEqual(review)
  expect(await client.revalidateMediaRetirement({ model: review.model, id: review.id, scope: review.scope,
    expectedVersion: review.expectedVersion, expectedSourceVersion: review.expectedSourceVersion, impactToken: review.impactToken })).toEqual({ unchanged: true, current: review })
  expect(requests[0]?.url).toContain('/management/v1/media/asset/asset-id/retirement')
  expect(requests[1]?.url).toContain('/management/v1/media/asset/asset-id/retirement/revalidate')
  expect(requests[1]?.body).toEqual({ scope: review.scope, expectedVersion: 4, expectedSourceVersion: 'a'.repeat(64), impactToken: 'b'.repeat(64) })
  expect(requests[1]?.body).not.toHaveProperty('actor')
  expect(await client.confirmMediaRetirement({ ...review, confirm: true })).toEqual({ confirmed: true, current: review })
  expect(requests[2]?.body).toEqual({ ...requests[1]?.body, confirm: true })
})

it('accepts bounded overflow and rejects invalid operation change metadata without refetching', async () => {
  const models = Array.from({ length: 64 }, (_, i) => 'type' + i)
  const observed: unknown[] = []
  const options = { onChanges: (changes: unknown) => observed.push(changes) }
  let requests = 0
  let changes: unknown = { models, overflow: true }
  const client = new DashboardClient('/api/admin', async () => {
    requests++
    return Response.json({ contractVersion: 1, result: 3, changes })
  })
  expect(await client.execute('inventory.batch', {}, options)).toBe(3)
  expect(requests).toBe(1)
  for (changes of [{ models: [...models, 'extra'], overflow: true }, { models: ['one', 'one'], overflow: false }, { models, overflow: 1 }])
    await expect(client.execute('inventory.batch', {}, options)).rejects.toThrow()
  expect(observed).toEqual([{ models, overflow: true }])
  expect(requests).toBe(4)
})

import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import { revalidateTag } from 'next/cache'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }))

beforeEach(() => {
  vi.doMock('@/cms/cache', () => import('../../../cms/cache'))
})

const url = 'https://site.example/api/revalidate'
const source = 'https://cms.example'
const secret = 'whsec_' + randomBytes(32).toString('base64')

const dispatchContentChange = (endpoint: string, signingSecret: string, eventSource: string,
  change: 'created' | 'updated' | 'removed' = 'updated') =>
  createWebhookDispatcher({
    targets: { site: { url: endpoint, secret: signingSecret } },
    retries: 0,
  }).dispatch({ events: [{
    specversion: '1.0',
    id: crypto.randomUUID(),
    source: eventSource,
    type: 'tbd.cms.content.changed.v1',
    data: {
      model: 'articles',
      id: '42',
      locale: 'pl',
      change,
      before: { slug: 'post' },
      after: { slug: 'post' },
      tags: ['foreign'],
    },
  }] })

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.doUnmock('@/cms/cache')
  vi.resetModules()
})

test.each([[undefined, source], [secret, undefined]])('incomplete receiver configuration refuses delivery', async (key, origin) => {
  vi.stubEnv('CACHE_INVALIDATION_SECRET', key)
  vi.stubEnv('CMS_EVENT_SOURCE', origin)
  const { POST } = await import('./route')
  expect((await POST(new Request(url, { method: 'POST' }))).status).toBe(503)
  expect(revalidateTag).not.toHaveBeenCalled()
})

test('only signed, allowed events can invalidate installation-owned tags', async () => {
  vi.stubEnv('CACHE_INVALIDATION_SECRET', secret)
  vi.stubEnv('CMS_EVENT_SOURCE', source)
  vi.stubEnv('CMS_URL', source)
  vi.stubEnv('CMS_NAMESPACE', 'first')
  vi.stubEnv('WEBSITE_LOCALES', 'en,pl')
  vi.stubEnv('WEBSITE_DEFAULT_LOCALE', 'en')
  const { POST } = await import('./route')
  const { cache } = await import('../../../cms/cache')
  const statuses: number[] = []
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const response = await POST(new Request(input, init))
    statuses.push(response.status)
    return response
  })
  await dispatchContentChange(url, 'whsec_' + randomBytes(32).toString('base64'), source)
  await dispatchContentChange(url, secret, 'https://other.example')
  await dispatchContentChange(url, secret, source, 'invalid-change' as never)
  expect(statuses).toHaveLength(3)
  expect(statuses.every(status => status >= 400 && status < 500)).toBe(true)
  expect(revalidateTag).not.toHaveBeenCalled()
  await dispatchContentChange(url, secret, source)
  expect(statuses[3]).toBeGreaterThanOrEqual(200)
  expect(statuses[3]).toBeLessThan(300)
  const record = { ns: 'first', model: 'articles', id: '42', locale: 'pl' }
  expect(vi.mocked(revalidateTag).mock.calls).toEqual([
    [cache.tags.model(record), 'max'], [cache.tags.modelLocale(record), 'max'],
    [cache.tags.document(record), 'max'], [cache.tags.documentLocale(record), 'max'],
  ])
})

test('each Next installation invalidates tags only in its configured CMS namespace', async () => {
  const installation = 'second'
  const endpoint = 'https://second-site.example/api/revalidate'
  const installationSource = 'https://second-cms.example'
  const installationSecret = 'whsec_' + randomBytes(32).toString('base64')
  vi.stubEnv('CACHE_INVALIDATION_SECRET', installationSecret)
  vi.stubEnv('CMS_EVENT_SOURCE', installationSource)
  vi.stubEnv('CMS_URL', installationSource)
  vi.stubEnv('CMS_NAMESPACE', installation)
  vi.stubEnv('WEBSITE_LOCALES', 'en,pl')
  vi.stubEnv('WEBSITE_DEFAULT_LOCALE', 'en')
  vi.resetModules()
  const { POST } = await import('./route')
  const { cache } = await import('../../../cms/cache')
  const statuses: number[] = []
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const response = await POST(new Request(input, init))
    statuses.push(response.status)
    return response
  })
  await dispatchContentChange(endpoint, secret, source)
  expect(statuses).toHaveLength(1)
  expect(statuses[0]).toBeGreaterThanOrEqual(400)
  expect(revalidateTag).not.toHaveBeenCalled()
  await dispatchContentChange(endpoint, installationSecret, installationSource)
  expect(statuses[1]).toBeGreaterThanOrEqual(200)
  expect(statuses[1]).toBeLessThan(300)

  const record = { ns: installation, model: 'articles', id: '42', locale: 'pl' }
  const tags = vi.mocked(revalidateTag).mock.calls.map(([tag]) => tag)
  expect(tags).toEqual([
    cache.tags.model(record),
    cache.tags.modelLocale(record),
    cache.tags.document(record),
    cache.tags.documentLocale(record),
  ])
  expect(tags.every(tag => tag.includes('second'))).toBe(true)
  expect(tags.some(tag => tag.includes('first'))).toBe(false)
})

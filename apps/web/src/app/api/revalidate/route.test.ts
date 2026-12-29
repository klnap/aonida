import { randomBytes } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import { revalidateTag } from 'next/cache'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }))
vi.mock('@/cms/cache', () => import('../../../cms/cache'))

const url = 'https://site.example/api/revalidate'
const source = 'https://cms.example'
const secret = 'whsec_' + randomBytes(32).toString('base64')

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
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
  const { contentChanged, cache } = await import('../../../cms/cache')
  const statuses: number[] = []
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const response = await POST(new Request(input, init))
    statuses.push(response.status)
    return response
  })
  const dispatch = (origin: string, key: string) => createWebhookDispatcher({
    targets: { site: { url, secret: key } }, retries: 0,
  }).dispatch({ events: [{
    specversion: '1.0', id: crypto.randomUUID(), source: origin, type: contentChanged,
    data: { model: 'articles', id: '42', locale: 'pl', change: 'updated',
      before: { slug: 'post' }, after: { slug: 'post' }, tags: ['foreign'] },
  }] })
  await dispatch(source, 'whsec_' + randomBytes(32).toString('base64'))
  await dispatch('https://other.example', secret)
  expect(statuses).toEqual([expect.any(Number), expect.any(Number)])
  expect(statuses.every(status => status >= 400 && status < 500)).toBe(true)
  expect(revalidateTag).not.toHaveBeenCalled()
  await dispatch(source, secret)
  expect(statuses[2]).toBeGreaterThanOrEqual(200)
  expect(statuses[2]).toBeLessThan(300)
  const record = { ns: 'first', model: 'articles', id: '42', locale: 'pl' }
  expect(vi.mocked(revalidateTag).mock.calls).toEqual([
    [cache.tags.model(record), 'max'], [cache.tags.modelLocale(record), 'max'],
    [cache.tags.document(record), 'max'], [cache.tags.documentLocale(record), 'max'],
  ])
})

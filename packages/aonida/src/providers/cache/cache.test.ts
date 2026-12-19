import { expect, test, vi } from 'vite-plus/test'
import { redisCache } from './redis.js'
import { memoryCache } from './memory.js'
import { createContentCache, type ContentCacheProvider } from '../../../../modules/content/public/cache.js'
import { createContentQueryPlan } from '../../../../modules/content/public/plan.js'
import { compileAppSchema } from '../../application/app-services.js'

const schema = compileAppSchema({ models: [{ id: 'notes', content: { public: true }, fields: [
  { type: 'text', name: 'title', content: { public: true } },
] }] })
const plan = createContentQueryPlan(schema, { model: 'notes', operation: 'count' }, {})
function fixture(provider: ContentCacheProvider = memoryCache()) {
  const cache = createContentCache(provider, schema)
  let token = 'first'
  const db = { async read(): Promise<never> { throw Error('unexpected') }, async version() { return token } }
  const run = (load = async () => 1, signal?: AbortSignal) =>
    cache.read(plan, true, db, Date.now() + 1000, () => signal?.throwIfAborted(), load, signal)
  return { cache, run, change: () => { token = 'second' } }
}

test('LRU isolates applications, respects bytes and entry limits, expires and stops timers', async () => {
  vi.useFakeTimers()
  try {
    const provider = memoryCache({ maxEntries: 2, maxBytes: 8 })
    const a = provider.open()
    const b = provider.open()
    await a.set('a', '1', 10)
    await a.set('b', '2', 10)
    expect(await b.get('a', 8)).toBeUndefined()
    expect(await a.get('a', 8)).toBe('1')
    await a.set('c', '3', 10)
    expect(await a.get('b', 8)).toBeUndefined()
    await a.set('d', '1234567', 10)
    expect(a.usage!()).toEqual({ entries: 1, bytes: 8, evictions: 3 })
    vi.advanceTimersByTime(11)
    expect(await a.get('d', 8)).toBeUndefined()
    await a.set('a', '1', 10)
    vi.advanceTimersByTime(30000)
    expect(a.usage!().entries).toBe(0)
    await a.close()
    await b.close()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('coalesces reads, separates a cancelled follower and rejects an obsolete fill', async () => {
  const { run, cache, change } = fixture()
  try {
    const hold = Promise.withResolvers<number>()
    const started = Promise.withResolvers<void>()
    const active = run(async () => { started.resolve(); return hold.promise })
    await started.promise
    const controller = new AbortController()
    const follower = run(undefined, controller.signal)
    await vi.waitFor(() => expect(cache.stats().coalesced).toBe(1))
    controller.abort()
    await expect(follower).rejects.toMatchObject({ name: 'AbortError' })
    change()
    expect(await run(async () => 2)).toBe(2)
    hold.resolve(1)
    expect(await active).toBe(1)
    expect(await run()).toBe(2)
    expect(cache.stats()).toMatchObject({ hits: 1, fills: 1, pending: 0 })
  } finally { await cache.close() }
})

test('failed leaders release waiters, successful concurrent reads share only the same generation', async () => {
  const { cache, run } = fixture()
  try {
    const loader = vi.fn(async () => 42)
    await expect(Promise.all(Array.from({ length: 8 }, () => run(loader)))).resolves.toEqual(Array(8).fill(42))
    expect(loader).toHaveBeenCalledTimes(1)
    expect(cache.stats().coalesced).toBe(7)
  } finally { await cache.close() }
  const second = fixture()
  try {
    const outcomes = await Promise.allSettled([second.run(async () => { throw Error('read') }), second.run()])
    expect(outcomes).toMatchObject([{ status: 'rejected' }, { status: 'fulfilled', value: 1 }])
  } finally { await second.cache.close() }
})

test('provider rejection, corruption, timeouts and oversized data cannot replace authoritative reads', async () => {
  for (const get of [async () => 'forged', async () => { throw Error('offline') }, () => new Promise<string>(() => {})]) {
    const { cache, run } = fixture({ timeoutMs: 5, open: () => ({ get, async set() { throw Error('down') }, close() {} }) })
    expect(await run()).toBe(1)
    expect(cache.stats().providerErrors).toBe(1)
    await cache.close()
  }
  const { cache, run } = fixture(memoryCache({ maxEntryBytes: 1 }))
  expect(await run()).toBe(1)
  expect(cache.stats()).toMatchObject({ oversized: 1, fills: 0 })
  await cache.close()
  expect(() => fixture(memoryCache({ ttlMs: 0 }))).toThrow(/limits/)
  expect(() => memoryCache({ maxBytes: Infinity })).toThrow(/limits/)
})

test('unreachable Redis stays optional, with bounded fallbacks and no endpoint in diagnostics', async () => {
  const options = { url: 'redis://127.0.0.1:1', namespace: 'test', secret: crypto.randomUUID() }
  expect(() => redisCache({ ...options, secret: '' })).toThrow(/secret/)
  expect(() => redisCache({ ...options, url: 'http://example.test' })).toThrow(/URL/)
  const { run, cache } = fixture(redisCache(options))
  try {
    expect(await run()).toBe(1)
    expect(await run()).toBe(1)
    expect(cache.stats()).toMatchObject({ providerErrors: 1, bypasses: 2 })
    expect(JSON.stringify(cache.stats())).not.toContain('127.0.0.1')
  } finally { await cache.close() }
})

test('canonical plans reuse defaults but separate projections, pages, grants and dynamic policies', async () => {
  const cache = createContentCache(memoryCache(), schema)
  const db = { async read(): Promise<never> { throw Error('unexpected') }, async version() { return 'generation' } }
  let loads = 0
  const load = async () => ++loads
  const read = (input: object, anonymous = true) => cache.read(
    createContentQueryPlan(schema, { model: 'notes', ...input }), anonymous, db, Date.now() + 1000, () => {}, load)
  try {
    expect(await read({})).toBe(1)
    expect(await read({ pagination: { mode: 'page', limit: 20, page: 1, includeTotal: false } })).toBe(1)
    expect(await read({ pagination: { mode: 'page', page: 2, limit: 20 } })).toBe(2)
    expect(await read({ select: { title: true } })).toBe(3)
    expect(await read({}, false)).toBe(4)
    expect(await read({})).toBe(1)
    const restricted = { ...schema, models: schema.models.map(model => ({ ...model, access: { read: () => false } })) }
    const privateCache = createContentCache({ open() { throw Error('unexpected provider access') } }, restricted)
    try {
      expect(await privateCache.read(plan, true, db, Date.now() + 1000, () => {}, load)).toBe(5)
      expect(privateCache.stats()).toMatchObject({ validations: 0, bypasses: 1, providerErrors: 0 })
    } finally { await privateCache.close() }
  } finally { await cache.close() }
})

test('lost version evidence bypasses a warm entry and does not cache a fallback', async () => {
  const cache = createContentCache(memoryCache(), schema)
  let available = true
  const db = { async read(): Promise<never> { throw Error('unexpected') }, async version() {
    if (!available) throw Error('unavailable')
    return 'same'
  } }
  const read = (value: number) => cache.read(plan, true, db, Date.now() + 1000, () => {}, async () => value)
  try {
    expect(await read(0)).toBe(0)
    available = false
    expect(await read(2)).toBe(2)
    available = true
    expect(await read(3)).toBe(0)
    expect(cache.stats()).toMatchObject({ hits: 1, fills: 1, versionBypasses: 1 })
  } finally { await cache.close() }
})

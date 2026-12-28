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
function fixture(provider: ContentCacheProvider = memoryCache(), logger?: import('../../logging.js').Logger) {
  const cache = createContentCache(provider, schema, undefined, logger)
  let token = '00000000-0000-4000-8000-000000000001:1,1'
  const db = { async read(): Promise<never> { throw Error('unexpected') }, async version() { return token } }
  const run = (load = async () => 1, signal?: AbortSignal) =>
    cache.read(plan, true, db, Date.now() + 1000, () => signal?.throwIfAborted(), load, signal)
  return { cache, run, change: () => { token = '00000000-0000-4000-8000-000000000001:1,2' } }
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
  const db = { async read(): Promise<never> { throw Error('unexpected') }, async version() { return '00000000-0000-4000-8000-000000000001:1,1' } }
  let loads = 0
  const load = async () => ++loads
  const read = (input: object, anonymous = true) => cache.read(
    createContentQueryPlan(schema, { model: 'notes', ...input }), anonymous, db, Date.now() + 1000, () => {}, load)
  try {
    expect(await read({})).toBe(1)
    expect(await read({ pagination: { mode: 'page', limit: 20, page: 1, total: false } })).toBe(1)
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
    return '00000000-0000-4000-8000-000000000001:1,1'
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

test('stable entries require exact evidence, reject incomparable or regressing vectors and never refresh hits', async () => {
  const store = memoryCache().open()
  const replace = vi.spyOn(store, 'replace')
  const cache = createContentCache({ open: () => store }, schema)
  const epoch = crypto.randomUUID()
  let vector = '2,2'
  const database = {
    async read(): Promise<never> { throw Error('unexpected') },
    async version() { return epoch + ':' + vector },
  }
  const run = (value: number) => cache.read(plan, true, database, Date.now() + 1000, () => {}, async () => value)
  try {
    expect(await run(1)).toBe(1)
    expect(await run(2)).toBe(1)
    expect(replace).toHaveBeenCalledTimes(1)
    vector = '1,2'
    expect(await run(3)).toBe(3)
    vector = '3,1'
    expect(await run(4)).toBe(4)
    expect(replace).toHaveBeenCalledTimes(1)
    vector = '2,9007199254740992'
    expect(await run(5)).toBe(5)
    vector = '2,9007199254740993'
    expect(await run(6)).toBe(6)
    expect(await run(7)).toBe(6)
    expect(cache.stats()).toMatchObject({ entries: 1, fills: 3, newer: 1, incomparable: 1, suspectedRollback: 1 })
    expect(new Set(replace.mock.calls.map(args => args[0])).size).toBe(1)
  } finally { await cache.close() }
})

test('old provider writes lose compare-and-swap and retired fills retain their original namespace', async () => {
  const provider = memoryCache({ timeoutMs: 500 })
  const store = provider.open()
  const replace = store.replace!.bind(store)
  let epoch = crypto.randomUUID()
  let revision = 1
  const database = {
    async read(): Promise<never> { throw Error('unexpected') },
    async version() { return epoch + ':1,' + revision },
  }
  const cache = createContentCache({ ...provider, open: () => store }, schema)
  const run = (value: number) => cache.read(plan, true, database, Date.now() + 1000, () => {}, async () => value)
  try {
    for (const rotate of [false, true]) {
      const reached = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      revision++
      vi.spyOn(store, 'replace').mockImplementationOnce(async (...args) => {
        reached.resolve()
        await resume.promise
        return replace(...args)
      })
      const old = run(1)
      try {
        await Promise.race([reached.promise, old.then(() => { throw Error('storage was skipped') })])
        if (rotate) epoch = crypto.randomUUID()
        revision++
        expect(await run(2)).toBe(2)
      } finally { resume.resolve() }
      expect(await old).toBe(1)
      expect(await run(3)).toBe(2)
    }
    expect(cache.stats()).toMatchObject({ entries: 2, conflicts: 1, hits: 2 })
  } finally { await cache.close() }
})

test('reuse admission skips one-off fills and admits a repeated key', async () => {
  const { cache, run } = fixture(memoryCache({ minUses: 2 }))
  try {
    expect(await run(async () => 1)).toBe(1)
    expect(await run(async () => 2)).toBe(2)
    expect(await run(async () => 3)).toBe(2)
    expect(cache.stats()).toMatchObject({ rejected: 1, fills: 1, hits: 1 })
  } finally { await cache.close() }
})

test('compressed Content hits still require the exact version and logical size admission', async () => {
  const { cache } = fixture(memoryCache({ maxEntryBytes: 4096 }))
  let version = '00000000-0000-4000-8000-000000000001:1,1'
  const read = (text: string) => cache.read(plan, true, { version: async () => version }, Date.now() + 1000, () => {}, async () => text)
  try {
    const body = 'x'.repeat(3000)
    expect(await read(body)).toBe(body)
    expect(await read('unused')).toBe(body)
    version = '00000000-0000-4000-8000-000000000001:1,2'
    expect(await read(body + body)).toBe(body + body)
    expect(await read('fresh')).toBe('fresh')
    expect(cache.stats()).toMatchObject({ compressed: 1, hits: 1, oversized: 1, fills: 2 })
  } finally { await cache.close() }
})

test('redacted cache phases distinguish origin, follower, hit and provider failure', async () => {
  const events: import('../../logging.js').LogEntry[] = []
  const { cache, run } = fixture(memoryCache(), entry => events.push(entry))
  try {
    expect(await Promise.all([run(), run()])).toEqual([1, 1])
    expect(await run(async () => 2)).toBe(1)
    const groups = new Set(events.map(entry => entry.requestId))
    expect(groups.size).toBe(3)
    expect([...groups].map(id => events.filter(e => e.requestId === id).map(e => e.event + '.' + e.outcome))).toEqual([
      ['version.available', 'lookup.miss', 'origin.miss', 'revalidate.current', 'fill.stored'],
      ['version.available', 'wait.follower'],
      ['version.available', 'lookup.hit'],
    ])
    for (const event of events) expect(event.durationMs).toBeGreaterThanOrEqual(0)
  } finally { await cache.close() }

  events.length = 0
  const failing = fixture({ open() { throw Error('private-marker') } }, entry => {
    events.push(entry)
    throw Error('unavailable sink')
  })
  try {
    expect(await failing.run()).toBe(1)
    expect(events.map(e => e.outcome)).toEqual(['available', 'unavailable', 'bypass'])
    expect(JSON.stringify(events)).not.toMatch(/private-marker|notes|aonida:|00000000-0000-4000/)
  } finally { await failing.cache.close() }
})

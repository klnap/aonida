import { expect, test, vi } from 'vite-plus/test'
import { createCacheCoordinator, type CacheProvider } from './coordinator.js'
import { applicationCaching } from './application.js'
import { memoryCache } from './memory.js'
import { createAppServices } from '../../application/app-services.js'

function fixture(provider: CacheProvider = memoryCache()) {
  const coordinator = createCacheCoordinator(provider, {
    namespace: 'fixture', representation: '1', dependencies: () => [], identity: () => 'id',
  })
  return { coordinator, cache: coordinator.scope('application', () => false) }
}

test('disabled and bypass calls never open a store or serve previous values', async () => {
  const disabled = applicationCaching().scope('app', () => false)
  expect(await disabled.set('count', 0)).toBe(false)
  expect(await disabled.get('count')).toBeUndefined()
  expect(await disabled.remember('count', () => false)).toBe(false)
  const open = vi.fn(memoryCache().open)
  const { coordinator, cache } = fixture({ open })
  try {
    expect(await cache.remember('count', { bypass: true }, () => null)).toBeNull()
    expect(open).not.toHaveBeenCalled()
    await cache.set('count', 5)
    expect(await cache.remember('count', { bypass: true }, () => 10)).toBe(10)
    expect(await cache.get('count')).toBe(5)
    expect(open).toHaveBeenCalledTimes(1)
  } finally { await coordinator.close() }
})

test('invalid input fails before opening, unsupported JSON bypasses without poisoning a key', async () => {
  const { coordinator, cache } = fixture(memoryCache({ maxEntryBytes: 512 }))
  try {
    for (const ttl of [0, -1, 0.1, NaN, 86401]) await expect(cache.set('item', 1, { ttl })).rejects.toThrow()
    for (const key of ['', ' ', '😀'.repeat(129), '\uD800']) await expect(cache.get(key)).rejects.toThrow()
    for (const tags of [[], [''], ['x'.repeat(129)], Array(33).fill('a')]) await expect(cache.invalidate({ tags })).rejects.toThrow()
    const cyclic: unknown[] = []
    cyclic.push(cyclic)
    for (const value of [undefined, NaN, 2n, new Date(), new Map(), cyclic, { fn() {} }, { missing: undefined }, 'x'.repeat(500)]) {
      expect(await cache.set('item', value)).toBe(false)
      expect(await cache.remember('item', () => value)).toBe(value)
      expect(await cache.has('item')).toBe(false)
    }
    const original = { nested: [1] }
    await cache.set('copy', original)
    original.nested.push(2)
    expect(await cache.get('copy')).toEqual({ nested: [1] })
  } finally { await coordinator.close() }
})

test('cancellation detaches one waiter, exceptions release flights, and expiry cannot resurrect an older calculation', async () => {
  const { coordinator, cache } = fixture()
  try {
    const gate = Promise.withResolvers<string>()
    const started = Promise.withResolvers<void>()
    const controller = new AbortController()
    const original = cache.remember('item', { signal: controller.signal }, () => { started.resolve(); return gate.promise })
    await started.promise
    const follower = cache.remember('item', () => 'wrong')
    await vi.waitFor(() => expect(coordinator.stats().ttlCoalesced).toBe(1))
    controller.abort()
    await expect(original).rejects.toMatchObject({ name: 'AbortError' })
    gate.resolve('right')
    expect(await follower).toBe('right')
    await expect(cache.remember('error', () => { throw Error('failed') })).rejects.toThrow('failed')
    expect(await cache.remember('error', () => 42)).toBe(42)
    vi.useFakeTimers({ toFake: ['Date'] })
    const late = Promise.withResolvers<number>()
    const calculating = Promise.withResolvers<void>()
    const slow = cache.remember('race', () => { calculating.resolve(); return late.promise })
    await calculating.promise
    await cache.set('race', 2, { ttl: 1 })
    vi.setSystemTime(Date.now() + 2000)
    late.resolve(1)
    expect(await slow).toBe(1)
    expect(await cache.has('race')).toBe(false)
    expect(coordinator.stats().ttlPending).toBe(0)
  } finally { vi.useRealTimers(); await coordinator.close() }
})

test('provider outage backs off, recovers and rejects corrupted data and lost generations', async () => {
  const store = memoryCache().open()
  const get = store.get.bind(store)
  let broken = true
  const { coordinator, cache } = fixture({ timeoutMs: 10, open: () => ({
    async get(key, max) {
      if (broken) throw Error('offline')
      return get(key, max)
    },
    set: store.set.bind(store),
    replace: store.replace!.bind(store),
    close: store.close.bind(store),
  }) })
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    expect(await cache.remember('item', () => 1)).toBe(1)
    expect(await cache.clear()).toBe(false)
    broken = false
    vi.setSystemTime(Date.now() + 1100)
    expect(await cache.set('item', 2)).toBe(true)
    expect(await cache.get('item')).toBe(2)
    await store.close()
    expect(await cache.has('item')).toBe(false)
    expect(coordinator.stats().providerErrors).toBe(1)
  } finally { vi.useRealTimers(); await coordinator.close() }
  const offline = fixture({ timeoutMs: 5, open: () => ({
    async get() { return 'damaged' }, async set() {}, async replace() { return new Promise<boolean>(() => {}) }, close() {},
  }) })
  try {
    expect(await offline.cache.remember('private-key', () => 3)).toBe(3)
    expect(offline.coordinator.stats()).toMatchObject({ ttlCorrupt: 1, providerTimeouts: 1 })
    expect(JSON.stringify(offline.coordinator.stats())).not.toContain('private-key')
  } finally { await offline.coordinator.close() }
})

test('actor and job contexts bypass TTL reads and writes even on a captured root facade', async () => {
  const services = await createAppServices({ models: [], providers: { cache: memoryCache() } })
  try {
    await services.cache.set('summary', 4)
    await services.execution.run({ context: { source: 'system', actor: { type: 'system' } } }, async () => {
      expect(await services.cache.has('summary')).toBe(false)
      expect(await services.cache.set('summary', 8)).toBe(false)
      expect(await services.cache.remember('summary', () => 9)).toBe(9)
    })
    expect(await services.cache.get('summary')).toBe(4)
  } finally { await services.close() }
})

test('flight completion is independent of admission and shutdown releases waiting work', async () => {
  const store = memoryCache().open()
  const close = vi.fn(store.close)
  const { coordinator, cache } = fixture({ maxEntryBytes: 512, open: () => ({ ...store, close }) })
  try {
    for (const value of [new Date(), 'x'.repeat(1024), undefined]) {
      const load = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 20)); return value })
      expect(await Promise.all(Array.from({ length: 8 }, () => cache.remember('item', load)))).toEqual(Array(8).fill(value))
      expect(load).toHaveBeenCalledTimes(1)
      expect(await cache.has('item')).toBe(false)
    }
    const gate = Promise.withResolvers<string>()
    const started = Promise.withResolvers<void>()
    const pending = cache.remember('late', () => { started.resolve(); return gate.promise })
    await started.promise
    await coordinator.close()
    expect(coordinator.stats().ttlPending).toBe(0)
    gate.resolve('done')
    expect(await pending).toBe('done')
    expect(await cache.set('late', 1)).toBe(false)
  } finally { await coordinator.close() }
  expect(close).toHaveBeenCalledTimes(1)
})

test('after deletion a replacement flight owns its witness even when the stale loader finishes first', async () => {
  const { coordinator, cache } = fixture()
  try {
    const start = () => {
      const gate = Promise.withResolvers<string>()
      const ready = Promise.withResolvers<void>()
      const result = cache.remember('item', () => { ready.resolve(); return gate.promise })
      return { gate, ready, result }
    }
    const a = start()
    await a.ready.promise
    expect(await cache.delete('item')).toBe(true)
    const b = start()
    await b.ready.promise
    a.gate.resolve('old')
    expect(await a.result).toBe('old')
    expect(await cache.has('item')).toBe(false)
    b.gate.resolve('new')
    expect(await b.result).toBe('new')
    expect(await cache.get('item')).toBe('new')
  } finally { await coordinator.close() }
})

test('immutable build output stays local, bounded and scoped to the coordinator lifetime', async () => {
  const open = vi.fn(memoryCache().open)
  const { coordinator } = fixture({ open })
  const render = vi.fn(() => '{}')
  coordinator.staticJSON('management-openapi', () => 'x'.repeat(524289))
  expect(coordinator.staticJSON('management-openapi', render)).toBe('{}')
  expect(coordinator.staticJSON('management-openapi', render)).toBe('{}')
  expect(render).toHaveBeenCalledTimes(1)
  expect(open).not.toHaveBeenCalled()
  expect(coordinator.stats()).toMatchObject({ staticHits: 1, staticBytes: 2 })
  await coordinator.close()
  expect(coordinator.stats().staticBytes).toBe(0)
})

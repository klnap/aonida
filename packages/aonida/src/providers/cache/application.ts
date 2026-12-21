import type { cacheCodec, Stored } from './codec.js'
import { randomUUID } from 'node:crypto'
import type { CacheStore } from './coordinator.js'

export interface CacheWriteOptions {
  /** Positive integer seconds. Defaults to the provider's ttlMs. */
  readonly ttl?: number
  readonly tags?: readonly string[]
}
export interface RememberOptions extends CacheWriteOptions {
  readonly bypass?: boolean
  /** Stop waiting without cancelling other callers. */
  readonly signal?: AbortSignal
}
type Load<T> = () => T | Promise<T>
export interface ApplicationCache {
  get<T = unknown>(key: string): Promise<T | undefined>
  has(key: string): Promise<boolean>
  set<T>(key: string, value: T, options?: CacheWriteOptions): Promise<boolean>
  delete(key: string): Promise<boolean>
  invalidate(options: { readonly tags: readonly string[] }): Promise<boolean>
  clear(): Promise<boolean>
  remember<T>(key: string, load: Load<T>): Promise<T>
  remember<T>(key: string, options: RememberOptions, load: Load<T>): Promise<T>
}

interface Runtime {
  ttl: number
  bytes: number
  physicalLimit?: number
  encrypted?: boolean
  codec: ReturnType<typeof cacheCodec>
  sign(key: string, value: Stored): string
  available(): boolean
  access<T>(work: (store: CacheStore<Stored>) => Promise<T>): Promise<{ value: T } | undefined>
}

// A bounded, signed invalidation journal per owner. Lost metadata is a miss.
// Rotation retires the whole generation without enumerating dependent entries.
interface Journal { epoch: string; sequence: number; changes: Record<string, number> }
interface Entry { ttl: number; expires: number; tags: string[]; generation: string; data: string }
const fresh = (): Journal => ({ epoch: randomUUID(), sequence: 0, changes: {} })
const day = 86_400_000

function label(value: string, limit: number) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > limit || Buffer.from(value).toString() !== value)
    throw new TypeError('Cache keys and tags must be nonempty Unicode strings within the byte limit.')
  return value
}
function tags(values: readonly string[]) {
  if (!Array.isArray(values) || values.length > 32) throw new TypeError('Supply at most 32 cache tags.')
  return [...new Set(Array.from(values, value => label(value, 128).trim()))].sort()
}

// Reject lossy JSON conversions rather than returning a different type on a hit.
function serialize(value: unknown, limit: number): string | undefined {
  let remaining = limit
  const visit = (item: unknown, depth: number): boolean => {
    if (--remaining < 0 || depth > 64) return false
    if (item === null || typeof item === 'boolean') return true
    if (typeof item === 'number') return Number.isFinite(item) && !Object.is(item, -0)
    if (typeof item === 'string') return (remaining -= item.length) >= 0
    if (typeof item !== 'object') return false
    const array = Array.isArray(item)
    if (Object.getPrototypeOf(item) !== (array ? Array.prototype : Object.prototype)) return false
    const keys = Reflect.ownKeys(item)
    if (array && keys.length !== item.length + 1) return false
    for (const key of keys) {
      if (array && key === 'length') continue
      if (typeof key !== 'string' || (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length))) return false
      if ((remaining -= key.length) < 0) return false
      const field = Object.getOwnPropertyDescriptor(item, key)
      if (!field?.enumerable || !('value' in field) || !visit(field.value, depth + 1)) return false
    }
    return true
  }
  return visit(value, 0) ? JSON.stringify(value) : undefined
}

export function applicationCaching(runtime?: Runtime) {
  const metrics = { ttlHits: 0, ttlMisses: 0, ttlBypasses: 0, ttlCoalesced: 0, ttlInvalidations: 0,
    ttlRotations: 0, ttlRejected: 0, ttlOversized: 0, ttlExpired: 0, ttlCorrupt: 0, ttlFills: 0, ttlAborted: 0 }
  type Result = { data: string } | { value: unknown }
  type Flight = { result: Promise<Result | undefined>; stop(): void }
  const flights = new Map<string, Flight>()
  let closed = false
  const physicalLimit = runtime?.physicalLimit ?? runtime?.bytes ?? 0
  function encode(key: string, value: unknown) {
    const raw = JSON.stringify(value)
    if (Buffer.byteLength(raw) + 43 > runtime!.bytes) return
    try { return runtime!.encrypted ? runtime!.codec.encode(raw, value => runtime!.sign(key, value)) : runtime!.sign(key, raw) + raw }
    catch { metrics.ttlAborted++; return }
  }
  function decode<T>(key: string, raw?: Stored): T | undefined {
    if (raw === undefined) return
    const body = runtime!.codec.decode(raw, value => runtime!.sign(key, value))
    if (body === null) return
    if (body !== undefined) {
      try { return JSON.parse(body) } catch { /* Corrupt entries are misses. */ }
    }
    metrics.ttlCorrupt++
  }
  function scope(owner: string, restricted: () => boolean): ApplicationCache {
    const prefix = runtime ? 'aonida:ttl:v1:' + runtime.sign(runtime.encrypted ? 'encrypted-scope' : 'scope', owner) : ''
    const journalKey = prefix + ':versions'
    const digest = (kind: string, name: string) => runtime!.sign(prefix + kind, name)
    const allowed = () => !closed && !!runtime?.available() && !restricted()
    const generation = (journal: Journal, id: string, deps: string[]) =>
      journal.epoch + ':' + Math.max(journal.changes[id] ?? 0, ...deps.map(tag => journal.changes[tag] ?? 0))

    async function change(ids?: string[]) {
      if (!allowed()) { metrics.ttlBypasses++; return false }
      for (let i = 0; i < 8; i++) {
        const previous = await runtime!.access(store => store.get(journalKey, physicalLimit))
        if (!previous) break
        let journal = decode<Journal>(journalKey, previous.value)
        if (!journal && runtime!.encrypted && previous.value !== undefined) break
        journal ??= fresh()
        if (!ids) journal = fresh()
        else {
          journal.sequence++
          for (const id of ids) journal.changes[id] = journal.sequence
          if (Object.keys(journal.changes).length > 128 || Buffer.byteLength(JSON.stringify(journal)) + 43 > runtime!.bytes) {
            journal = fresh()
            metrics.ttlRotations++
          }
        }
        const raw = encode(journalKey, journal)
        if (!raw || raw.length > physicalLimit) break
        const write = await runtime!.access(store => store.replace?.(journalKey, previous.value, raw, day) ?? Promise.resolve(false))
        if (!write) break
        if (write.value) { metrics.ttlInvalidations++; return true }
      }
      metrics.ttlAborted++
      return false
    }

    async function snapshot(id: string, initialize: boolean) {
      const key = prefix + ':' + id
      // Read the expected payload before its fence. A successful newer fill
      // changes the expected bytes and makes a late CAS fail.
      const pair = await runtime!.access(async store => store.pair
        ? store.pair(key, journalKey, physicalLimit)
        : [await store.get(key, physicalLimit), await store.get(journalKey, physicalLimit)] as const)
      if (!pair) return
      const [previous, metadata] = pair.value
      let journal = decode<Journal>(journalKey, metadata)
      if (!journal && initialize && (!runtime!.encrypted || metadata === undefined)) {
        const initial = fresh()
        const raw = encode(journalKey, initial)
        if (!raw || raw.length > physicalLimit) return
        const created = await runtime!.access(store => store.replace?.(journalKey, metadata, raw, day) ?? Promise.resolve(false))
        if (!created) return
        journal = created.value ? initial : decode<Journal>(journalKey, (await runtime!.access(s => s.get(journalKey, physicalLimit)))?.value)
      }
      if (!journal) return
      const entry = decode<Entry>(key, previous)
      if (!entry && (Buffer.isBuffer(previous) || runtime!.encrypted && previous !== undefined)) return
      let hit: Entry | undefined
      if (entry?.data !== undefined) {
        if (entry.expires <= Date.now()) metrics.ttlExpired++
        else if (entry.generation === generation(journal, id, entry.tags)) hit = entry
      }
      return { key, previous, journal, hit }
    }
    type Snapshot = NonNullable<Awaited<ReturnType<typeof snapshot>>>
    function options(input: RememberOptions) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(k => !['ttl','tags','signal','bypass'].includes(k)) ||
        (input.bypass !== undefined && typeof input.bypass !== 'boolean') ||
        (input.signal !== undefined && !(input.signal instanceof AbortSignal))) throw new TypeError('Invalid cache options.')
      const ttl = input.ttl === undefined ? runtime?.ttl ?? day : input.ttl * 1000
      if (input.ttl !== undefined && (!Number.isSafeInteger(input.ttl) || ttl < 1 || ttl > day))
        throw new RangeError('Cache ttl must be 1 to 86400 seconds.')
      return { ttl, names: tags(input.tags === undefined ? [] : input.tags) }
    }
    function json(value: unknown) {
      try {
        const result = serialize(value, runtime!.bytes)
        if (result !== undefined) return result
        if (typeof value === 'string' && Buffer.byteLength(value) > runtime!.bytes) metrics.ttlOversized++
      } catch { /* Unsupported data cannot fail a business calculation. */ }
      metrics.ttlRejected++
    }
    async function publish(state: Snapshot, data: string, version: string, deps: string[], ttl: number) {
      if (closed) return false
      if (state.hit?.data === data && state.hit.ttl === ttl && state.hit.generation === version &&
        JSON.stringify(state.hit.tags) === JSON.stringify(deps)) return true
      const body = JSON.stringify({ data, ttl, generation: version, tags: deps, expires: Date.now() + ttl, nonce: randomUUID() })
      if (Buffer.byteLength(body) + 43 > runtime!.bytes) { metrics.ttlOversized++; return false }
      let raw: Stored
      try { raw = runtime!.codec.encode(body, value => runtime!.sign(state.key, value)) }
      catch { metrics.ttlAborted++; return false }
      const result = await runtime!.access(s => s.replace?.(state.key, state.previous, raw, ttl) ?? Promise.resolve(false))
      if (result?.value) metrics.ttlFills++
      else metrics.ttlAborted++
      return !!result?.value
    }
    async function get<T>(key: string) {
      label(key, 512)
      if (!allowed()) { metrics.ttlBypasses++; return }
      const state = await snapshot(digest('key', key), false)
      if (!state?.hit) { metrics.ttlMisses++; return }
      metrics.ttlHits++
      return JSON.parse(state.hit.data) as T
    }
    async function remember<T>(key: string, input: RememberOptions | Load<T>, callback?: Load<T>): Promise<T> {
      label(key, 512)
      const config = typeof input === 'function' ? {} : input
      const load = typeof input === 'function' ? input : callback
      if (typeof load !== 'function') throw new TypeError('A cache calculation is required.')
      const { ttl, names } = options(config)
      const { signal } = config
      signal?.throwIfAborted()
      if (config.bypass || !allowed()) { metrics.ttlBypasses++; return load() }
      const id = digest('key', key)
      const deps = names.map(name => digest('tag', name))
      const state = await snapshot(id, true)
      signal?.throwIfAborted()
      if (!state || closed) { metrics.ttlBypasses++; return load() }
      const version = generation(state.journal, id, deps)
      if (state.hit && state.hit.ttl === ttl && JSON.stringify(state.hit.tags) === JSON.stringify(deps)) {
        metrics.ttlHits++
        return JSON.parse(state.hit.data)
      }
      metrics.ttlMisses++
      const identity = JSON.stringify([state.key, version, ttl, deps])
      const current = flights.get(identity)
      if (current) {
        metrics.ttlCoalesced++
        const shared = await wait(current.result, signal)
        return shared === undefined ? load() : 'data' in shared ? JSON.parse(shared.data) : shared.value as T
      }
      if (flights.size >= 256) { metrics.ttlBypasses++; return load() }
      const pending = Promise.withResolvers<Result | undefined>()
      // A detached caller must not produce an unhandled rejection.
      void pending.promise.catch(() => {})
      const stop = () => {
        clearTimeout(timer)
        if (flights.get(identity) === flight) flights.delete(identity)
        pending.resolve(undefined)
      }
      const flight = { result: pending.promise, stop }
      const timer = setTimeout(stop, 30_000)
      timer.unref()
      flights.set(identity, flight)
      const work = async () => {
        try {
          // An empty slot could become empty again after eviction or expiry.
          // A unique short-lived witness changes this into a present-value CAS.
          // It never locks the key or blocks a calculation on another replica.
          if (!state.hit) {
            const witness = encode(state.key, { nonce: randomUUID() })
            const marked = witness && await runtime!.access(s => s.replace?.(state.key, state.previous, witness, 30_000) ?? Promise.resolve(false))
            if (!marked || !marked.value) {
              metrics.ttlAborted++
              const value = await load()
              pending.resolve({ value })
              return value
            }
            state.previous = witness
          }
          const value = await load()
          if (flights.get(identity) !== flight) { metrics.ttlAborted++; return value }
          const data = json(value)
          if (data !== undefined) {
            await publish(state, data, version, deps, ttl)
            pending.resolve({ data })
          } else pending.resolve({ value })
          return value
        } catch (error) { pending.reject(error); throw error }
        finally { stop() }
      }
      return wait(work(), signal)
    }
    const api: ApplicationCache = {
      get, remember,
      has: async key => (await get(key)) !== undefined,
      async set(key, value, input = {}) {
        label(key, 512)
        const { ttl, names } = options(input)
        if ('signal' in input || 'bypass' in input) throw new TypeError('Invalid cache write options.')
        if (!allowed()) { metrics.ttlBypasses++; return false }
        const data = json(value)
        if (data === undefined) return false
        const id = digest('key', key)
        const state = await snapshot(id, true)
        const deps = names.map(name => digest('tag', name))
        return state ? publish(state, data, generation(state.journal, id, deps), deps, ttl) : false
      },
      async delete(key) { label(key, 512); return runtime ? change([digest('key', key)]) : false },
      async invalidate(input) {
        const names = tags(input?.tags)
        if (!names.length) throw new TypeError('At least one cache tag is required.')
        return runtime ? change(names.map(name => digest('tag', name))) : false
      },
      clear: () => change(),
    }
    return Object.freeze(api)
  }
  return { scope, stats: () => ({ ...metrics, ttlPending: flights.size }), close() {
    closed = true
    for (const flight of flights.values()) flight.stop()
  } }
}

function wait<T>(work: Promise<T>, signal?: AbortSignal) {
  if (!signal) return work
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  return Promise.race([work, cancelled.promise]).finally(() => signal.removeEventListener('abort', abort))
}

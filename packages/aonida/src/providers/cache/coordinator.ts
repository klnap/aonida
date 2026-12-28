import { binaryBinding, cacheCodec, encryptedCodec, encodedLimit, type Stored } from './codec.js'
import { applicationCaching } from './application.js'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { cacheEpoch, compareCacheVersions } from '../../database/cache-version.js'
import type { JsonValue } from '../../models/types.js'
import { OperationError } from '../../errors.js'

export interface VersionSource {
  version?(resources: readonly string[]): Promise<string | undefined>
}

const fingerprintOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url')

export interface CacheStore<T = string> {
  get(key: string, maxBytes: number): Promise<T | undefined>
  /** Return payload then namespace journal in one bounded read, in that order. */
  pair?(key: string, journal: string, maxBytes: number): Promise<readonly [T | undefined, T | undefined]>
  set(key: string, value: T, ttlMs: number): Promise<void>
  /** Atomically store only if the physical value still matches the bounded lookup. */
  replace?(key: string, expected: T | undefined, value: T, ttlMs: number): Promise<boolean>
  close(): void | Promise<void>
  usage?(): { entries: number; bytes: number; evictions: number }
}
export interface CacheOptions {
  readonly minUses?: number
  readonly ttlMs?: number
  readonly maxEntryBytes?: number
  readonly timeoutMs?: number
}
export interface CacheProvider extends CacheOptions {
  readonly compression?: boolean
  readonly open: () => CacheStore
  /** Shared only by replicas in the same deployment. Otherwise each App gets a private key. */
  readonly identity?: () => { namespace: string; secret: string }
}

export function limit(value: number | undefined, fallback: number, max: number) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw new OperationError('INVALID_CONFIG', 'Cache limits must be positive integers within the documented bounds.')
  return value
}
export function cacheSettings(provider: CacheProvider) {
  if (typeof provider?.open !== 'function' || (provider.identity !== undefined && typeof provider.identity !== 'function'))
    throw new OperationError('INVALID_CONFIG', 'Configure providers.cache with a cache provider.')
  const identity = provider.identity?.()
  if (identity && (typeof identity.namespace !== 'string' || !/^[\w.-]{1,100}$/.test(identity.namespace) ||
      typeof identity.secret !== 'string' || Buffer.byteLength(identity.secret) < 32))
    throw new OperationError('INVALID_CONFIG', 'Shared cache requires a deployment namespace and an independent secret of at least 32 bytes.')
  return { ttl: limit(provider.ttlMs, 900000, 86400000), bytes: limit(provider.maxEntryBytes, 262144, 1048576),
    timeout: limit(provider.timeoutMs, 50, 500), identity }
}

export function createCacheCoordinator<Plan>(provider: CacheProvider, policy: {
  encryption?: import('../../encryption.js').Protection
  logger?: import('../../logging.js').Logger
  namespace: string
  representation: string
  dependencies(plan: Plan): string[] | undefined
  identity(plan: Plan): string
}) {
  const { ttl, bytes, timeout, identity } = cacheSettings(provider)
  const minUses = limit(provider.minUses, 1, 16)
  const uses = new Map<string, number>()
  const binding = binaryBinding(provider.open)
  let secret: string | Buffer
  let unavailable = false
  try { secret = identity?.secret ?? binding?.localSecret?.() ?? randomBytes(32) }
  catch {
    // No unsigned or ephemeral publication into persistent shared storage.
    unavailable = true
    secret = randomBytes(32)
  }
  const sign = (key: string, value: Stored) => createHmac('sha256', secret).update(key).update(':').update(value).digest('base64url')
  const { representation } = policy
  const counters = { staticHits: 0, staticBytes: 0, hits: 0, misses: 0, bypasses: 0, coalesced: 0, invalidations: 0, providerErrors: 0, providerTimeouts: 0,
    rejected: 0, attempts: 0, aborted: 0, mismatches: 0, conflicts: 0, incomparable: 0, newer: 0, suspectedRollback: 0,
    corrupt: 0, oversized: 0, versionBypasses: 0, validations: 0, validationMs: 0, lookupMs: 0, populationMs: 0, fills: 0 }
  const flights = new Map<string, Promise<string | undefined>>()
  const observed = new Map<string, string>()
  const keys = policy.encryption
  const plain = cacheCodec(binding?.enabled ?? Boolean(keys && provider.compression !== false), bytes)
  const codec = keys ? encryptedCodec(plain, keys, !!binding, bytes) : plain
  const physicalLimit = keys ? encodedLimit(bytes, !!binding) : bytes
  let store: CacheStore<Stored> | undefined
  let specification: string | undefined
  let pending = 0
  let closed = false
  let retryAfter = unavailable ? Infinity : 0
  if (unavailable) counters.providerErrors++
  // Bound unresolved work even for a provider that ignores its own timeouts.
  async function attempt<T>(work: () => Promise<T>, budget: number): Promise<T | undefined> {
    if (pending >= 8 || budget <= 0) return
    pending++
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([Promise.resolve().then(work).finally(() => { pending-- }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { counters.providerTimeouts++; reject() }, budget) })])
    } catch { return }
    finally { clearTimeout(timer) }
  }
  async function access<T>(work: (s: CacheStore<Stored>) => Promise<T>, deadline: number) {
    if (closed || retryAfter > Date.now()) return
    const result = await attempt(async () => closed ? undefined : ({ value: await work(store ??= binding?.open() ?? provider.open()) }),
      Math.min(timeout, deadline - Date.now()))
    if (!result) {
      counters.providerErrors++
      retryAfter = Date.now() + 1000
    }
    return result
  }
  const application = applicationCaching({
    ttl, bytes, codec, physicalLimit, encrypted: !!keys,
    sign: (key, value) => sign(JSON.stringify(['application-v1', identity?.namespace, key]), value),
    available: () => !closed && retryAfter <= Date.now(),
    access: work => access(work, Date.now() + timeout),
  })
  async function version(database: VersionSource, ids: string[], deadline: number) {
    const start = performance.now()
    const value = await attempt(() => database.version!(ids), Math.min(250, deadline - Date.now()))
    counters.validations++
    counters.validationMs += performance.now() - start
    if (!value) counters.versionBypasses++
    else {
      const group = JSON.stringify(ids)
      const fingerprint = fingerprintOf(value)
      const previous = observed.get(group)
      if (previous && previous !== fingerprint) counters.invalidations++
      if (observed.size >= 128 && !previous) observed.delete(observed.keys().next().value!)
      observed.set(group, fingerprint)
    }
    return value
  }
  return {
    scope: application.scope,
    // This representation depends only on the loaded build. Keep one immutable
    // string locally without moving a large static contract through a remote store.
    staticJSON(_name: 'management-openapi', render: () => string): string {
      if (specification !== undefined) {
        counters.staticHits++
        return specification
      }
      const result = render()
      const size = Buffer.byteLength(result)
      if (!closed && size <= 512 * 1024) {
        specification = result
        counters.staticBytes = size
      }
      return result
    },
    stats() {
      const stats = { ...counters, ...application.stats(), ...codec.metrics, pending }
      try {
        const usage = store?.usage?.()
        if (usage && [usage.entries, usage.bytes, usage.evictions].every(n => Number.isSafeInteger(n) && n >= 0)) {
          return { ...stats, entries: usage.entries, bytes: usage.bytes, evictions: usage.evictions }
        }
      } catch { counters.providerErrors++ }
      return stats
    },
    async close() {
      if (closed) return
      closed = true
      specification = undefined
      counters.staticBytes = 0
      application.close()
      flights.clear()
      observed.clear()
      uses.clear()
      if (store) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([store.close(), new Promise<never>((_, reject) => { timer = setTimeout(reject, timeout) })])
        } catch { counters.providerErrors++ }
        finally { clearTimeout(timer) }
      }
    },
    async read(plan: Plan, eligible: boolean, database: VersionSource, deadline: number,
      check: () => void, load: () => Promise<JsonValue>, signal?: AbortSignal,
      onRepresentation?: (identity: string) => void, partition?: string, readId?: string): Promise<JsonValue> {
      const requestId = policy.logger && (readId ?? randomUUID())
      const phase = (event: string, outcome: string, start: number) => {
        if (!policy.logger || !requestId) return
        try {
          policy.logger({ level: 'debug', component: 'content-cache', event, outcome, requestId, durationMs: performance.now() - start })
        } catch { /* Observations cannot affect cache or origin results. */ }
      }
      const origin = !requestId ? load : async (reason: 'bypass' | 'miss') => {
        const start = performance.now()
        try {
          const value = await load()
          phase('origin', reason, start)
          return value
        } catch (error) {
          phase('origin', 'failed', start)
          throw error
        }
      }
      const bypass = () => { counters.bypasses++; check(); return origin('bypass') }
      if (!eligible || !database.version || closed || retryAfter > Date.now()) return bypass()
      const ids = policy.dependencies(plan)
      if (!ids || ids.length > 32) return bypass()
      const validation = requestId ? performance.now() : 0
      const before = await version(database, ids, deadline)
      phase('version', before ? 'available' : 'unavailable', validation)
      check()
      if (!before) return bypass()
      const epoch = cacheEpoch(before, ids.length + 1)
      if (!epoch) return bypass()
      const canonical = policy.identity(plan)
      const physical = 'aonida:' + policy.namespace + ':v2:' + epoch + ':' +
        sign((keys ? 'encrypted:' : '') + (identity?.namespace ?? ''), fingerprintOf([representation, ids, canonical, partition]))
      const key = physical + ':' + before
      const validated = () => partition === undefined && onRepresentation?.(fingerprintOf([representation, ids, canonical, before]))
      const flight = flights.get(key)
      if (flight) {
        counters.coalesced++
        const waiting = requestId ? performance.now() : 0
        let wake!: () => void
        let timer: ReturnType<typeof setTimeout> | undefined
        const interrupted = new Promise<undefined>(resolve => {
          wake = () => resolve(undefined)
          timer = setTimeout(wake, Math.max(0, deadline - Date.now()))
          signal?.addEventListener('abort', wake, { once: true })
        })
        const shared = await Promise.race([flight, interrupted]).finally(() => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', wake)
        })
        phase('wait', signal?.aborted ? 'cancelled' : shared === undefined ? 'unavailable' : 'follower', waiting)
        check()
        if (shared === undefined) return bypass()
        validated()
        return JSON.parse(shared)
      }
      if (flights.size >= 256) return bypass()
      let finish!: (value?: string) => void
      flights.set(key, new Promise(resolve => { finish = resolve }))
      try {
        const start = performance.now()
        const entry = await access(s => s.get(physical, physicalLimit), deadline)
        counters.lookupMs += performance.now() - start
        check()
        if (!entry) {
          phase('lookup', 'unavailable', start)
          return bypass()
        }
        if (entry.value !== undefined) {
          const raw = codec.decode(entry.value, body => sign(physical, body))
          if (raw === null) return bypass()
          if (raw === undefined && Buffer.isBuffer(entry.value)) {
            counters.corrupt++
            return bypass()
          }
          if (raw !== undefined) {
            try {
              const [expires, evidence, data] = JSON.parse(raw)
              if (expires > Date.now() && evidence === before) {
                validated()
                phase('lookup', 'hit', start)
                counters.hits++
                finish(JSON.stringify(data))
                return data
              }
              if (evidence !== before) {
                counters.mismatches++
                const order = compareCacheVersions(before, evidence)
                if (order !== 'newer') {
                  if (order === 'older') {
                    counters.newer++
                    // An overlapping commit usually explains this. Confirm before diagnosing.
                    if (await version(database, ids, deadline) === before) counters.suspectedRollback++
                  } else counters.incomparable++
                  return bypass()
                }
              }
            } catch { counters.corrupt++ }
          } else counters.corrupt++
        }
        phase('lookup', 'miss', start)
        counters.misses++
        if (minUses > 1) {
          const count = (uses.get(physical) ?? 0) + 1
          if (uses.size >= 1024 && !uses.has(physical)) uses.delete(uses.keys().next().value!)
          if (count < minUses) {
            uses.set(physical, count)
            counters.rejected++
            return bypass()
          }
          uses.delete(physical)
        }
        counters.attempts++
        const data = await origin('miss')
        if (data === null || closed) return data
        const begin = performance.now()
        try {
          const duration = Math.max(1, Math.floor(ttl * (1 - Math.random() * 0.1)))
          const raw = JSON.stringify([Date.now() + duration, before, data])
          const oversized = Buffer.byteLength(raw) + 43 > bytes
          const validating = requestId ? performance.now() : 0
          if (oversized) {
            counters.oversized++
            phase('fill', 'oversized', begin)
          } else if (await version(database, ids, deadline) === before) {
            phase('revalidate', 'current', validating)
            check()
            validated()
            finish(JSON.stringify(data))
            const signed = codec.encode(raw, body => sign(physical, body))
            const writing = requestId ? performance.now() : 0
            const stored = await access(async s => {
              if (!s.replace) throw Error('Atomic cache replacement unavailable')
              return s.replace(physical, entry.value, signed, duration)
            }, deadline)
            phase('fill', !stored ? 'unavailable' : stored.value ? 'stored' : 'conflict', writing)
            if (stored?.value) counters.fills++
            else if (stored) counters.conflicts++
          } else {
            phase('revalidate', 'changed-or-unavailable', validating)
            counters.aborted++
          }
        } catch { counters.providerErrors++ }
        finally { counters.populationMs += performance.now() - begin }
        check()
        return data
      } finally { finish(); flights.delete(key) }
    },
  }
}

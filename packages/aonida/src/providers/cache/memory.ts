import { binaryStore, type Stored } from './codec.js'
import { limit, type CacheOptions, type CacheProvider } from './coordinator.js'

export function memoryCache(options: CacheOptions & { compression?: boolean; maxEntries?: number; maxBytes?: number } = {}): CacheProvider {
  const capacity = limit(options.maxEntries, 1024, 100000)
  const budget = limit(options.maxBytes, 16 * 1024 * 1024, 1024 ** 3)
  return { ...options, open: binaryStore(options.compression, () => {
    const entries = new Map<string, { value: Stored; expires: number; size: number }>()
    let bytes = 0
    let evictions = 0
    const remove = (key: string) => {
      bytes -= entries.get(key)?.size ?? 0
      entries.delete(key)
    }
    const timer = setInterval(() => {
      const now = Date.now()
      for (const [key, entry] of entries) if (entry.expires <= now) remove(key)
    }, 30000)
    timer.unref()
    return {
      async get(key) {
        const entry = entries.get(key)
        if (!entry) return
        remove(key)
        if (entry.expires <= Date.now()) return
        entries.set(key, entry)
        bytes += entry.size
        return entry.value
      },
      async pair(key, journal) {
        const [value, metadata] = await Promise.all([this.get(key, 0), this.get(journal, 0)])
        return [value, metadata] as const
      },
      async set(key, value, ttl) { put(key, value, ttl) },
      async replace(key, expected, value, ttl) {
        const previous = entries.get(key)
        if (previous && previous.expires <= Date.now()) remove(key)
        if (entries.get(key)?.value !== expected) return false
        return put(key, value, ttl)
      },
      usage: () => ({ bytes, entries: entries.size, evictions }),
      close() { clearInterval(timer); entries.clear(); bytes = 0 },
    }
    function put(key: string, value: Stored, ttl: number) {
      const size = Buffer.byteLength(value) + Buffer.byteLength(key)
      if (size > budget) return false
      remove(key)
      while (entries.size >= capacity || bytes + size > budget) {
        remove(entries.keys().next().value!)
        evictions++
      }
      entries.set(key, { value, expires: Date.now() + ttl, size })
      bytes += size
      return true
    }
  }) }
}

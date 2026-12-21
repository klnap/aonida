import type { Pool } from 'pg'

// Keep the native driver off the public adapter. Only the owning adapter closes it.
const pools = new WeakMap<object, { url: string; resolve(): Promise<Pool> }>()

export function bindPool(adapter: object, url: string, resolve: () => Promise<Pool>) {
  pools.set(adapter, { url, resolve })
}

export function poolBinding(adapter: object | undefined) {
  return adapter && pools.get(adapter)
}

export function applicationPool(adapter: object | undefined) {
  return poolBinding(adapter)?.resolve()
}

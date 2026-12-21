import type { Pool } from 'pg'

// Keep the native driver off the public adapter. Only the owning adapter closes it.
const pools = new WeakMap<object, () => Promise<Pool>>()

export function bindPool(adapter: object, resolve: () => Promise<Pool>) {
  pools.set(adapter, resolve)
}

export function applicationPool(adapter: object | undefined) {
  return adapter && pools.get(adapter)?.()
}

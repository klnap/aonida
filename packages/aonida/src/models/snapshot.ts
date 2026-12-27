// Snapshot author-owned data without cloning schema instances or opaque operation identities.
export function snapshot<T>(value: T): T
export function snapshot(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(snapshot))
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return value
  const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item)]))
  const extend = Object.getOwnPropertyDescriptor(value, 'extend')
  if (extend && !extend.enumerable && typeof extend.value === 'function')
    Object.defineProperty(copy, 'extend', extend)
  return Object.freeze(copy)
}

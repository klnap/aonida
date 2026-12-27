export function isJsonValue(value: unknown, active = new Set<object>()): value is import('./types.js').JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (active.has(value)) return false
  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) return false
  }
  active.add(value)
  const valid = Array.isArray(value)
    ? value.every(item => isJsonValue(item, active))
    : Object.values(value).every(item => isJsonValue(item, active))
  active.delete(value)
  return valid
}

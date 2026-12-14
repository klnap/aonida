// Follow submitted identities through nested array and block reordering. Deleted rows have no target.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function occurrencePath(path: string, before: unknown, current: unknown): string | undefined {
  const resolved: string[] = []
  for (const part of path.split('.')) {
    if (Array.isArray(before) && /^\d+$/.test(part)) {
      if (!Array.isArray(current)) return undefined
      const row = before[Number(part)]
      const index = isRecord(row) && typeof row.id === 'string'
        ? current.findIndex(item => isRecord(item) && item.id === row.id) : Number(part)
      if (index < 0 || index >= current.length) return undefined
      before = row
      current = current[index]
      resolved.push(String(index))
    } else {
      before = isRecord(before) ? before[part] : undefined
      current = isRecord(current) ? current[part] : undefined
      resolved.push(part)
    }
  }
  return resolved.join('.')
}

import { equalContent } from '../diff.js'

type Values = Readonly<Record<string, unknown>>
export interface Projection {
  values: Record<string, unknown>
  sources: Map<string, string>
  conflicts: Map<string, string[]>
}

// Layers arrive in descending priority. An unchanged field inherits the next
// layer, even though each campaign checkpoint stores a complete document.
export function mergeCheckpoint(projection: Projection, base: Values, values: Values, release: string) {
  for (const field of new Set([...Object.keys(base), ...Object.keys(values)])) {
    if (equalContent(base[field], values[field])) continue
    const owner = projection.sources.get(field)
    if (owner) {
      if (!equalContent(projection.values[field], values[field])) {
        const previous = projection.conflicts.get(field) ?? [owner]
        projection.conflicts.set(field, [...previous, release])
      }
      continue
    }
    projection.sources.set(field, release)
    if (Object.hasOwn(values, field)) projection.values[field] = values[field]
    else delete projection.values[field]
  }
}

export function projectCheckpoint(base: Values, values: Values, release: string): Projection {
  const projection = { values: { ...base }, sources: new Map<string, string>(), conflicts: new Map<string, string[]>() }
  mergeCheckpoint(projection, base, values, release)
  return projection
}

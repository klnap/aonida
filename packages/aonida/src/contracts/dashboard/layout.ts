/** Persisted Dashboard layout customization. One authoritative contract shared by the API and the Dashboard. */
export const layoutPreferenceVersion = 1
export const layoutScopePattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const identifier = layoutScopePattern
const maximumEntries = 200

/** A stored customization. It records placement only, never rendered components or document values. */
export interface LayoutPreference {
  readonly version: typeof layoutPreferenceVersion
  /** Ordered entry identifiers per zone. */
  readonly zones: Readonly<Record<string, readonly string[]>>
  readonly hidden: readonly string[]
}

/** A stored preference with its optimistic-concurrency revision. */
export interface StoredLayoutPreference {
  readonly preference: LayoutPreference
  readonly revision: number
}

export interface LayoutPreferenceState {
  readonly personal?: StoredLayoutPreference
  readonly project?: StoredLayoutPreference
}

/** Accepts data of unknown shape. Unsupported versions and malformed or oversized payloads yield `undefined`, never a partial layout. */
export function parseLayoutPreference(raw: unknown): LayoutPreference | undefined {
  if (typeof raw !== 'object' || raw === null) return
  const value = raw as { version?: unknown; zones?: unknown; hidden?: unknown }
  if (value.version !== layoutPreferenceVersion || typeof value.zones !== 'object' || value.zones === null || Array.isArray(value.zones) || !Array.isArray(value.hidden)) return
  const zones: Record<string, string[]> = {}
  let count = 0
  for (const [zone, ids] of Object.entries(value.zones)) {
    if (!identifier.test(zone) || !Array.isArray(ids)) return
    for (const id of ids) if (typeof id !== 'string' || !identifier.test(id)) return
    count += ids.length
    zones[zone] = ids as string[]
  }
  if (count > maximumEntries || value.hidden.length > maximumEntries || value.hidden.some(id => typeof id !== 'string' || !identifier.test(id))) return
  return { version: layoutPreferenceVersion, zones, hidden: value.hidden as string[] }
}

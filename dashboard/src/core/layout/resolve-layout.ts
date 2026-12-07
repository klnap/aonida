import { LayoutDefinitionError, layoutPreferenceVersion } from './types.js'
import type { LayoutDefinition, LayoutEntry, LayoutPreference, LayoutSource, ResolvedLayout } from './types.js'

const identifier = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const maximumEntries = 200

/** Rejects a definition whose identifiers or placements would make persisted layouts ambiguous. */
export function validateLayoutDefinition(definition: LayoutDefinition): void {
  if (!identifier.test(definition.id)) throw new LayoutDefinitionError(`Invalid layout id: ${definition.id}`)
  const zones = new Set<string>()
  for (const zone of definition.zones) {
    if (!identifier.test(zone.id) || zones.has(zone.id)) throw new LayoutDefinitionError(`Invalid or duplicate zone in ${definition.id}: ${zone.id}`)
    zones.add(zone.id)
  }
  if (!zones.size) throw new LayoutDefinitionError(`Layout ${definition.id} needs at least one zone.`)
  const entries = new Set<string>()
  for (const entry of definition.entries) {
    if (!identifier.test(entry.id) || entries.has(entry.id)) throw new LayoutDefinitionError(`Invalid or duplicate entry in ${definition.id}: ${entry.id}`)
    entries.add(entry.id)
    const allowed = entry.allowedZones ?? [entry.zone]
    if (!zones.has(entry.zone) || !allowed.includes(entry.zone) || allowed.some(zone => !zones.has(zone))) {
      throw new LayoutDefinitionError(`Entry ${definition.id}/${entry.id} uses an unknown or disallowed zone.`)
    }
    if (entry.required && entry.hideable) throw new LayoutDefinitionError(`Entry ${definition.id}/${entry.id} cannot be both required and hideable.`)
  }
  if (entries.size > maximumEntries) throw new LayoutDefinitionError(`Layout ${definition.id} exceeds ${maximumEntries} entries.`)
}

/** Accepts stored data of unknown shape. Unsupported versions and malformed payloads yield `undefined`, never a partial layout. */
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

/**
 * Resolves what to render. The highest available layer wins as a whole: personal, then project default, then the developer
 * definition. A stored layer is reconciled with the registered entries, so removed entries vanish, new entries appear
 * in their developer position, disallowed moves fall back to the default zone, and required entries are always shown.
 */
export function resolveLayout(definition: LayoutDefinition, layers: { readonly personal?: LayoutPreference | undefined; readonly project?: LayoutPreference | undefined } = {}): ResolvedLayout {
  const source: LayoutSource = layers.personal ? 'personal' : layers.project ? 'project' : 'developer'
  const preference = layers.personal ?? layers.project
  const byId = new Map(definition.entries.map(entry => [entry.id, entry]))
  const placed = new Map<string, string>()
  const zones: Record<string, LayoutEntry[]> = Object.fromEntries(definition.zones.map(zone => [zone.id, []]))
  const hiddenIds = new Set<string>()
  const place = (entry: LayoutEntry, zone: string) => {
    placed.set(entry.id, zone)
    zones[zone]!.push(entry)
  }
  if (preference) {
    for (const id of preference.hidden) {
      const entry = byId.get(id)
      if (entry && !entry.required && entry.hideable) hiddenIds.add(id)
    }
    for (const zone of definition.zones) {
      for (const id of preference.zones[zone.id] ?? []) {
        const entry = byId.get(id)
        if (!entry || placed.has(id) || hiddenIds.has(id) || !(entry.allowedZones ?? [entry.zone]).includes(zone.id)) continue
        place(entry, zone.id)
      }
    }
  }
  for (const entry of definition.entries) {
    if (placed.has(entry.id) || hiddenIds.has(entry.id)) continue
    place(entry, entry.zone)
  }
  return {
    source,
    zones,
    hidden: definition.entries.filter(entry => hiddenIds.has(entry.id)),
  }
}

/** Builds the preference that reproduces a resolved arrangement, for saving after customization. */
export function toLayoutPreference(layout: Pick<ResolvedLayout, 'zones' | 'hidden'>): LayoutPreference {
  return {
    version: layoutPreferenceVersion,
    zones: Object.fromEntries(Object.entries(layout.zones).map(([zone, entries]) => [zone, entries.map(entry => entry.id)])),
    hidden: layout.hidden.map(entry => entry.id),
  }
}

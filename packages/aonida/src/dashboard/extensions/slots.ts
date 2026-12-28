import type { ComponentType } from 'react'
import type { DashboardExtension, DashboardInjectionContext, DashboardInjectionZoneContexts, DashboardWidget } from './dashboard-actions.js'

export interface Position {
  readonly order?: number
  readonly before?: string
  readonly after?: string
}

export function positionEntries<T extends Position & { readonly id: string }>(entries: readonly T[], registered = false): T[] {
  const remaining = new Map<string, T>()
  const edges = new Map<string, Set<string>>()
  for (const entry of entries) {
    if (remaining.has(entry.id)) throw new Error(`Duplicate contribution: ${entry.id}`)
    if (!Number.isFinite(entry.order ?? 100)) throw new Error(`Invalid order for ${entry.id}`)
    remaining.set(entry.id, entry)
    edges.set(entry.id, new Set())
  }
  for (const entry of entries) {
    for (const direction of ['before', 'after'] as const) {
      const reference = entry[direction]
      if (reference === undefined) continue
      const optional = reference.startsWith('?')
      const target = optional ? reference.slice(1) : reference
      if (!remaining.has(target)) {
        if ((optional || registered) && target) continue
        throw new Error(`Missing ${direction} target "${target}" for ${entry.id}`)
      }
      edges.get(direction === 'before' ? target : entry.id)?.add(direction === 'before' ? entry.id : target)
    }
  }
  const sorted = [...entries].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || (a.id < b.id ? -1 : 1))
  const result: T[] = []
  while (remaining.size) {
    const next = sorted.find(entry => remaining.has(entry.id) && !edges.get(entry.id)?.size)
    if (!next) throw new Error(`Dashboard position cycle: ${[...remaining.keys()].join(', ')}`)
    result.push(next)
    remaining.delete(next.id)
    for (const predecessors of edges.values()) predecessors.delete(next.id)
  }
  return result
}

/** Position plan entries independently at the target where each contribution renders. */
export function positionPlanEntries<T extends Position & {
  readonly id: string
  readonly target: string
  readonly to?: string
}>(entries: readonly T[]): T[] {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  for (const entry of entries) {
    const target = entry.to ?? entry.target
    for (const direction of ['before', 'after'] as const) {
      const reference = entry[direction]
      if (reference === undefined) continue
      const optional = reference.startsWith('?')
      const id = optional ? reference.slice(1) : reference
      const anchor = byId.get(id)
      if (!optional && anchor && (anchor.to ?? anchor.target) !== target) {
        const anchorTarget = anchor.to ?? anchor.target
        throw new Error(`Dashboard position ${direction} anchor ${id} for ${entry.id} targets ${anchorTarget}, while the contribution targets ${target}. Use a local anchor or move the contribution.`)
      }
    }
  }
  const groups = new Map<string, T[]>()
  for (const entry of entries) {
    const target = entry.to ?? entry.target
    const group = groups.get(target) ?? []
    group.push(entry)
    groups.set(target, group)
  }
  return [...groups.keys()].sort().flatMap(target =>
    positionEntries(groups.get(target)!),
  )
}

type Component<C> = ComponentType<{ readonly context: C }>
type Contribution<C> = Position & {
  readonly id: string
  readonly component: Component<C>
  readonly model?: string
  readonly permission?: string
  readonly optional?: boolean
}
type SlotValue<C> = Component<C> | Contribution<C> | readonly Contribution<C>[]
export type DashboardSlots = {
  readonly [K in keyof DashboardInjectionZoneContexts]?: SlotValue<DashboardInjectionZoneContexts[K]>
} & Readonly<Record<string, SlotValue<any>>>
export type SlotOverrides = Readonly<Record<string, false | (Position & { readonly component?: Component<DashboardInjectionContext> })>>

export function normalizeSlots(extension: DashboardExtension, overrides: SlotOverrides): DashboardExtension {
  const widgets = [...(extension.widgets ?? [])]
  for (const [zone, value] of Object.entries(extension.slots ?? {})) {
    const entries = Array.isArray(value) ? value : [value]
    for (const item of entries) {
      const entry: Contribution<DashboardInjectionContext> = item && 'component' in Object(item)
        ? item : { id: zone, component: item }
      widgets.push({ ...entry, zone, ...(entry.model ? { models: [entry.model] } : {}) })
    }
  }
  if (!widgets.length) return extension
  return { ...extension, widgets: widgets.flatMap(widget => {
    const override = overrides[`${extension.id}.${widget.id}`]
    if (override === false) return [widget]
    if (!override) return [widget]
    const { order, before, after, component } = override
    return [{ ...widget, ...(order !== undefined && { order }), ...(before && { before }),
      ...(after && { after }), component: component ?? widget.component }]
  }) }
}

type Entry = DashboardWidget & { readonly identity: string }
const compiled = new WeakMap<readonly DashboardExtension[], Map<string, readonly Entry[]>>()

export function slotRegistry(extensions: readonly DashboardExtension[], overrides: SlotOverrides = {}) {
  const cached = compiled.get(extensions)
  if (cached) return cached
  const zones = new Map<string, Entry[]>()
  for (const extension of extensions) {
    for (const widget of extension.widgets ?? []) {
      const entries = zones.get(widget.zone) ?? []
      entries.push({ ...widget, identity: `${extension.id}.${widget.id}` })
      zones.set(widget.zone, entries)
    }
  }
  for (const [zone, entries] of zones) {
    const ordered = positionEntries(entries.map(entry => ({ ...entry, id: entry.identity })))
    const active = ordered.filter(entry => overrides[entry.identity] !== false)
    zones.set(zone, active.length === ordered.length ? ordered : positionEntries(active, true))
  }
  compiled.set(extensions, zones)
  return zones
}

export function visibleExtensions(extensions: readonly DashboardExtension[], modules: readonly string[] = []) {
  const visible = extensions.filter(extension => !extension.module || modules.includes(extension.module))
  const owners = new Set(visible.map(item => item.id))
  const filtered = new Map<string, readonly Entry[]>()
  for (const [zone, entries] of slotRegistry(extensions)) {
    if (zone.startsWith('module.') && !owners.has(zone.split('.')[1] ?? '')) continue
    const active = entries.filter(entry => owners.has(entry.identity.split('.')[0] ?? ''))
    // Registration validated every required anchor. A hidden anchor contributes no edge.
    filtered.set(zone, active.length === entries.length ? entries : positionEntries(active, true))
  }
  compiled.set(visible, filtered)
  return visible
}

export function bindDashboardModules(modules: readonly DashboardExtension[], registry: Readonly<Record<string, readonly string[]>>) {
  return modules.map(extension => {
    const dependencies = registry[extension.id]
    if (!Object.hasOwn(registry, extension.id) || !dependencies || extension.module && extension.module !== extension.id) {
      throw new Error(`Unknown Dashboard module: ${extension.id}`)
    }
    return { ...extension, module: extension.id, dependencies }
  })
}

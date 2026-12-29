import type {
  DashboardExtension,
  DashboardInjectionContext,
  DashboardPlanEntry,
} from './dashboard-actions.js'
import { dashboardPlanTarget, isUnknownBuiltinTarget, targetKind } from './plan-targets.js'
import { positionPlanEntries } from './slots.js'

export interface CompiledDashboardPlanEntry extends DashboardPlanEntry {
  readonly owner: string
  readonly identity: string
}

export interface DashboardPlanMetadata {
  readonly zones: readonly string[]
  readonly owners: readonly string[]
  readonly entries: readonly CompiledDashboardPlanEntry[]
  readonly byTarget: ReadonlyMap<string, readonly CompiledDashboardPlanEntry[]>
}

const segment = /^[a-z][a-zA-Z0-9-]{0,62}$/
const targetPattern = /^[a-z][a-zA-Z0-9-]*(?:\.[a-z][a-zA-Z0-9-]*)+$/

function exclusiveGroup(operation: DashboardPlanEntry['operation']) {
  if (operation === 'configure') return 'configure'
  if (operation === 'replace' || operation === 'remove' || operation === 'move') return 'source'
  return undefined
}

function scopesOverlap(a: CompiledDashboardPlanEntry, b: CompiledDashboardPlanEntry) {
  return (['models', 'views', 'fields'] as const).every((key) => {
    const left = a[key]
    const right = b[key]
    return !left?.length || !right?.length || left.some((value) => right.includes(value))
  })
}

export function compileDashboardPlan(
  extensions: readonly DashboardExtension[],
): DashboardPlanMetadata {
  const entries: CompiledDashboardPlanEntry[] = []
  const identities = new Set<string>()
  const singletons = new Map<string, CompiledDashboardPlanEntry[]>()
  for (const extension of extensions) {
    if (!segment.test(extension.id))
      throw new Error(`Invalid Dashboard extension owner: ${extension.id}`)
    for (const contribution of extension.plan ?? []) {
      const identity = `${extension.id}.${contribution.id}`
      if (!segment.test(contribution.id) || identities.has(identity))
        throw new Error(`Duplicate or invalid Dashboard extension: ${identity}`)
      if (!targetPattern.test(contribution.target))
        throw new Error(`Invalid Dashboard target: ${contribution.target}`)
      if (isUnknownBuiltinTarget(contribution.target))
        throw new Error(`Unknown built-in Dashboard target ${contribution.target} in ${identity}`)
      if (
        !['zone', 'configure', 'wrap', 'replace', 'move', 'remove'].includes(contribution.operation)
      )
        throw new Error(`Invalid Dashboard operation: ${identity}`)
      if (!Number.isFinite(contribution.order ?? 100))
        throw new Error(`Invalid Dashboard order: ${identity}`)
      if (
        ['zone', 'configure', 'wrap', 'replace'].includes(contribution.operation) &&
        !contribution.component
      )
        throw new Error(`Dashboard ${contribution.operation} requires a component: ${identity}`)
      if (
        contribution.operation === 'move' &&
        (!contribution.to || !targetPattern.test(contribution.to))
      )
        throw new Error(`Dashboard move requires a valid destination: ${identity}`)
      if (contribution.to && isUnknownBuiltinTarget(contribution.to))
        throw new Error(`Unknown built-in Dashboard destination ${contribution.to} in ${identity}`)
      if (contribution.operation !== 'move' && contribution.to)
        throw new Error(`Only Dashboard move accepts a destination: ${identity}`)
      if (contribution.operation === 'remove' && contribution.component)
        throw new Error(`Dashboard remove does not accept a component: ${identity}`)
      if ((contribution.operation === 'zone' && targetKind(contribution.target) !== 'zone') ||
          (contribution.to && targetKind(contribution.to) !== 'zone'))
        throw new Error(`Dashboard contribution ${identity} needs a multi-item zone`)
      if (contribution.operation === 'move' && !contribution.component &&
          !dashboardPlanTarget(contribution.target)?.movableRenderer)
        throw new Error(`Dashboard move ${identity} needs a component because ${contribution.target} has no built-in renderer`)
      for (const scope of [contribution.models, contribution.fields, contribution.views])
        if (scope !== undefined && (!Array.isArray(scope) || !scope.length || scope.some(key => typeof key !== 'string' || !key)))
          throw new Error(`Invalid Dashboard scope: ${identity}`)
      identities.add(identity)
      const entry = { ...contribution, owner: extension.id, identity }
      const conflictGroup = exclusiveGroup(contribution.operation)
      if (conflictGroup) {
        const key = `${conflictGroup}:${contribution.target}`
        const prior = singletons.get(key) ?? []
        const conflict = prior.find((item) => scopesOverlap(item, entry))
        if (conflict)
          throw new Error(`Conflicting Dashboard ${contribution.operation} at ${contribution.target}: ${conflict.identity}, ${identity}`)
        prior.push(entry)
        singletons.set(key, prior)
      }
      entries.push(entry)
    }
  }
  // Check dependency edges separately from before/after ordering.
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const edges = new Map<string, { readonly target: string; readonly identity: string }[]>()
  for (const entry of entries) {
    const parent = entry.to ?? entry.target
    const child = entry.operation === 'move' ? entry.target : entry.identity
    edges.set(parent, [...(edges.get(parent) ?? []), { target: child, identity: entry.identity }])
  }
  const path: { readonly target: string; readonly identity?: string }[] = []
  function visit(name: string) {
    if (visiting.has(name)) {
      const start = path.findIndex(item => item.target === name)
      const cycle = [...path.slice(start), { target: name }]
      const targets = cycle.map(item => item.target).join(' -> ')
      const owners = path.slice(start).map(item => item.identity).filter(Boolean).join(' -> ')
      throw new Error(`Dashboard target cycle ${targets}${owners ? ` through ${owners}` : ''}`)
    }
    if (visited.has(name)) return
    visiting.add(name)
    path.push({ target: name })
    for (const edge of edges.get(name) ?? []) {
      path[path.length - 1] = { target: name, identity: edge.identity }
      visit(edge.target)
      path[path.length - 1] = { target: name }
    }
    path.pop()
    visiting.delete(name)
    visited.add(name)
  }
  for (const target of edges.keys()) visit(target)
  const ordered = positionPlanEntries(entries.map((entry) => ({ ...entry, id: entry.identity })))
  const byTarget = new Map<string, CompiledDashboardPlanEntry[]>()
  for (const entry of ordered) {
    const source = byTarget.get(entry.target) ?? []
    source.push(entry)
    byTarget.set(entry.target, source)
    if (entry.to) {
      const destination = byTarget.get(entry.to) ?? []
      destination.push(entry)
      byTarget.set(entry.to, destination)
    }
  }
  const zones = [...byTarget.keys()].sort()
  const result = Object.freeze({
    zones: Object.freeze(zones),
    owners: Object.freeze([...new Set(ordered.map((entry) => entry.owner))].sort()),
    entries: Object.freeze(ordered),
    byTarget: new Map([...byTarget].map(([target, targetEntries]) => [target, Object.freeze(targetEntries)])),
  })
  return result
}

export function selectDashboardPlan(
  plan: DashboardPlanMetadata,
  target: string,
  context: DashboardInjectionContext = {},
) {
  const matches = (values: readonly string[] | undefined, value: string | undefined) =>
    !values?.length || (value !== undefined && values.includes(value))
  const selected = (plan.byTarget.get(target) ?? []).filter(
    (entry) =>
      (entry.target === target || (entry.operation === 'move' && entry.to === target)) &&
      matches(entry.models, context.model) &&
      matches(entry.views, context.view) &&
      (matches(entry.fields, context.field) || matches(entry.fields, context.schemaField)),
  )
  // The concrete form path and schema path become aliases only inside a mounted field.
  if (context.schemaField && context.schemaField !== context.field && selected.length > 1) {
    const seen = new Map<string, string>()
    for (const entry of selected) {
      const group = exclusiveGroup(entry.operation)
      if (!group || entry.target !== target) continue
      const prior = seen.get(group)
      if (prior) throw new Error(`Conflicting Dashboard ${entry.operation} at ${target}: ${prior}, ${entry.identity}`)
      seen.set(group, entry.identity)
    }
  }
  return selected
}

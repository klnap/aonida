import { OperationError } from 'aonida/errors'
import type { LocalTransactionAPI, OperationContext } from '../content/types.js'
import type { HierarchySnapshot, HierarchyPlacement } from './persistence.js'

export async function visibleHierarchy(snapshot: HierarchySnapshot, api: LocalTransactionAPI,
  context: OperationContext, locale?: string, stage: 'draft' | 'published' = 'draft'): Promise<HierarchySnapshot> {
  const readable = new Set<string>()
  for (const { id } of snapshot.nodes) {
    if (await api.hasRecordAccess({ operation: 'read', model: snapshot.model, id, context, stage, ...(locale ? { locale } : {}) })) readable.add(id)
  }
  const ranks = new Map<string | null, number>()
  const nodes = snapshot.nodes.filter(node => node.mpath.split('.').every(id => readable.has(id)))
    .sort((a, b) => a.rank - b.rank)
    .map(node => {
      const rank = ranks.get(node.parentId) ?? 0
      ranks.set(node.parentId, rank + 1)
      return { ...node, rank }
    })
  return { ...snapshot, nodes }
}

export function deniedHierarchy(): never {
  throw new OperationError('RECORD_ACCESS_DENIED', 'This hierarchy change is not available.')
}

/** The Organizer submits the complete visible tree. Keep inaccessible placements in their original slots. */
export function mergeHierarchy(full: HierarchySnapshot, visible: HierarchySnapshot, proposed: readonly HierarchyPlacement[]) {
  const before = new Map(visible.nodes.map(node => [node.id, node]))
  const after = new Map(proposed.map(node => [node.id, node]))
  if (after.size !== proposed.length || after.size !== before.size ||
      proposed.some(node => !before.has(node.id) || node.parentId !== null && !before.has(node.parentId))) deniedHierarchy()
  const changed = new Set<string>()
  const moved = new Set<string>()
  for (const node of proposed) {
    const old = before.get(node.id)!
    if (old.parentId === node.parentId && old.rank === node.rank) continue
    changed.add(node.id)
    if (old.parentId) changed.add(old.parentId)
    if (node.parentId) changed.add(node.parentId)
    if (old.parentId !== node.parentId) moved.add(node.id)
  }
  const placements: HierarchyPlacement[] = []
  const reserved = new Map<string | null, Set<number>>()
  for (const node of full.nodes) {
    if (node.mpath.split('.').some(id => moved.has(id))) {
      if (!before.has(node.id)) deniedHierarchy()
      changed.add(node.id)
    }
    if (before.has(node.id)) continue
    placements.push({ id: node.id, parentId: node.parentId, rank: node.rank })
    const slots = reserved.get(node.parentId) ?? new Set<number>()
    slots.add(node.rank)
    reserved.set(node.parentId, slots)
  }
  const counts = new Map<string | null, number>()
  const next = new Map<string | null, number>()
  for (const node of [...proposed].sort((a, b) => a.rank - b.rank)) {
    const index = counts.get(node.parentId) ?? 0
    if (node.rank !== index) deniedHierarchy()
    counts.set(node.parentId, index + 1)
    let rank = next.get(node.parentId) ?? 0
    while (reserved.get(node.parentId)?.has(rank)) rank++
    next.set(node.parentId, rank + 1)
    placements.push({ ...node, rank })
  }
  return { placements, changed }
}

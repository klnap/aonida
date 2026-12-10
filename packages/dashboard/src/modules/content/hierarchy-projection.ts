import type { HierarchyPlacement } from '@aonida/runtime/dashboard-contract'

export type HierarchyDropPosition = 'before' | 'after' | 'on'
export type HierarchyRow = { id: string; depth: number }
export type HierarchyMove = { parentId: string | null; rank: number }
export type HierarchySlot = HierarchyMove & { depth: number }

export function createHierarchySlotProjector(
  nodes: readonly HierarchyPlacement[],
  rows: readonly HierarchyRow[],
  sourceIndex: number,
) {
  const source = rows[sourceIndex]!
  const rowAt = (index: number) => index < 0 ? undefined : rows[index < sourceIndex ? index : index + 1]
  const ranks = new Map(Array.from(orderedHierarchyChildren(nodes, source.id), ([parent, siblings]) =>
    [parent, new Map(siblings.map((node, rank) => [node.id, rank]))]))
  return (slot: number, depthChange: number): HierarchySlot => {
    const before = rowAt(slot - 1)
    const after = rowAt(slot)
    const maxDepth = before ? before.depth + 1 : 0
    const depth = Math.max(after?.depth ?? 0, Math.min(maxDepth, source.depth + depthChange))
    let parentId: string | null = null
    if (depth > 0) {
      for (let index = slot - 1; index >= 0; index--) {
        const row = rowAt(index)
        if (row?.depth === depth - 1) {
          parentId = row.id
          break
        }
      }
    }
    const siblings = ranks.get(parentId)
    const nextRank = after?.depth === depth ? siblings?.get(after.id) : undefined
    return { parentId, rank: nextRank ?? siblings?.size ?? 0, depth }
  }
}

function orderedHierarchyChildren(nodes: readonly HierarchyPlacement[], excludedId?: string) {
  const children = new Map<string | null, HierarchyPlacement[]>()
  for (const node of nodes) {
    if (node.id === excludedId) continue
    const siblings = children.get(node.parentId) ?? []
    siblings.push(node)
    children.set(node.parentId, siblings)
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))
  return children
}

export function placeHierarchyNode<T extends HierarchyPlacement>(
  nodes: readonly T[], id: string, parentId: string | null, rank: number,
): T[] {
  const moving = nodes.find(node => node.id === id)
  if (!moving) return [...nodes]
  const ordered = (parent: string | null) => nodes.filter(node => node.parentId === parent && node.id !== id)
    .sort((left, right) => left.rank - right.rank || left.id.localeCompare(right.id))
  const targetSiblings = ordered(parentId)
  targetSiblings.splice(rank, 0, moving)
  const ranks = new Map(targetSiblings.map((node, index) => [node.id, index]))
  if (moving.parentId !== parentId) {
    ordered(moving.parentId).forEach((node, index) => ranks.set(node.id, index))
  }
  return nodes.map(node => {
    const nextRank = ranks.get(node.id)
    return nextRank === undefined ? node : { ...node, parentId: node.id === id ? parentId : node.parentId, rank: nextRank }
  })
}

export function isHierarchyDescendant(nodes: readonly HierarchyPlacement[], id: string, ancestorId: string): boolean {
  const byId = new Map(nodes.map(node => [node.id, node]))
  for (let parent = byId.get(id)?.parentId; parent; parent = byId.get(parent)?.parentId) {
    if (parent === ancestorId) return true
  }
  return false
}

export function projectHierarchyMove(
  nodes: readonly HierarchyPlacement[],
  draggedId: string,
  targetId: string,
  position: HierarchyDropPosition,
  horizontalOffset: number,
  indentWidth: number,
  expanded?: ReadonlySet<string>,
): HierarchyMove | null {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const dragged = byId.get(draggedId)
  const target = byId.get(targetId)
  if (!dragged || !target || dragged === target) return null

  const children = orderedHierarchyChildren(nodes, draggedId)

  let draggedDepth = 0
  for (let parent = dragged.parentId; parent !== null; parent = byId.get(parent)?.parentId ?? null) draggedDepth++
  for (let node: HierarchyPlacement | undefined = target; node; node = node.parentId ? byId.get(node.parentId) : undefined) {
    if (node.id === draggedId) return null
  }
  const depthShift = Math.round(horizontalOffset / indentWidth)
  const siblingsAt = (parentId: string | null) => children.get(parentId) ?? []
  if (depthShift === 0) {
    const parentId = position === 'on' ? targetId : target.parentId
    const siblings = siblingsAt(parentId)
    const rank = position === 'on' ? siblings.length : siblings.findIndex(node => node.id === targetId) + Number(position === 'after')
    return { parentId, rank }
  }

  const visible: { node: HierarchyPlacement; depth: number }[] = []
  const walk = (parentId: string | null, depth: number) => {
    for (const node of children.get(parentId) ?? []) {
      visible.push({ node, depth })
      if (!expanded || expanded.has(node.id)) walk(node.id, depth + 1)
    }
  }
  walk(null, 0)
  const targetIndex = visible.findIndex(item => item.node.id === targetId)
  if (targetIndex === -1) return null

  let boundary = targetIndex
  if (position !== 'before') {
    boundary++
    const targetDepth = visible[targetIndex]!.depth
    while (boundary < visible.length && visible[boundary]!.depth > targetDepth) boundary++
  }
  const previous = visible[boundary - 1]
  const next = visible[boundary]
  const minDepth = next?.depth ?? 0
  const maxDepth = previous ? previous.depth + 1 : 0
  const depth = Math.max(minDepth, Math.min(maxDepth, draggedDepth + depthShift))

  // The closest preceding row one level shallower owns the projected sibling list.
  let parentId: string | null = null
  if (depth > 0) {
    for (let index = boundary - 1; index >= 0; index--) {
      const item = visible[index]!
      if (item.depth !== depth - 1) continue
      parentId = item.node.id
      break
    }
  }
  const siblings = siblingsAt(parentId)
  const nextSibling = visible.slice(boundary).find(item => item.depth === depth && item.node.parentId === parentId)?.node.id
  const rank = nextSibling ? siblings.findIndex(node => node.id === nextSibling) : siblings.length
  return { parentId, rank }
}

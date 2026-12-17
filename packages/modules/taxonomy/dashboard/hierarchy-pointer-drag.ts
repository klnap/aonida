import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, RefObject } from 'react'
import type { HierarchyPlacement } from 'aonida/contracts/dashboard'
import { createHierarchySlotProjector } from './hierarchy-projection.js'
import type { HierarchyMove, HierarchyRow, HierarchySlot } from './hierarchy-projection.js'

type PointerProjection = HierarchySlot & { slot: number; depthChange: number }
type PointerSession = {
  id: string
  pointerId: number
  capture: HTMLElement
  bounds: DOMRect
  direction: number
  startX: number
  startY: number
  centerOffset: number
  x: number
  y: number
  rows: readonly HierarchyRow[]
  indexes: ReadonlyMap<string, number>
  sourceIndex: number
  projectSlot?: ReturnType<typeof createHierarchySlotProjector>
  frame: number
  projection?: PointerProjection | undefined
}

const rowProperties = ['--hierarchy-drag-transform', '--hierarchy-drag-indent', '--hierarchy-drag-stroke', '--hierarchy-drag-separator'] as const

function resetRow(row: HTMLElement) {
  for (const property of rowProperties) row.style.removeProperty(property)
}

function paintRow(id: string, row: HTMLElement, session: PointerSession, rowSize: number, indentWidth: number) {
  const { projection, indexes, rows, sourceIndex } = session
  const index = indexes.get(id)
  if (!projection || index === undefined) return
  const { slot } = projection
  const projectedIndex = index === sourceIndex ? slot
    : index >= slot && index < sourceIndex ? index + 1
      : index <= slot && index > sourceIndex ? index - 1 : index
  const depth = index === sourceIndex ? projection.depth : rows[index]!.depth
  const nextIndex = projectedIndex + 1
  const unshifted = nextIndex < slot ? nextIndex : nextIndex - 1
  const nextDepth = nextIndex === slot ? projection.depth : rows[unshifted < sourceIndex ? unshifted : unshifted + 1]?.depth
  const stroke = Number(depth > 0)
  row.style.setProperty('--hierarchy-drag-transform', projectedIndex === index ? 'none' : `translateY(${(projectedIndex - index) * rowSize}px)`)
  row.style.setProperty('--hierarchy-drag-indent', `${depth * indentWidth}px`)
  row.style.setProperty('--hierarchy-drag-stroke', `${stroke}px`)
  row.style.setProperty('--hierarchy-drag-separator', `${-Math.max(0, depth - (nextDepth ?? depth)) * indentWidth - stroke}px`)
}

export function useHierarchyPointerDrag({ enabled, tree, nodes, visibleRows, rowSize, indentWidth, onMove }: {
  enabled: boolean
  tree: RefObject<HTMLDivElement | null>
  nodes: readonly HierarchyPlacement[]
  visibleRows: readonly HierarchyRow[]
  rowSize: number
  indentWidth: number
  onMove(id: string, placement: HierarchyMove): void
}) {
  const [activeId, setActiveId] = useState<string>()
  const session = useRef<PointerSession | null>(null)
  const mountedRows = useRef(new Map<string, HTMLElement>())
  const previewRef = useRef<HTMLDivElement>(null)

  const cancel = useCallback(() => {
    const current = session.current
    if (!current) return
    session.current = null
    cancelAnimationFrame(current.frame)
    current.capture.removeAttribute('data-drag-cursor')
    if (current.capture.hasPointerCapture(current.pointerId)) current.capture.releasePointerCapture(current.pointerId)
    for (const row of mountedRows.current.values()) resetRow(row)
    setActiveId(undefined)
  }, [])

  const setRow = (id: string, row: HTMLElement | null) => {
    if (!row) {
      mountedRows.current.delete(id)
      return
    }
    mountedRows.current.set(id, row)
    if (session.current) paintRow(id, row, session.current, rowSize, indentWidth)
  }

  const updateProjection = (current: PointerSession) => {
    const viewport = tree.current
    const { bounds, centerOffset, direction, x, y, startX, rows, projectSlot } = current
    if (!projectSlot) return
    if (!viewport || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) {
      if (current.projection) {
        current.projection = undefined
        for (const row of mountedRows.current.values()) resetRow(row)
      }
      return
    }
    const slot = Math.max(0, Math.min(rows.length - 1, Math.floor((viewport.scrollTop + y - bounds.top + centerOffset) / rowSize)))
    const depthChange = Math.round(((x - startX) * direction) / indentWidth)
    if (current.projection?.slot === slot && current.projection.depthChange === depthChange) return
    current.projection = { ...projectSlot(slot, depthChange), slot, depthChange }
    for (const [id, row] of mountedRows.current) paintRow(id, row, current, rowSize, indentWidth)
  }

  const drawPreview = (current: PointerSession) => {
    const preview = previewRef.current
    if (!preview) return
    const transform = `translate3d(${current.x - 28}px, ${current.y - rowSize / 2}px, 0px)`
    if (preview.style.transform !== transform) preview.style.transform = transform
    if (preview.style.visibility !== 'visible') preview.style.visibility = 'visible'
  }

  useLayoutEffect(cancel, [cancel, nodes, visibleRows, enabled, rowSize, indentWidth])

  useLayoutEffect(() => {
    const current = session.current
    if (activeId && current) drawPreview(current)
  }, [activeId, rowSize])

  useEffect(() => {
    if (!enabled) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !session.current) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [enabled, cancel])

  const start = (event: PointerEvent<HTMLDivElement>) => {
    const viewport = tree.current
    if (!enabled || !viewport || !event.isPrimary || event.button !== 0 || session.current || !(event.target instanceof Element)) return
    const handle = event.target.closest<HTMLElement>('[data-hierarchy-drag-handle]')
    const row = handle?.closest<HTMLElement>('[data-tree-row]')
    const id = row?.dataset.treeRow
    if (!id || !row || !handle) return
    const sourceIndex = visibleRows.findIndex(item => item.id === id)
    const source = visibleRows[sourceIndex]
    if (!source) return
    let afterBranch = sourceIndex + 1
    while (visibleRows[afterBranch] && visibleRows[afterBranch]!.depth > source.depth) afterBranch++
    const rows = [...visibleRows.slice(0, sourceIndex + 1), ...visibleRows.slice(afterBranch)]
    const rect = row.getBoundingClientRect()
    const { clientX: x, clientY: y, currentTarget: capture, pointerId } = event
    event.preventDefault()
    event.stopPropagation()
    handle.focus({ preventScroll: true })
    capture.setPointerCapture(pointerId)
    session.current = {
      id, pointerId, capture, bounds: viewport.getBoundingClientRect(),
      direction: getComputedStyle(viewport).direction === 'rtl' ? -1 : 1,
      x, y, startX: x, startY: y, centerOffset: rect.top + rect.height / 2 - y,
      rows, indexes: new Map(rows.map(({ id }, index) => [id, index])), sourceIndex, frame: 0,
    }
  }

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = session.current
    if (!current || event.pointerId !== current.pointerId) return
    current.x = event.clientX
    current.y = event.clientY
    if (current.projectSlot || Math.hypot(current.x - current.startX, current.y - current.startY) < 5) return
    current.projectSlot = createHierarchySlotProjector(nodes, current.rows, current.sourceIndex)
    current.capture.setAttribute('data-drag-cursor', 'grabbing')
    setActiveId(current.id)
    let previousFrame = performance.now()
    const draw = (timestamp: number) => {
      if (session.current !== current) return
      const { bounds, x, y } = current
      const viewport = tree.current
      const elapsed = Math.min(32, Math.max(0, timestamp - previousFrame))
      previousFrame = timestamp
      if (viewport && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        const edge = Math.min(rowSize, bounds.height / 3)
        const speed = y < bounds.top + edge ? -((bounds.top + edge - y) / edge)
          : y > bounds.bottom - edge ? (y - bounds.bottom + edge) / edge : 0
        if (speed) viewport.scrollTop += speed * elapsed * 0.85
      }
      drawPreview(current)
      updateProjection(current)
      current.frame = requestAnimationFrame(draw)
    }
    current.frame = requestAnimationFrame(draw)
  }

  const drop = (event: PointerEvent<HTMLDivElement>) => {
    const current = session.current
    if (!current || event.pointerId !== current.pointerId) return
    if (current.projectSlot) {
      current.x = event.clientX
      current.y = event.clientY
      updateProjection(current)
    }
    cancel()
    if (current.projection) onMove(current.id, current.projection)
  }

  const cancelPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (session.current?.pointerId === event.pointerId) cancel()
  }

  return { activeId, previewRef, setRow, start, move, drop, cancelPointer }
}

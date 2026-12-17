import { createRoot } from 'react-dom/client'
import { createElement as h, useRef, useState } from 'react'
import { useHierarchyPointerDrag } from '../hierarchy-pointer-drag.js'
const initial = Array.from({ length: 14 }, (_, index) => ({
  id: String(index),
  parentId: index === 1 ? '0' : null,
  rank: index === 1 ? 0 : index,
}))
const moves = []
const rows = initial.map(({ id, parentId }) => ({ id, depth: parentId ? 1 : 0 }))
function Fixture() {
  const tree = useRef(null)
  const [nodes, setNodes] = useState(initial)
  const [enabled, setEnabled] = useState(true)
  const [visibleRows, setRows] = useState(rows)
  const drag = useHierarchyPointerDrag({
    enabled,
    tree,
    nodes,
    visibleRows,
    rowSize: 40,
    indentWidth: 20,
    onMove: (id, { rank, parentId }) => moves.push({ id, rank, parentId }),
  })
  window.fixture = {
    moves,
    disable: () => setEnabled(false),
    refresh: () => setNodes([...nodes]),
    collapse: () => setRows(rows.filter((row) => row.id !== '1')),
    active: drag.activeId,
  }
  return h(
    'div',
    {
      ref: tree,
      style: { width: 400, height: 240, overflow: 'auto' },
      onPointerDownCapture: drag.start,
      onPointerMove: drag.move,
      onPointerUp: drag.drop,
      onLostPointerCapture: drag.cancelPointer,
      onPointerCancel: drag.cancelPointer,
    },
    ...visibleRows.map(({ id }) =>
      h(
        'div',
        { key: id, 'data-tree-row': id, ref: (row) => drag.setRow(id, row), style: { height: 40 } },
        h('button', { 'data-hierarchy-drag-handle': '', style: { width: 100, height: 40 } }, id),
      ),
    ),
    drag.activeId &&
      h('div', { ref: drag.previewRef, style: { position: 'fixed', pointerEvents: 'none' } }),
  )
}
createRoot(document.body.appendChild(document.createElement('main'))).render(h(Fixture))

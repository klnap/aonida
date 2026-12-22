import { useRef, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

interface Collection<T extends { id: string }> {
  items: readonly T[]
  children(item: T): ReactNode
  estimateSize?: number
  height?: number
  label?: string
}

export function VirtualList<T extends { id: string }>(props: Collection<T>) {
  return <VirtualGrid {...props} columns={1} />
}

export function VirtualGrid<T extends { id: string }>({
  items, children, estimateSize = 96, height = 480, columns = 3, label,
}: Collection<T> & { columns?: number }) {
  const root = useRef<HTMLDivElement>(null)
  if (!Number.isSafeInteger(columns) || columns < 1) throw new RangeError('Expected positive column count')
  const rows = useVirtualizer({
    count: Math.ceil(items.length / columns),
    getScrollElement: () => root.current,
    estimateSize: () => estimateSize,
    getItemKey: index => items[index * columns]!.id,
    initialRect: { width: 0, height },
    overscan: 3,
  })
  return <div ref={root} role="list" aria-label={label} tabIndex={0} style={{ overflow: 'auto', height }}
    onKeyDown={event => {
      const current = event.target as HTMLElement
      if (!current.hasAttribute('data-position')) return
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key]
      if (!step) return
      event.preventDefault()
      const index = Number(current.dataset.position) + step
      if (index < 0 || index >= items.length) return
      rows.scrollToIndex(Math.floor(index / columns), { align: 'auto' })
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-position="' + index + '"]')?.focus())
    }}>
    <div style={{ position: 'relative', height: rows.getTotalSize() }}>
      {rows.getVirtualItems().map(row => {
        const first = row.index * columns
        return <div key={items[first]!.id} data-index={row.index} ref={rows.measureElement}
          style={{ position: 'absolute', top: 0, width: '100%', transform: 'translateY(' + row.start + 'px)',
            display: 'grid', gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}>
          {items.slice(first, first + columns).map((item, index) =>
            <div key={item.id} tabIndex={0} role="listitem" aria-posinset={first + index + 1}
              aria-setsize={items.length} data-position={first + index}>{children(item)}</div>)}
        </div>
      })}
    </div>
  </div>
}

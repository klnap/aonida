import { Button } from 'aonida/ui'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Dependency } from '@aonida/modules/browser'

export default function DependencyGraph({ entries, incoming, label, active, select, root }: {
  entries: readonly Pick<Dependency, 'sourceModel' | 'sourceId' | 'sourceTitle' | 'model' | 'id' | 'targetTitle' | 'path'>[]
  incoming: boolean
  label: string
  root: string
  active: string
  select(key: string): void
}) {
  const { t } = useTranslation('dashboard')
  const [zoom, setZoom] = useState(1)
  const marker = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const nodes = new Map<string, { title: string; fields: string[] }>()
  for (const edge of entries) {
    const key = incoming ? edge.sourceModel + '/' + edge.sourceId : edge.model + '/' + edge.id
    const node = nodes.get(key) ?? { title: incoming ? edge.sourceTitle : edge.targetTitle ?? edge.id, fields: [] }
    node.fields.push(edge.path)
    nodes.set(key, node)
  }
  const leaves = [...nodes].filter(([key]) => key !== root)
  const width = 410
  const height = Math.max(100, leaves.length * 68)
  const x = incoming ? 248 : 6
  const y = height / 2
  function fit() {
    const box = viewport.current!
    setZoom(Math.min(1, box.clientWidth / width, 340 / height))
    box.scrollTo(0, 0)
  }
  return <div className="grid min-w-0 gap-2">
    <div className="flex flex-wrap gap-1">
      <Button size="sm" type="button" variant="secondary" onClick={() => setZoom(Math.min(3, zoom * 1.3))}>{t('integrity.zoomIn')}</Button>
      <Button size="sm" type="button" variant="secondary" onClick={() => setZoom(Math.max(0.15, zoom / 1.3))}>{t('integrity.zoomOut')}</Button>
      <Button size="sm" type="button" variant="secondary" onClick={fit}>{t('integrity.fit')}</Button>
    </div>
    <div ref={viewport} className="max-h-[340px] min-w-0 cursor-grab overflow-auto rounded-lg border border-ui-border-base" tabIndex={0} role="region" aria-label={t('integrity.graph')}
      onPointerDown={event => {
        if (event.pointerType !== 'mouse' || (event.target as Element).closest('button')) return
        const box = event.currentTarget
        box.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX + box.scrollLeft, y: event.clientY + box.scrollTop }
      }}
      onPointerMove={event => {
        if (drag.current) event.currentTarget.scrollTo(drag.current.x - event.clientX, drag.current.y - event.clientY)
      }}
      onLostPointerCapture={() => { drag.current = null }}>
      <div style={{ width: width * zoom, height: height * zoom, overflow: 'hidden' }}>
        <div className="relative select-none text-xs" style={{ width, height, transformOrigin: 'top left', transform: 'scale(' + zoom + ')' }}>
          <svg width={width} height={height} aria-hidden="true" className="text-ui-fg-subtle">
            <defs><marker id={marker} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="currentColor" /></marker></defs>
            {leaves.map(([key], i) => <line key={key} x1={162} x2={248} y1={incoming ? i * 68 + 34 : y} y2={incoming ? y : i * 68 + 34}
              stroke="currentColor" strokeWidth={active === key ? 2 : 1} markerEnd={'url(#' + marker + ')'} />)}
          </svg>
          <button type="button" className="absolute truncate rounded-lg bg-ui-bg-interactive px-2 py-3 text-ui-fg-on-color" style={{ left: x, width: 156, top: y - 20 }}
            title={root} onClick={() => select(active === root ? '' : root)}>{nodes.has(root) && '↻ '}{label}</button>
          {leaves.map(([key, node], i) => <button key={key} type="button" aria-pressed={active === key} onClick={() => select(active === key ? '' : key)}
            title={[node.title, ...node.fields].join(' · ')} style={{ left: incoming ? 6 : 248, width: 156, top: i * 68 + 6, height: 56 }}
            className="absolute grid items-center rounded-lg border border-ui-border-base bg-ui-bg-base px-2 text-left aria-pressed:ring-2">
            <strong className="truncate">{node.title}</strong><span className="truncate">{key.split('/')[0]} · {node.fields.join(', ')}</span>
          </button>)}
        </div>
      </div>
    </div>
  </div>
}

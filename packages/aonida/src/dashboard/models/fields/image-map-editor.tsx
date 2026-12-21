import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DashboardClient } from '../../api/client.js'
import type { DashboardField } from 'aonida/contracts/dashboard'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { useFormContext, useWatch } from 'react-hook-form'

type Point = { x: number; y: number }
type Geometry = ({ type: 'point' } & Point) | ({ type: 'rectangle'; width: number; height: number } & Point) | { type: 'polygon'; points: Point[] }
type Marker = { id: string; geometry?: Geometry; metadata?: Record<string, unknown> }
type Props = { client: DashboardClient; field: DashboardField; disabled: boolean }

// The nested JSON control can contain incomplete geometry while a user edits it.
// Keep those rows in the form for validation and correction.
function drawable(shape?: Geometry) {
  const validPoint = (point: Point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)
  if (shape?.type === 'polygon') return Array.isArray(shape.points) && shape.points.length <= 128 &&
    shape.points.every(validPoint) ? shape : undefined
  if (shape?.type === 'point' && validPoint(shape)) return shape
  if (shape?.type === 'rectangle' && validPoint(shape) && Number.isFinite(shape.width) &&
      Number.isFinite(shape.height)) return shape
}

export function ImageMapFieldControl({ client, field, disabled }: Props) {
  const { control, setValue } = useFormContext()
  const value = useWatch({ control, name: field.name })
  const { t } = useTranslation('dashboard')
  const label = useId()
  const source = value?.source
  const markers: Marker[] = Array.isArray(value?.markers) ? value.markers : []
  const shapes = field.imageMap!.shapes
  const [tool, setTool] = useState(shapes[0]!)
  const [points, setPoints] = useState<Point[]>([])
  const [selected, select] = useState<string>()
  const [cursor, move] = useState<Point>({ x: .5, y: .5 })
  const marker = markers.find(item => item.id === selected)
  const geometry = drawable(marker?.geometry)
  if (!source?.assetId || !source.model) return null
  const write = (rows: Marker[]) => {
    if (!disabled) setValue(field.name + '.markers', rows, { shouldDirty: true, shouldValidate: true })
  }
  const add = (geometry: Geometry) => {
    if (disabled || markers.length >= 500) return
    const id = 'new:' + crypto.randomUUID()
    write([...markers, { id, geometry, metadata: {} }])
    select(id)
    setPoints([])
  }
  const place = ({ x, y }: Point) => {
    if (disabled) return
    if (tool === 'polygon') {
      if (points.length < 128) setPoints([...points, { x, y }])
    } else if (tool === 'point') add({ type: tool, x, y })
    else add({ type: tool, x: Math.min(x, .84), y: Math.min(y, .88), width: .16, height: .12 })
  }
  const edit = (next: Geometry) => write(markers.map(item => item === marker ? { ...item, geometry: next } : item))
  const coordinate = (name: string, value: number, change: (n: number) => void, max = 1, min = 0) =>
    <label key={name} className="grid gap-1">{name}
      <Input type="number" step="any" min={min} max={max} value={value} disabled={disabled}
        onChange={event => {
          const n = event.target.valueAsNumber
          if (n >= min && n <= max) change(n)
        }} />
    </label>
  const vertices = (list: Point[]) => list.map(p => p.x + ',' + p.y).join(' ')
  return <section className="grid gap-3" aria-labelledby={label}>
    <span id={label}>{t('media.imageMap.canvas', 'Image map editor')}</span>
    <div className="flex flex-wrap gap-2">
      {shapes.map(shape => <Button key={shape} type="button" size="sm" variant="outline" disabled={disabled}
        aria-pressed={tool === shape} onClick={() => { setTool(shape); setPoints([]) }}>{shape === 'point' ? t('media.imageMap.point') : shape === 'rectangle' ? t('media.imageMap.rectangle') : t('media.imageMap.polygon')}</Button>)}
      {points.length > 0 && <Button type="button" disabled={disabled} onClick={() => setPoints(points.slice(0, -1))}>{t('media.imageMap.undo', 'Undo vertex')}</Button>}
      {points.length >= 3 && <Button type="button" disabled={disabled} onClick={() => add({ type: 'polygon', points })}>{t('media.imageMap.finish', 'Finish polygon')}</Button>}
    </div>
    <div className="relative w-fit max-w-full">
      <img src={client.assetDeliveryURL(source.model, source.assetId)} alt={source.alt ?? ''} className="block max-h-[32rem] w-auto max-w-full" draggable={false} />
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"
        onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect()
          if (bounds.width && bounds.height) place({ x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height })
        }}>
        {markers.map(item => {
          const g = drawable(item.geometry)
          return <g key={item.id} strokeWidth=".005" stroke={item === marker ? '#fbbf24' : '#fff'} fill="#2563eb" fillOpacity=".55"
            onClick={event => { event.stopPropagation(); select(item.id) }}>
            {g?.type === 'point' && <circle cx={g.x} cy={g.y} r=".014" />}
            {g?.type === 'rectangle' && <rect x={g.x} y={g.y} width={g.width} height={g.height} />}
            {g?.type === 'polygon' && Array.isArray(g.points) && <polygon points={vertices(g.points)} />}
          </g>
        })}
        <polyline points={vertices(points)} stroke="#fbbf24" strokeWidth=".005" fill="none" pointerEvents="none" />
        {points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r=".008" fill="#fbbf24" pointerEvents="none" />)}
      </svg>
    </div>
    <div className="flex flex-wrap items-end gap-2">
      {coordinate('X', cursor.x, x => move({ ...cursor, x }))}
      {coordinate('Y', cursor.y, y => move({ ...cursor, y }))}
      <Button type="button" disabled={disabled || markers.length >= 500} onClick={() => place(cursor)}>{t('media.imageMap.place', 'Place at coordinates')}</Button>
    </div>
    <div className="flex flex-wrap gap-2">{markers.map((item, index) =>
      <Button type="button" size="sm" key={item.id} aria-pressed={marker === item} onClick={() => select(item.id)}>
        {index + 1} · {drawable(item.geometry)?.type ?? '—'}
      </Button>)}</div>
    {geometry && <div className="grid grid-cols-2 gap-2">
      {geometry.type === 'polygon' && Array.isArray(geometry.points) && geometry.points.map((point, index) =>
        (['x', 'y'] as const).map(axis => coordinate(axis + (index + 1), point[axis], n =>
          edit({ ...geometry, points: geometry.points.map((p, i) => i === index ? { ...p, [axis]: n } : p) }))))}
      {geometry.type !== 'polygon' && <>
        {coordinate('X', geometry.x, x => edit({ ...geometry, x }), geometry.type === 'rectangle' ? 1 - geometry.width : 1)}
        {coordinate('Y', geometry.y, y => edit({ ...geometry, y }), geometry.type === 'rectangle' ? 1 - geometry.height : 1)}
      </>}
      {geometry.type === 'rectangle' && <>
        {coordinate(t('media.imageMap.width', 'Width'), geometry.width, width => edit({ ...geometry, width }), 1 - geometry.x, Number.EPSILON)}
        {coordinate(t('media.imageMap.height', 'Height'), geometry.height, height => edit({ ...geometry, height }), 1 - geometry.y, Number.EPSILON)}
      </>}
    </div>}
    {marker && <Button type="button" disabled={disabled} onClick={() => {
      write(markers.filter(item => item !== marker))
      select(undefined)
    }}>{t('common.actions.delete', 'Delete')}</Button>}
  </section>
}

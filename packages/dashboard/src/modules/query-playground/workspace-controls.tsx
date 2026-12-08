import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { cn as clx } from 'cn'
import { Button as IconButton } from '../../components/ui/button.js'
import { Tooltip } from "../../components/ui/tooltip.js"
import { useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

export const queryPanelHeader = 'flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-popover px-4 py-1.5'

export function WordWrap({ wrapped, onChange }: { wrapped: boolean; onChange(wrapped: boolean): void }) {
  const { t } = useTranslation('dashboard')
  const label = t('developer.queryPlayground.layout.wordWrap')
  return <Tooltip content={t(wrapped ? 'developer.queryPlayground.layout.disableWrap' : 'developer.queryPlayground.layout.enableWrap')}>
    <IconButton type="button" size="icon-sm" variant="ghost" className={wrapped ? 'bg-foreground/5 text-foreground' : undefined}
      aria-label={label} aria-pressed={wrapped} onClick={() => onChange(!wrapped)}><Icon icon={icons.control.wordWrap} /></IconButton>
  </Tooltip>
}

const boundaries = {
  sidebarWidth: { property: '--query-sidebar-width', min: 176, max: 384, unit: 'px' },
  editorWidth: { property: '--query-editor-width', min: 30, max: 70, unit: '%' },
  variablesHeight: { property: '--query-variables-height', min: 80, max: 420, unit: 'px' },
} as const

type Dimension = keyof typeof boundaries
type Geometry = { value: number; scale: number; lower: number; upper: number }

function resizeGeometry(element: HTMLDivElement, dimension: Dimension, fallback: number): Geometry {
  const { min, max, unit } = boundaries[dimension]
  const vertical = dimension !== 'variablesHeight'
  const pane = vertical ? element.previousElementSibling : element.nextElementSibling
  const container = element.parentElement!
  const available = vertical ? container.clientWidth : container.clientHeight
  const paneSize = pane?.getBoundingClientRect()[vertical ? 'width' : 'height']
  const scale = unit === '%' && available ? 100 / available : 1
  const rtl = vertical && getComputedStyle(container).direction === 'rtl'
  const lower = dimension === 'editorWidth' && available ? Math.max(min, Math.min(max, 240 * scale)) : min
  const limit = dimension === 'sidebarWidth' ? available * 0.34
    : dimension === 'variablesHeight' ? available * 0.55
      : available ? (available - 241) * scale : max
  return { value: paneSize ? paneSize * scale : fallback, scale: scale * (!vertical || rtl ? -1 : 1),
    lower, upper: Math.min(max, Math.max(lower, limit)) }
}

function updateAria(element: HTMLDivElement, { value, lower, upper }: Geometry) {
  element.setAttribute('aria-valuenow', String(Math.round(Math.min(upper, Math.max(lower, value)))))
  element.setAttribute('aria-valuemin', String(Math.round(lower)))
  element.setAttribute('aria-valuemax', String(Math.round(upper)))
}

export function WorkspaceSeparator({ dimension, value, label, controls, onChange }: {
  dimension: Dimension; value: number; label: string; controls: string; onChange(value: number): void
}) {
  const separator = useRef<HTMLDivElement>(null)
  const vertical = dimension !== 'variablesHeight'
  const { property, min, max, unit } = boundaries[dimension]
  const drag = useRef<{ pointer: number; start: number; geometry: Geometry; original: string; value?: number;
    container: HTMLElement; workspace: HTMLElement | null } | undefined>(undefined)

  useLayoutEffect(() => {
    const element = separator.current
    if (!element) return
    const sync = () => updateAria(element, resizeGeometry(element, dimension, value))
    const observer = new ResizeObserver(sync)
    if (element.parentElement) observer.observe(element.parentElement)
    sync()
    return () => observer.disconnect()
  }, [value, dimension])

  useLayoutEffect(() => () => {
    const current = drag.current
    if (!current) return
    current.container.style.setProperty(property, current.original)
    current.workspace?.removeAttribute('data-query-resizing')
    drag.current = undefined
  }, [property])

  function finish(element: HTMLDivElement, commit: boolean) {
    const current = drag.current
    if (!current) return
    drag.current = undefined
    current.workspace?.removeAttribute('data-query-resizing')
    element.removeAttribute('data-active')
    current.container.style.setProperty(property, current.original)
    if (element.hasPointerCapture(current.pointer)) element.releasePointerCapture(current.pointer)
    if (commit && current.value !== undefined && current.value !== value) onChange(current.value)
    else updateAria(element, resizeGeometry(element, dimension, value))
  }

  return <div ref={separator} role="separator" tabIndex={0} aria-label={label} aria-controls={controls}
    aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value)}
    className={clx('relative z-10 shrink-0 touch-none bg-border outline-hidden hover:bg-ring focus-visible:bg-ring data-[active]:bg-ring before:absolute before:content-[\'\']',
      vertical ? 'hidden w-px cursor-col-resize before:inset-y-0 before:-inset-x-1.5 lg:block' : 'h-px cursor-row-resize before:inset-x-0 before:-inset-y-1.5')}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      const element = event.currentTarget
      const container = element.parentElement!
      const workspace = element.closest<HTMLElement>('[data-query-workspace]')
      if (workspace?.hasAttribute('data-query-resizing')) return
      event.preventDefault()
      drag.current = { pointer: event.pointerId, start: vertical ? event.clientX : event.clientY, geometry: resizeGeometry(element, dimension, value),
        original: container.style.getPropertyValue(property), container, workspace }
      element.setAttribute('data-active', '')
      workspace?.setAttribute('data-query-resizing', '')
      element.focus({ preventScroll: true })
      element.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => {
      const current = drag.current
      if (!current || current.pointer !== event.pointerId) return
      const { scale, lower, upper, value: start } = current.geometry
      const offset = (vertical ? event.clientX : event.clientY) - current.start
      const next = Math.min(upper, Math.max(lower, start + offset * scale))
      current.value = next
      current.container.style.setProperty(property, `${next}${unit}`)
      updateAria(event.currentTarget, { ...current.geometry, value: next })
    }}
    onPointerUp={event => { if (drag.current?.pointer === event.pointerId) finish(event.currentTarget, true) }}
    onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) finish(event.currentTarget, false) }}
    onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) finish(event.currentTarget, false) }}
    onKeyDown={event => {
      if (event.key === 'Escape' && drag.current) {
        event.preventDefault(); event.stopPropagation(); finish(event.currentTarget, false)
        return
      }
      if (drag.current || !['Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
      const { scale, lower, upper, value: current } = resizeGeometry(event.currentTarget, dimension, value)
      const forward = vertical ? 'ArrowRight' : 'ArrowDown'
      const back = vertical ? 'ArrowLeft' : 'ArrowUp'
      const step = (unit === '%' ? 2 : 16) * Math.sign(scale)
      const next = event.key === 'Home' ? lower : event.key === 'End' ? upper
        : event.key === forward ? current + step : event.key === back ? current - step : undefined
      if (next === undefined) return
      event.preventDefault()
      onChange(Math.min(upper, Math.max(lower, Math.round(next))))
    }} />
}

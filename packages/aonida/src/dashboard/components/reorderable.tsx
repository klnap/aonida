"use client"

import { Icon } from './ui/icon.js'
import { icons } from './icons.js'
import type { ReactNode } from 'react'
import { useContext, useState } from 'react'
import { I18nContext, useTranslation } from 'react-i18next'
import { createDashboardI18n } from '../i18n/runtime.js'

export type ReorderReason = 'keyboard' | 'pointer'
export type ReorderDetails = { readonly reason: ReorderReason; readonly event?: Event }
export type ReorderableListProps = {
  items: readonly { id: string; label: string }[]
  label: string
  showHandles?: boolean
  grid?: boolean
  onReorder(items: string[], details: ReorderDetails): void
  renderItem(id: string, index: number, handle: ReactNode): ReactNode
}

/** Move one identified item to its final index without mutating the caller's collection. */
export function moveReorderableItem(items: readonly string[], from: number, to: number): string[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return [...items]
  const result = [...items]
  const [item] = result.splice(from, 1)
  result.splice(to, 0, item!)
  return result
}

let standaloneI18n: ReturnType<typeof createDashboardI18n> | undefined

function useReorderTranslation() {
  const instance = useContext(I18nContext)?.i18n ?? (standaloneI18n ??= createDashboardI18n())
  return useTranslation('dashboard', { i18n: instance }).t
}

/**
 * Native list reorder control. Space picks up/drops, arrow keys move one position, Escape cancels,
 * and pointer dragging uses the browser's HTML drag events.
 */
export function ReorderableList({ items, label, showHandles = true, grid = false, onReorder, renderItem }: ReorderableListProps) {
  const t = useReorderTranslation()
  const [grabbed, setGrabbed] = useState<string>()
  const [dragged, setDragged] = useState<string>()
  const [announcement, setAnnouncement] = useState('')
  const ids = items.map(item => item.id)
  const labels = new Map(items.map(item => [item.id, item.label]))

  const move = (id: string, to: number, reason: ReorderReason, event: Event) => {
    const from = ids.indexOf(id)
    if (from < 0 || to < 0 || to >= ids.length || from === to) return
    onReorder(moveReorderableItem(ids, from, to), { reason, event })
    const itemLabel = labels.get(id) ?? label
    setAnnouncement(t('editor.fields.array.reorderFeedback.move', { item: itemLabel, position: to + 1, total: ids.length }))
  }

  return <ul aria-label={label} className={grid ? 'grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,112px),1fr))] gap-3' : 'grid list-none gap-2'}>
    {items.map((item, index) => {
      const position = t('editor.fields.array.reorderItemPosition', { item: item.label, position: index + 1, total: items.length })
      const controlLabel = t('editor.fields.array.reorderItem', { item: item.label })
      const instructions = t('editor.fields.array.reorderInstructions', { item: item.label })
      const isGrabbed = grabbed === item.id
      const handle = <button
        type="button"
        data-reorder-handle=""
        aria-label={controlLabel}
        aria-pressed={isGrabbed}
        aria-describedby={undefined}
        title={instructions}
        hidden={!showHandles}
        disabled={!showHandles}
        className="inline-grid size-7 touch-none cursor-grab place-items-center rounded-sm text-ui-fg-subtle hover:bg-ui-bg-subtle hover:text-ui-fg-base active:cursor-grabbing focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30"
        onClick={() => setGrabbed(current => current === item.id ? undefined : item.id)}
        onKeyDown={event => {
          if (event.key === 'Escape' && isGrabbed) {
            event.preventDefault()
            setGrabbed(undefined)
            setAnnouncement(t('editor.fields.array.reorderFeedback.cancel', { item: item.label }))
            return
          }
          if (event.key === ' ' && !isGrabbed) {
            event.preventDefault()
            setGrabbed(item.id)
            setAnnouncement(t('editor.fields.array.reorderFeedback.grab', { item: item.label, position: index + 1, total: items.length }))
            return
          }
          if (event.key === ' ' && isGrabbed) {
            event.preventDefault()
            setGrabbed(undefined)
            setAnnouncement(t('editor.fields.array.reorderFeedback.drop', { item: item.label, position: index + 1, total: items.length }))
            return
          }
          if (!isGrabbed) return
          const delta = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1
            : event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : 0
          if (delta) {
            event.preventDefault()
            event.stopPropagation()
            move(item.id, index + delta, 'keyboard', event.nativeEvent)
          }
        }}
      ><Icon icon={icons.control.drag} /></button>

      return <li
        key={item.id}
        draggable={showHandles}
        aria-label={position}
        data-reorder-moving={String(dragged === item.id || isGrabbed)}
        className="min-w-0 data-[reorder-moving=true]:relative data-[reorder-moving=true]:z-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-border-interactive"
        onDragStart={event => {
          if (!showHandles || !(event.target as HTMLElement).closest('[data-reorder-handle]')) {
            event.preventDefault()
            return
          }
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', item.id)
          setDragged(item.id)
        }}
        onDragOver={event => { if (dragged) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
        onDrop={event => {
          event.preventDefault()
          const id = dragged ?? event.dataTransfer.getData('text/plain')
          setDragged(undefined)
          if (!id) return
          const bounds = event.currentTarget.getBoundingClientRect()
          const coordinate = grid ? event.clientX - bounds.left : event.clientY - bounds.top
          const midpoint = grid ? bounds.width / 2 : bounds.height / 2
          const target = index + (coordinate >= midpoint ? 1 : 0)
          const from = ids.indexOf(id)
          const to = Math.max(0, Math.min(ids.length - 1, target > from ? target - 1 : target))
          move(id, to, 'pointer', event.nativeEvent)
        }}
        onDragEnd={() => setDragged(undefined)}
      >{renderItem(item.id, index, handle)}</li>
    })}
    <li aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</li>
  </ul>
}

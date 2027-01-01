"use client"

import { Icon } from './ui/icon.js'
import { icons } from './icons.js'
import type { ReactNode } from 'react'
import { trackDropPointer } from './drop-pointer.js'
import { DropScope } from './drop-surface.js'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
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
 * and pointer dragging starts exclusively on the handle.
 */
export function ReorderableList({ items, label, showHandles = true, grid = false, onReorder, renderItem }: ReorderableListProps) {
  const t = useReorderTranslation()
  const [grabbed, setGrabbed] = useState<{ id: string; to: number; source: string }>()
  const scope = useContext(DropScope)
  const list = useRef<HTMLUListElement>(null)
  const stop = useRef<(() => void) | null>(null)
  const moved = useRef(false)
  const [dragged, setDragged] = useState<{ id: string; to: number | undefined }>()
  const [announcement, setAnnouncement] = useState('')
  const ids = items.map(item => item.id)
  const source = JSON.stringify([scope, ids])
  useLayoutEffect(() => {
    setDragged(undefined)
    setAnnouncement('')
    return () => {
      stop.current?.()
      stop.current = null
    }
  }, [source, showHandles, grid])
  const pending = showHandles && grabbed?.source === source ? grabbed : undefined
  if (grabbed && !pending) setGrabbed(undefined)
  const preview = [...items]
  if (pending) {
    const [item] = preview.splice(ids.indexOf(pending.id), 1)
    if (item) preview.splice(pending.to, 0, item)
  }
  const labels = new Map(items.map(item => [item.id, item.label]))

  const move = (id: string, to: number, reason: ReorderReason, event: Event) => {
    const from = ids.indexOf(id)
    if (from < 0 || to < 0 || to >= ids.length || from === to) return
    onReorder(moveReorderableItem(ids, from, to), { reason, event })
    const itemLabel = labels.get(id) ?? label
    setAnnouncement(t('editor.fields.array.reorderFeedback.move', { item: itemLabel, position: to + 1, total: ids.length }))
  }

  return <ul ref={list} data-reorder-list="" aria-label={label} className={grid ? 'grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,112px),1fr))] gap-3' : 'grid list-none gap-2'}>
    {preview.map((item, index) => {
      const position = t('editor.fields.array.reorderItemPosition', { item: item.label, position: index + 1, total: items.length })
      const controlLabel = t('editor.fields.array.reorderItem', { item: item.label })
      const instructions = t('editor.fields.array.reorderInstructions', { item: item.label })
      const isGrabbed = pending?.id === item.id
      const toggle = (event: Event) => {
        if (isGrabbed) {
          setGrabbed(undefined)
          move(item.id, index, 'keyboard', event)
        } else {
          setGrabbed({ id: item.id, to: ids.indexOf(item.id), source })
        }
        setAnnouncement(t(isGrabbed ? 'editor.fields.array.reorderFeedback.drop' : 'editor.fields.array.reorderFeedback.grab',
          { item: item.label, position: (isGrabbed ? index : ids.indexOf(item.id)) + 1, total: items.length }))
      }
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
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || stop.current || pending) return
          moved.current = false
          const button = event.currentTarget
          const project = (hit: Element | null, pointer: PointerEvent) => {
            const row = hit?.closest<HTMLElement>('[data-reorder-index]')
            if (!row || row.parentElement !== list.current) return
            const rect = row.getBoundingClientRect()
            const after = grid
              ? (pointer.clientX >= rect.left + rect.width / 2) !== (getComputedStyle(row).direction === 'rtl')
              : pointer.clientY >= rect.top + rect.height / 2
            const slot = Number(row.dataset.reorderIndex) + Number(after)
            return slot > index ? slot - 1 : slot
          }
          function reset() {
            stop.current = null
            setDragged(undefined)
            button.focus({ preventScroll: true })
          }
          stop.current = trackDropPointer(button, event.nativeEvent, {
            move(hit, pointer) {
              moved.current = true
              setDragged({ id: item.id, to: project(hit, pointer) })
            },
            finish(hit, pointer) {
              moved.current = true
              const to = project(hit, pointer)
              reset()
              if (to !== undefined) move(item.id, to, 'pointer', pointer)
            },
            cancel: reset,
          })
        }}
        onClick={event => {
          if (!event.detail || !moved.current) toggle(event.nativeEvent)
          moved.current = false
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && isGrabbed) {
            event.preventDefault()
            setGrabbed(undefined)
            setAnnouncement(t('editor.fields.array.reorderFeedback.cancel', { item: item.label }))
            return
          }
          if (!isGrabbed) return
          const forward = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1
          const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1
            : event.key === 'ArrowLeft' ? -forward : event.key === 'ArrowRight' ? forward : 0
          if (delta) {
            event.preventDefault()
            event.stopPropagation()
            const to = index + delta
            if (to < 0 || to >= items.length) return
            setGrabbed({ id: item.id, to, source })
            setAnnouncement(t('editor.fields.array.reorderFeedback.move', { item: item.label, position: to + 1, total: items.length }))
          }
        }}
      ><Icon icon={icons.control.drag} /></button>

      return <li
        key={item.id}
        data-reorder-index={index}
        data-insertion={dragged?.to === index ? (ids.indexOf(dragged.id) > index ? 'before' : 'after') : undefined}
        aria-label={position}
        data-reorder-moving={String(dragged?.id === item.id || isGrabbed)}
        className="min-w-0 data-[insertion=before]:border-t-2 data-[insertion=after]:border-b-2 data-[reorder-moving=true]:relative data-[reorder-moving=true]:z-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-border-interactive"
      >{renderItem(item.id, pending ? ids.indexOf(item.id) : index, handle)}</li>
    })}
    <li aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</li>
  </ul>
}

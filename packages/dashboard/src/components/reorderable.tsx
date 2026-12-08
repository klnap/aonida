"use client"

import { Icon } from './ui/icon.js'
import { createChange, createReorder, definePrimitive } from '@ui-sdk/core'
import type { BaseSlotProps, ReorderDraft, ReorderReason, SlotDefinition } from '@ui-sdk/core'
import { usePart, usePrimitive } from '@ui-sdk/react/primitive'
import type { PrimitiveHandle } from '@ui-sdk/react/primitive'
import { icons } from './icons.js'
import type { ReactNode } from 'react'
import { useContext } from 'react'
import { I18nContext, useTranslation } from 'react-i18next'
import { createDashboardI18n } from '../i18n/runtime.js'

type ReorderState = { items: string[]; draft: ReorderDraft | null }
type ReorderOptions = {
  items: string[]
  label: string
  grid: boolean
  enabled: boolean
  announce(event: { type: 'grab' | 'move' | 'drop' | 'cancel'; label: string; position: number; total: number }): string
  onItemsChange(items: string[], details: { reason: ReorderReason; event?: Event }): void
}
type ItemProps = { value: string; label: string }
type HandleProps = ItemProps & { available: boolean; instructions: string }
type ReorderApi = { reorder: ReturnType<typeof createReorder<ReorderState, ItemProps>> }
type ReorderSlots = { root: SlotDefinition<ReorderState, ReorderApi, ItemProps & BaseSlotProps>; item: SlotDefinition<ReorderState, ReorderApi, ItemProps & BaseSlotProps>; handle: SlotDefinition<ReorderState, ReorderApi, HandleProps & BaseSlotProps> }

const reorderableList = definePrimitive<ReorderOptions, ReorderState, ReorderApi, ReorderSlots>({
  name: 'reorderable-list',
  options: { items: 'list', label: 'string', grid: 'boolean', enabled: 'boolean', announce: 'callback', onItemsChange: 'callback' },
  state: options => ({ items: options.items, draft: null }),
  sync: options => ({ items: options.items }),
  controlled: ['items'],
  api: context => {
    const change = createChange(context)
    const reorder = createReorder(context, {
      slot: 'item', key: 'items', draft: 'draft',
      orientation: () => context.options().grid ? 'grid' : 'vertical',
      preview: true,
      disabled: () => !context.options().enabled,
      message: details => context.options().announce(details),
      set: (items, details) => change('items', items, details),
    })
    return { reorder }
  },
  slots: slot => ({
    root: slot<ItemProps>({ props: { value: 'string', label: 'string' }, attrs: (_state, part) => ({ 'aria-label': part.props.label }) }),
    item: slot<ItemProps>({
      props: { value: 'string', label: 'string' },
      attrs: (state, part) => ({
        'aria-label': part.props.label,
        'data-reorder-moving': String(part.api.reorder.moving(state, part.key)),
      }),
      on: {
        keydown: (event, part) => {
          if (event.target instanceof HTMLElement && event.target.closest('[data-reorder-handle]') &&
              event.target.closest('[data-reorder-moving]') === part.el && part.api.reorder.keydown(event, part.key)) {
            event.preventDefault()
            event.stopPropagation()
          }
        },
      },
      bind: (el, part) => part.api.reorder.bind(el, part),
    }),
    handle: slot<HandleProps>({
      props: { value: 'string', label: 'string', available: 'boolean', instructions: 'string' },
      attrs: (_state, part) => ({
        type: 'button',
        'data-reorder-handle': '',
        'data-available': String(part.props.available),
        'aria-disabled': String(!part.props.available),
        tabindex: part.props.available ? '0' : '-1',
        'aria-label': part.props.label,
        title: part.props.instructions,
      }),
      on: { pointerdown: (event, part) => { if (part.props.available) part.api.reorder.pointerdown(event, part.key) } },
    }),
  }),
})

export type ReorderableListProps = {
  items: readonly { id: string; label: string }[]
  label: string
  showHandles?: boolean
  grid?: boolean
  onReorder(items: string[], details: { reason: ReorderReason; event?: Event }): void
  renderItem(id: string, index: number, handle: ReactNode): ReactNode
}

export function ReorderableList({ items, label, showHandles = true, grid = false, onReorder, renderItem }: ReorderableListProps) {
  const t = useReorderTranslation()
  const handle = usePrimitive(reorderableList, {
    items: items.map(item => item.id), label, grid, enabled: showHandles, onItemsChange: onReorder,
    announce: event => t(`editor.fields.array.reorderFeedback.${event.type}`, { item: event.label, position: event.position, total: event.total }),
  })
  const order = handle.api.reorder.order(handle.state)
  const labels = new Map(items.map(item => [item.id, item.label]))
  return usePart(handle, 'root', { value: label, label }, {
    className: grid ? 'grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,112px),1fr))] gap-3' : 'grid list-none gap-2',
      children: order.map((id, index) => <ReorderableItem key={id} handle={handle} value={id} label={labels.get(id) ?? label} showHandle={showHandles} renderItem={renderItem} index={index} total={order.length} />),
  }, 'ul')
}

let standaloneI18n: ReturnType<typeof createDashboardI18n> | undefined

function useReorderTranslation() {
  const instance = useContext(I18nContext)?.i18n ?? (standaloneI18n ??= createDashboardI18n())
  return useTranslation('dashboard', { i18n: instance }).t
}

function ReorderableItem({ handle, value, label, showHandle, renderItem, index, total }: { handle: PrimitiveHandle<typeof reorderableList>; value: string; label: string; showHandle: boolean; renderItem(id: string, index: number, grip: ReactNode): ReactNode; index: number; total: number }) {
  const t = useReorderTranslation()
  const position = t('editor.fields.array.reorderItemPosition', { item: label, position: index + 1, total })
  const controlLabel = t('editor.fields.array.reorderItem', { item: label })
  const instructions = t('editor.fields.array.reorderInstructions', { item: label })
  const grip = usePart(handle, 'handle', { value, label: controlLabel, available: showHandle, instructions }, { className: 'inline-grid size-7 touch-none cursor-grab place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing data-[available=false]:hidden focus-visible:ring-3 focus-visible:ring-ring/30', children: <Icon icon={icons.control.drag} /> }, 'button')
  return usePart(handle, 'item', { value, label: position }, { className: 'min-w-0 data-[reorder-moving=true]:relative data-[reorder-moving=true]:z-1 data-[reorder-moving=true]:[transform:translate(var(--drag-x,0),var(--drag-y,0))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', children: renderItem(value, index, grip) }, 'li')
}

export function ReorderHandle({ handle, value, label }: { handle: PrimitiveHandle<typeof reorderableList>; value: string; label: string }) {
  const t = useReorderTranslation()
  const controlLabel = t('editor.fields.array.reorderItem', { item: label })
  const instructions = t('editor.fields.array.reorderInstructions', { item: label })
  return usePart(handle, 'handle', { value, label: controlLabel, available: true, instructions }, { className: 'inline-grid size-7 cursor-grab place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing data-[available=false]:hidden focus-visible:ring-3 focus-visible:ring-ring/30', children: <Icon icon={icons.control.drag} /> }, 'button')
}

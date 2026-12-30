// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, test, vi } from 'vite-plus/test'
import { moveReorderableItem, ReorderableList } from './reorderable.js'


describe('moveReorderableItem', () => {
  test('moves an item to its final position without changing the source', () => {
    const source = ['a', 'b', 'c', 'd']
    expect(moveReorderableItem(source, 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveReorderableItem(source, 3, 1)).toEqual(['a', 'd', 'b', 'c'])
    expect(source).toEqual(['a', 'b', 'c', 'd'])
  })

  test('keeps invalid and unchanged moves stable', () => {
    expect(moveReorderableItem(['a', 'b'], 0, 0)).toEqual(['a', 'b'])
    expect(moveReorderableItem(['a', 'b'], -1, 0)).toEqual(['a', 'b'])
    expect(moveReorderableItem([], 0, 1)).toEqual([])
  })
})

test('keyboard pickup commits a multi-step reorder once and keeps focus on its handle', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const initialItems = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }]
  const calls: Array<{ ids: string[]; reason: string }> = []

  function Fixture() {
    const [items, setItems] = useState(initialItems)
    return createElement(ReorderableList, {
      items,
      label: 'Steps',
      onReorder: (ids, details) => {
        calls.push({ ids, reason: details.reason })
        setItems(ids.map(id => initialItems.find(item => item.id === id)!))
      },
      renderItem: (id, _index, handle) => createElement('div', { 'data-item-id': id }, handle, id),
    })
  }

  try {
    await act(async () => root.render(createElement(Fixture)))
    const handle = host.querySelectorAll<HTMLButtonElement>('[data-reorder-handle]')[2]!
    handle.focus()
    const press = async (key: string) => act(async () => {
      handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      handle.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
      if (key === ' ' || key === 'Enter') {
        handle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }))
      }
    })

    await press(' ')
    await press('ArrowUp')
    expect(calls).toEqual([])
    await press('Escape')
    expect(calls).toEqual([])
    expect(document.activeElement).toBe(handle)
    await press(' ')
    await press('ArrowUp')
    await press('ArrowUp')
    await press('Enter')

    expect(calls).toEqual([{ ids: ['c', 'a', 'b'], reason: 'keyboard' }])
    expect(Array.from(host.querySelectorAll('[data-item-id]'), item => item.getAttribute('data-item-id'))).toEqual(['c', 'a', 'b'])
    expect(document.activeElement).toBe(handle)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

test('pointer drop commits C before A once', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const initialItems = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }]
  const calls: Array<{ ids: string[]; reason: string }> = []
  const values = new Map<string, string>()
  const dataTransfer = {
    effectAllowed: 'none', dropEffect: 'none',
    setData: (type: string, value: string) => values.set(type, value),
    getData: (type: string) => values.get(type) ?? '',
  }

  function Fixture() {
    const [items, setItems] = useState(initialItems)
    return createElement(ReorderableList, {
      items,
      label: 'Steps',
      onReorder: (ids, details) => {
        calls.push({ ids, reason: details.reason })
        setItems(ids.map(id => initialItems.find(item => item.id === id)!))
      },
      renderItem: (id, _index, handle) => createElement('div', { 'data-item-id': id }, handle, id),
    })
  }

  const dispatchDrag = (target: Element, type: string, clientY = 1) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      dataTransfer: { value: dataTransfer },
      clientY: { value: clientY },
    })
    target.dispatchEvent(event)
  }

  try {
    await act(async () => root.render(createElement(Fixture)))
    const handle = host.querySelectorAll<HTMLButtonElement>('[data-reorder-handle]')[2]!
    const targetItem = host.querySelector<HTMLElement>('[data-item-id="a"]')!
    const target = targetItem.closest('li')!
    target.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 20, bottom: 20, width: 20, height: 20, toJSON: () => ({}) })

    await act(async () => dispatchDrag(handle, 'dragstart'))
    await act(async () => dispatchDrag(target, 'dragover'))
    await act(async () => dispatchDrag(target, 'drop'))

    expect(calls).toEqual([{ ids: ['c', 'a', 'b'], reason: 'pointer' }])
    expect(Array.from(host.querySelectorAll('[data-item-id]'), item => item.getAttribute('data-item-id'))).toEqual(['c', 'a', 'b'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

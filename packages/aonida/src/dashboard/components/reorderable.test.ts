import { describe, expect, test } from 'vite-plus/test'
import { moveReorderableItem } from './reorderable.js'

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

import { expect, test } from 'vite-plus/test'
import fc from 'fast-check'
import {
  createHierarchySlotProjector,
  placeHierarchyNode,
  isHierarchyDescendant,
  projectHierarchyMove,
} from './hierarchy-projection.js'

const node = (id, parentId, rank) => ({ id, parentId, rank })
const tree = [
  node('a', null, 0),
  node('b', 'a', 0),
  node('c', 'a', 1),
  node('d', 'c', 0),
  node('e', null, 1),
]
const move = (source, target, position, offset = 0, expanded) =>
  projectHierarchyMove(tree, source, target, position, offset, 20, expanded)

test('moves refuse descendants and hidden targets and respect expanded subtree boundaries', () => {
  expect(isHierarchyDescendant(tree, 'd', 'a')).toBe(true)
  expect(isHierarchyDescendant(tree, 'b', 'c')).toBe(false)
  for (const target of ['a', 'b', 'd', 'missing']) expect(move('a', target, 'on')).toBeNull()
  expect(move('e', 'd', 'after', 20, new Set(['a']))).toBeNull()
  expect(move('e', 'a', 'after', 20)).toEqual({ parentId: 'a', rank: 2 })
  expect(move('e', 'a', 'after', 40, new Set(['a']))).toEqual({ parentId: 'c', rank: 1 })
  expect(move('b', 'e', 'before', -40)).toEqual({ parentId: null, rank: 1 })
  expect(move('c', 'b', 'before')).toEqual({ parentId: 'a', rank: 0 })
  expect(move('b', 'c', 'on')).toEqual({ parentId: 'c', rank: 1 })
  expect(move('b', 'c', 'after')).toEqual({ parentId: 'a', rank: 1 })
})

test('insertion slots clamp indentation and omit the moving row when computing new sibling ranks', () => {
  const rows = tree.map(({ id }, index) => ({ id, depth: [0, 1, 1, 2, 0][index] }))
  const slot = createHierarchySlotProjector(tree, rows, 1)
  expect(slot(0, 20)).toEqual({ parentId: null, rank: 0, depth: 0 })
  expect(slot(1, -10)).toEqual({ parentId: 'a', rank: 0, depth: 1 })
  expect(slot(2, 0)).toEqual({ parentId: 'c', rank: 0, depth: 2 })
  expect(slot(4, -10)).toEqual({ parentId: null, rank: 2, depth: 0 })
})

test('cross-parent moves preserve all identities, relative sibling order and contiguous ranks', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 32 }),
      fc.integer({ min: 0, max: 32 }),
      fc.nat(),
      fc.nat(),
      (left, right, from, to) => {
        const children = (parent, n) =>
          Array.from({ length: n }, (_, i) => node(parent + i, parent, i))
        const a = children('a', left),
          b = children('b', right)
        const input = [node('a', null, 0), node('b', null, 1), ...a, ...b].reverse()
        const original = structuredClone(input)
        const moving = a[from % left].id,
          rank = to % (right + 1)
        const result = placeHierarchyNode(input, moving, 'b', rank)
        expect(input).toEqual(original)
        expect(result.map((n) => n.id).sort()).toEqual(input.map((n) => n.id).sort())
        const ids = (nodes) => nodes.map((n) => n.id)
        const expected = ids(b)
        expected.splice(rank, 0, moving)
        for (const [parent, order] of [
          ['a', ids(a).filter((id) => id !== moving)],
          ['b', expected],
        ]) {
          const siblings = result
            .filter((n) => n.parentId === parent)
            .sort((a, b) => a.rank - b.rank)
          expect(ids(siblings)).toEqual(order)
          expect(siblings.map((n) => n.rank)).toEqual(order.map((_, i) => i))
        }
      },
    ),
  )
})

import { expect, test } from 'vite-plus/test'
import { filterGroups, parseFilterExpression, prependFilterConditions } from './filter-expression.js'

const title = { field: 'title', operator: 'contains', value: 'sample' } as const
const owner = { field: 'owner', operator: 'eq', value: 'editor' } as const
const visible = { field: 'visible', operator: 'isTrue' } as const

test('distributes fixed filters over every OR group', () => {
  const expression = parseFilterExpression([title, { ...visible, join: 'or' }])
  expect(expression).toEqual([title, { ...visible, join: 'or' }])
  expect(filterGroups(prependFilterConditions([owner], expression!))).toEqual([
    [owner, title], [{ ...owner, join: 'or' }, visible],
  ])
})

test.each([
  null, {}, [null], [{ ...title, join: 'or' }], [{ ...title, extra: true }],
  [{ ...title, field: 'details.title' }], [{ ...title, operator: 'custom' }], [{ ...title, value: ' ' }],
  [{ ...title, value: 'a\0b' }], [{ ...title, value: 'a'.repeat(1001) }],
  [{ ...visible, value: 'true' }], [{ ...title, operator: 'between', value: ['1'] }],
  [{ ...title, operator: 'in', value: [] }], [{ ...title, operator: 'in', value: Array(51).fill('a') }],
  Array(25).fill(title), Array(9).fill({ ...title, value: 'a'.repeat(1000) }),
])('rejects invalid expression %#', input => {
  expect(parseFilterExpression(input)).toBeUndefined()
})

test('accepts empty input and canonical operands at the bounds', () => {
  expect(parseFilterExpression([])).toEqual([])
  const conditions = [
    { field: '$publication', operator: 'in', value: ['draft', 'modified'] },
    { field: 'rank', operator: 'between', value: ['1', '10'] },
  ]
  expect(parseFilterExpression(conditions)).toEqual(conditions)
  expect(parseFilterExpression(Array(24).fill(title))).toHaveLength(24)
})

import { expect, test } from 'vite-plus/test'
import {
  collectionFilterWhere,
  filterOperators,
  legacyFilterCondition,
} from './filter-expression.js'

test.each([
  ['number', '-1.5', -1.5],
  ['integer', '0', 0],
  ['rating', '3', 3],
  ['percentage', '75', 75],
  ['slider', '5', 5],
  ['duration', '1.5', 90, 'minutes'],
  ['duration', '2', 7200, 'hours'],
])(
  'legacy %s comparisons preserve field units when converted to an expression',
  (type, raw, expected, unit) => {
    const field = { type, name: 'measure', unit }
    const condition = legacyFilterCondition(field, 'gte:' + raw)
    expect(condition).toEqual({ field: 'measure', operator: 'gte', value: raw })
    expect(filterOperators(field)).not.toContain('contains')
    expect(collectionFilterWhere(field, condition)).toEqual({ measure: { gte: expected } })
  },
)

test('out-of-range numeric conditions cannot become text comparisons', () => {
  for (const [type, value] of [
    ['integer', '2.1'],
    ['rating', '6'],
    ['percentage', '101'],
    ['slider', 'Infinity'],
  ]) {
    const field = { type, name: 'score' }
    expect(legacyFilterCondition(field, value)).toBeUndefined()
    expect(collectionFilterWhere(field, { field: 'score', operator: 'eq', value })).toBeUndefined()
  }
})

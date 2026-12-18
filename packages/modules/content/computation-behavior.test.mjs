import fc from 'fast-check'
import { expect, test } from 'vite-plus/test'
import {
  validateComputationGraph,
  evaluateComputedFields,
  canReadLocalComputation,
} from './computation.js'

const field = (name, type, options = {}) => ({
  name,
  path: name,
  type,
  dataType: type,
  localized: false,
  ...options,
})
const computed = (name, resultType, expression, options = {}) =>
  field(name, 'computed', { resultType, dataType: resultType, expression, ...options })
const ref = (path) => ({ op: 'field', path })
const literal = (value, valueType = typeof value) => ({ op: 'literal', value, valueType })
const binary = (op, left, right) => ({ op, left, right })
function prepare(fields, targets = []) {
  const model = { id: 'orders', fields }
  validateComputationGraph([model, ...targets])
  const models = new Map(targets.map((target) => [target.id, target]))
  return (data, options = {}, paths) =>
    evaluateComputedFields({ model, models, stage: 'published', ...options }, data, 'all', paths)
}

test('invoice calculations preserve exact values and reject unrepresentable totals', async () => {
  const run = prepare([
    field('price', 'decimal'),
    field('quantity', 'bigInteger'),
    field('discount', 'decimal'),
    computed('total', 'decimal', binary('subtract', ref('gross'), ref('discount')), {
      scale: 2,
      precision: 8,
    }),
    computed('gross', 'decimal', binary('multiply', ref('price'), ref('quantity'))),
    computed('unitDiscount', 'decimal', binary('divide', ref('discount'), ref('quantity')), {
      scale: 2,
    }),
    computed(
      'serial',
      'bigInteger',
      binary('add', ref('quantity'), literal('9007199254740992', 'bigInteger')),
    ),
    computed(
      'eligible',
      'boolean',
      binary('greaterThanOrEqual', ref('total'), literal('10', 'decimal')),
    ),
  ])
  expect(await run({ price: '3.55', discount: '0.60', quantity: '3' })).toMatchObject({
    gross: '10.650000000000000000',
    total: '10.05',
    eligible: true,
    unitDiscount: '0.20',
    serial: '9007199254740995',
  })
  expect(await run({ price: '3.55', discount: '1', quantity: '3' })).toMatchObject({
    eligible: false,
    unitDiscount: null,
  })
  expect(await run({ price: '3.55', discount: '-0.01', quantity: '0' })).toMatchObject({
    total: '0.01',
    unitDiscount: null,
  })
  expect(await run({ price: '999999', discount: '1', quantity: '2' })).toMatchObject({
    total: null,
    eligible: null,
  })
})

test('credits never produce a balance in a different currency', async () => {
  const run = prepare([
    field('due', 'money'),
    field('credit', 'money'),
    computed('balance', 'money', binary('subtract', ref('due'), ref('credit'))),
  ])
  const due = { amount: '10.05', currency: 'EUR' }
  expect((await run({ due, credit: { amount: '2.15', currency: 'EUR' } })).balance).toEqual({
    amount: '7.90',
    currency: 'EUR',
  })
  expect((await run({ due, credit: { amount: '2.15', currency: 'USD' } })).balance).toBeNull()
})

test.each([
  [
    'decimal',
    ['10.2', '2.1', '-0.2'],
    ['-0.200000000000000000', '10.200000000000000000', '12.100000000000000000', null],
  ],
  [
    'bigInteger',
    ['9007199254740993', '9'],
    ['9', '9007199254740993', '9007199254741002', '4503599627370501.000000000000000000'],
  ],
  ['number', [0, -2, 11], [-2, 11, 9, 3]],
])(
  'aggregates %s lists without lexical ordering or implicit rounding',
  async (itemType, items, expected) => {
    const run = prepare([
      field('samples', 'primitiveList', { itemType }),
      ...['min', 'max', 'sum', 'average', 'count'].map((operation) =>
        computed(
          operation,
          operation === 'count'
            ? 'number'
            : operation === 'average' && itemType === 'bigInteger'
              ? 'decimal'
              : itemType,
          { op: 'aggregate', relation: 'samples', operation },
        ),
      ),
    ])
    const [min, max, sum, average] = expected
    expect(await run({ samples: items })).toMatchObject({
      min,
      max,
      sum,
      average,
      count: items.length,
    })
    expect(await run({ samples: [] })).toMatchObject({
      min: null,
      max: null,
      sum: null,
      average: null,
      count: 0,
    })
  },
)

test('unknown approval retains three-valued logic and fails closed in a conditional', async () => {
  const fields = [
    field('approved', 'boolean'),
    field('verified', 'boolean'),
    ...['and', 'or'].map((op) =>
      computed(op, 'boolean', { op, values: [ref('approved'), ref('verified')] }),
    ),
    computed('label', 'string', {
      op: 'if',
      condition: ref('and'),
      then: literal('ready'),
      else: literal('hold'),
    }),
    computed('pending', 'boolean', { op: 'not', value: ref('approved') }),
  ]
  const run = prepare(fields)
  expect(await run({ verified: false })).toMatchObject({
    and: false,
    or: null,
    pending: null,
    label: 'hold',
  })
  expect(await run({ verified: true })).toMatchObject({
    and: null,
    or: true,
    pending: null,
    label: 'hold',
  })
  expect(await run({ approved: true, verified: true })).toMatchObject({
    and: true,
    or: true,
    pending: false,
    label: 'ready',
  })
  expect(canReadLocalComputation(fields, fields[4], (path) => path !== 'verified')).toBe(false)
  expect(canReadLocalComputation(fields, fields[4], () => true)).toBe(true)
})

test('localized projections resolve only necessary relationships and count visible references', async () => {
  const localized = { localized: true }
  const author = field('author', 'relationship', { ...localized, relationTo: 'people' })
  const members = field('members', 'relationship', {
    ...author,
    name: 'members',
    path: 'members',
    hasMany: true,
  })
  const fallback = computed(
    'byline',
    'string',
    { op: 'coalesce', values: [ref('alias'), { op: 'lookup', relation: 'author', field: 'name' }] },
    localized,
  )
  const fields = [
    author,
    members,
    field('alias', 'string', localized),
    fallback,
    computed(
      'size',
      'number',
      { op: 'aggregate', operation: 'count', relation: 'members' },
      localized,
    ),
    computed(
      'points',
      'number',
      { op: 'aggregate', operation: 'sum', relation: 'members', field: 'score' },
      localized,
    ),
  ]
  const targets = [
    {
      id: 'people',
      fields: [field('name', 'string', localized), field('score', 'number', localized)],
    },
  ]
  const run = prepare(fields, targets)
  const data = { author: 'a', members: ['a', 'b'] }
  const reads = []
  const resolver = {
    visible: async (input) =>
      input.locale === 'pl' && input.stage === 'published' && input.reference === 'a',
    read: async (input) => {
      reads.push(input)
      return input.reference === 'b' ? null : input.field === 'name' ? 'Anna' : 12
    },
  }
  const options = { resolver, locale: 'pl' }
  expect(await run({ ...data, alias: 'Editorial' }, options, ['byline'])).toEqual({
    ...data,
    alias: 'Editorial',
    byline: 'Editorial',
  })
  expect(reads).toEqual([])
  expect(await run(data, options)).toMatchObject({ byline: 'Anna', size: 1, points: 12 })
  expect(reads[0]).toEqual({
    relation: author,
    reference: 'a',
    stage: 'published',
    locale: 'pl',
    field: 'name',
  })
  expect((await run(data, {}, ['size'])).size).toBe(0)
  expect(canReadLocalComputation(fields, fallback, () => true)).toBe(false)
  await expect(run({ ...data, members: Array(1001).fill('a') }, options, ['size'])).rejects.toThrow(
    /limit/,
  )
  expect(() =>
    prepare(
      [...fields, computed('stored', 'string', ref('byline'), { ...localized, type: 'generated' })],
      targets,
    ),
  ).toThrow(/another document/)
})

test('invalid computation graphs fail at configuration time', () => {
  const result = (expression, type = 'boolean') => computed('result', type, expression)
  const a = literal(true),
    b = literal(1)
  for (const [expression, error] of [
    [ref('result'), /cycle/],
    [ref('unknown'), /unavailable/],
    [{ op: 'if', condition: b, then: a, else: a }, /boolean condition/],
    [{ op: 'if', condition: a, then: b, else: a }, /matching result/],
    [{ op: 'not', value: b }, /boolean operand/],
    [{ op: 'or', values: [a] }, /boolean operands/],
    [{ op: 'coalesce', values: [a, b] }, /matching operand/],
    [binary('lessThan', a, a), /compatible scalar/],
    [binary('add', a, b), /compatible numeric/],
    [literal('2025-02-29', 'date'), /literal/],
    [literal('not-a-date', 'datetime'), /literal/],
    [literal(1), /resultType/],
  ])
    expect(() => prepare([result(expression)])).toThrow(error)
})

test('decimal comparisons stay numeric when a sum is nested or the operands are reversed', async () => {
  const total = { op: 'aggregate', relation: 'prices', operation: 'sum', field: 'amount' }
  const threshold = literal('9', 'decimal')
  const run = prepare([
    field('prices', 'array', { fields: [field('amount', 'decimal')] }),
    computed('over', 'boolean', binary('greaterThan', total, threshold)),
    computed('under', 'boolean', binary('lessThan', threshold, total)),
    computed(
      'fallback',
      'boolean',
      binary(
        'greaterThan',
        { op: 'coalesce', values: [total, literal('0', 'decimal')] },
        threshold,
      ),
    ),
  ])
  expect(await run({ prices: [{ amount: '2.25' }, { amount: '7.75' }] })).toMatchObject({
    over: true,
    under: true,
    fallback: true,
  })
  expect(await run({ prices: [] })).toMatchObject({ over: null, under: null, fallback: false })
})
test('lookup and aggregate comparisons use the related field type without converting numeric text', async () => {
  const lookup = (field) => ({ op: 'lookup', relation: 'quote', field })
  const sum = { op: 'aggregate', relation: 'quotes', operation: 'sum', field: 'amount' }
  const run = prepare(
    [
      field('quote', 'relationship', { relationTo: 'rates' }),
      field('quotes', 'relationship', { relationTo: 'rates', hasMany: true }),
      computed('over', 'boolean', binary('greaterThan', lookup('amount'), literal('9', 'decimal'))),
      computed('textOrder', 'boolean', binary('lessThan', lookup('code'), literal('9', 'string'))),
      computed('sumOver', 'boolean', binary('greaterThan', sum, literal('19', 'decimal'))),
    ],
    [{ id: 'rates', fields: [field('amount', 'decimal'), field('code', 'string')] }],
  )
  expect(
    await run({ quote: 'one', quotes: ['one', 'two'] }, { resolver: { read: async () => '10' } }),
  ).toMatchObject({ over: true, textOrder: true, sumOver: true })
})
test('money aggregates preserve currency and scale, ignore absent prices and reject mixed currencies', async () => {
  const run = prepare([
    field('rows', 'array', { fields: [field('price', 'money')] }),
    ...['min', 'max', 'average', 'sum', 'count'].map((operation) =>
      computed(operation, operation === 'count' ? 'number' : 'money', {
        op: 'aggregate',
        relation: 'rows',
        field: 'price',
        operation,
      }),
    ),
  ])
  const money = (amount, currency = 'EUR') => ({ amount, currency })
  const evaluate = (...prices) => run({ rows: prices.map((price) => ({ price })) })
  expect(await evaluate(money('10'), null, money('2.10'), money('-0.10'))).toMatchObject({
    min: money('-0.10'),
    max: money('10.00'),
    average: money('4.00'),
    sum: money('12.00'),
    count: 3,
  })
  expect(await evaluate(money('10'), money('2', 'USD'))).toMatchObject({
    min: null,
    max: null,
    sum: null,
    average: null,
    count: 2,
  })
  expect(await evaluate(money('0.01'), money('0.02'))).toMatchObject({
    sum: money('0.03'),
    average: null,
  })
})

test('single references require visibility for counts and field access for numeric aggregates', async () => {
  const author = field('author', 'relationship', { relationTo: 'people' })
  const run = prepare(
    [
      author,
      computed('size', 'number', { op: 'aggregate', relation: 'author', operation: 'count' }),
      computed('score', 'number', {
        op: 'aggregate',
        relation: 'author',
        operation: 'sum',
        field: 'points',
      }),
    ],
    [{ id: 'people', fields: [field('points', 'number')] }],
  )
  const resolver = {
    visible: async ({ reference, stage }) => reference === 'listed' && stage === 'draft',
    read: async ({ reference, field, stage }) =>
      reference === 'listed' && field === 'points' && stage === 'draft' ? 7 : null,
  }
  expect(await run({ author: 'listed' }, {}, ['size'])).toMatchObject({ size: 0 })
  expect(await run({ author: 'listed' }, { resolver })).toMatchObject({ size: 0, score: null })
  expect(await run({ author: 'listed' }, { resolver, stage: 'draft' })).toMatchObject({
    size: 1,
    score: 7,
  })
  expect(await run({ author: null }, { resolver, stage: 'draft' })).toMatchObject({
    size: 0,
    score: null,
  })
})

test('visibility checks and field lookups share a per-evaluation relationship read limit', async () => {
  const run = prepare(
    [
      field('team', 'relationship', { relationTo: 'people', hasMany: true }),
      field('lead', 'relationship', { relationTo: 'people' }),
      computed('size', 'number', { op: 'aggregate', relation: 'team', operation: 'count' }),
      computed('name', 'string', { op: 'lookup', relation: 'lead', field: 'name' }),
    ],
    [{ id: 'people', fields: [field('name', 'string')] }],
  )
  let reads = 0
  const resolver = {
    visible: async () => {
      reads++
      return false
    },
    read: async () => {
      reads++
      return 'Alice'
    },
  }
  const team = Array.from({ length: 1000 }, (_, i) => String(i))
  await expect(run({ team, lead: 'owner' }, { resolver })).rejects.toThrow(
    /relationship read limit/,
  )
  expect(reads).toBe(1000)
  reads = 0
  expect(await run({ team: team.slice(1), lead: 'owner' }, { resolver })).toMatchObject({
    name: 'Alice',
    size: 0,
  })
  expect(reads).toBe(1000)
})

test('row counts distinguish absent cell values from invalid aggregate paths', async () => {
  const rows = field('items', 'array', { fields: [field('sku', 'string')] })
  const count = (name, path) =>
    computed(name, 'number', {
      op: 'aggregate',
      relation: 'items',
      operation: 'count',
      ...(path === undefined ? {} : { field: path }),
    })
  const run = prepare([rows, count('total'), count('identified', 'sku')])
  expect(await run({ items: [{}, { sku: 'abc' }, { sku: null }] })).toMatchObject({
    total: 3,
    identified: 1,
  })
  for (const path of ['missing', 'sku.invalid', '']) {
    expect.soft(() => prepare([rows, count('identified', path)])).toThrow(/aggregate/i)
  }
})

test('relationship counts reject an empty target field instead of counting records', () => {
  const members = field('members', 'relationship', { relationTo: 'people', hasMany: true })
  const count = computed('count', 'number', {
    op: 'aggregate',
    relation: 'members',
    operation: 'count',
    field: '',
  })
  expect(() =>
    prepare([members, count], [{ id: 'people', fields: [field('name', 'string')] }]),
  ).toThrow(/aggregate/i)
})

test('conditional exact arithmetic compares like BigInt beyond the safe integer range', async () => {
  const run = prepare([
    field('amount', 'bigInteger'),
    field('delta', 'bigInteger'),
    field('credit', 'boolean'),
    computed(
      'increased',
      'boolean',
      binary(
        'greaterThan',
        {
          op: 'if',
          condition: ref('credit'),
          then: binary('add', ref('amount'), ref('delta')),
          else: binary('subtract', ref('amount'), ref('delta')),
        },
        ref('amount'),
      ),
    ),
  ])
  await fc.assert(
    fc.asyncProperty(fc.integer(), fc.integer(), fc.boolean(), async (base, change, credit) => {
      const amount = BigInt(base) * 10000000000000000n
      const delta = BigInt(change)
      const result = await run({ amount: String(amount), delta: String(delta), credit })
      expect(result.increased).toBe((credit ? amount + delta : amount - delta) > amount)
    }),
    { seed: 1532 },
  )
})

test('temporal comparisons and extrema order instants across offsets, preserving their representation', async () => {
  const run = prepare([
    field('start', 'datetime'),
    field('end', 'datetime'),
    field('events', 'primitiveList', { itemType: 'datetime' }),
    computed('ordered', 'boolean', binary('lessThan', ref('start'), ref('end'))),
    computed('same', 'boolean', binary('equal', ref('start'), ref('end'))),
    ...['min', 'max'].map((operation) =>
      computed(operation, 'datetime', { op: 'aggregate', relation: 'events', operation }),
    ),
  ])
  const start = '2024-01-01T00:01:00+02:00'
  const end = '2023-12-31T23:59:00Z'
  expect(await run({ start, end, events: [end, start] })).toMatchObject({
    ordered: true,
    same: false,
    min: start,
    max: end,
  })
  expect(await run({ start, end: '2023-12-31T22:01:00Z', events: [] })).toMatchObject({
    ordered: false,
    same: true,
  })
})

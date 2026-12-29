import { expect, test } from 'vite-plus/test'
import { Model, decimal, number, text } from '../../packages/aonida/src/models/declarations.js'
import { withModel } from './with-document-model.mjs'

const model = 'exhibit'
const exhibit = Model({ name: model, localization: 'none', schema: {
  material: text({ required: true }), weight: number(), amount: number(),
  exactAmount: decimal({ required: false, precision: 28, scale: 4 }),
} })

test('authorized measures use every matching root independently of list pagination', () =>
  withModel(exhibit, async (api, actor) => {
    const read = input => api.aggregate({ model, ...input }, { actor })
    expect(await read({ aggregate: 'count' })).toBe(0)
    expect(await read({ aggregate: 'sum', field: 'amount' })).toBeNull()
    expect(await read({ aggregate: 'count', dimension: 'material' })).toEqual([])
    for (const [material, weight, amount] of [
      ['gold', 12, 2500], ['silver', 8, 500], ['gold', 20, 4000], ['silver', 15, 800], ['platinum', 10, 3000],
    ]) await api.create({ model, data: { material, weight, amount } }, { actor })
    expect(await read({ aggregate: 'count' })).toBe(5)
    expect(await read({ aggregate: 'sum', field: 'amount' })).toBe(10800)
    expect(await read({ aggregate: 'avg', field: 'weight' })).toBe(13)
    expect(await read({ aggregate: 'min', field: 'amount' })).toBe(500)
    expect(await read({ aggregate: 'max', field: 'amount' })).toBe(4000)
    expect(await read({ aggregate: 'countDistinct', field: 'material' })).toBe(3)
    expect(await read({ aggregate: 'countDistinct', field: 'exactAmount' })).toBe(0)
    expect(await read({ aggregate: 'avg', field: 'exactAmount' })).toBeNull()
    expect(await read({ aggregate: 'sum', field: 'amount', dimension: 'material' })).toEqual([
      { key: 'gold', value: 6500 }, { key: 'platinum', value: 3000 }, { key: 'silver', value: 1300 },
    ])
    const where = { material: { eq: 'gold' }, weight: { gte: 10 } }
    expect((await api.find({ model, where, pagination: { limit: 1 } }, { actor })).results).toHaveLength(1)
    expect(await api.count({ model, where }, { actor })).toBe(2)
    expect(await read({ where, aggregate: 'count' })).toBe(2)
    expect(await read({ where, aggregate: 'sum', field: 'amount' })).toBe(6500)
    expect(await read({ where, aggregate: 'avg', field: 'weight' })).toBe(16)
    for (const input of [{ aggregate: 'count', field: 'weight' }, { aggregate: 'sum', field: 'material' },
      { aggregate: 'count', pagination: { limit: 1 } }, { aggregate: 'count', dimension: 'unknown' }])
      await expect(read(input)).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
    await api.create({ model, data: { material: 'bronze', amount: 0, weight: 1, exactAmount: '9007199254740993.0001' } }, { actor })
    expect(await read({ aggregate: 'sum', field: 'exactAmount' })).toBe('9007199254740993.0001')
  }), 60_000)

test('measures resolve shared values and localized dimensions in the requested locale', () => {
  const name = 'localizedMeasure'
  const localized = Model({ name, localization: 'field', schema: {
    title: text({ localized: true }), weight: number({ localized: false }),
  } })
  return withModel(localized, async (api, actor) => {
    for (const [locale, weight] of [['en', 10], ['pl', 30]]) {
      await api.create({ model: name, locale, data: { title: locale, weight } }, { actor })
      const input = { model: name, locale, aggregate: 'sum', field: 'weight', dimension: 'title' }
      expect(await api.aggregate(input, { actor })).toEqual([{ key: locale, value: weight }])
    }
  })
}, 60_000)

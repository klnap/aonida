import { expect, test } from 'vite-plus/test'
import { Model, measurement } from '../src/models/declarations.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { customScenario, scenario } from './testing/management.mjs'

const name = 'shipment'
const config = (drafts, options = {}) => Model({
  name, localization: 'none', lifecycle: { drafts, revisions: true },
  schema: {
    weight: measurement({ required: false, unit: 'kg', units: ['kg', 'lb', 'g'], precision: 3, min: 0, index: true, ...options }),
  },
})

test('incompatible, ambiguous or incomplete unit lists fail initialization', () => {
  for (const options of [{ units: ['kg', 'm'] }, { units: ['kg', 'kg'] }, { units: ['lb'] }, { unit: 'box' }])
    expect(() => compileAppSchema({ models: [config(false, options)] })).toThrow(/measurement/)
})

for (const drafts of [false, true]) test('preserves original units and compares normalized values, drafts=' + drafts, () =>
  customScenario([config(drafts)], async ({ services: { api }, sql }) => {
    const create = weight => api.create({ model: name, data: { weight } })
    const small = { value: '1.00000', unit: 'lb' }
    const a = await create(small)
    const b = await create({ value: '500', unit: 'g' })
    expect(a.weight).toEqual(small)
    for (const value of [{ ...small, base: '20' }, { value: '-1', unit: 'kg' }, { value: 1, unit: 'kg' }, { value: '1', unit: 'm' }])
      await expect(create(value)).rejects.toMatchObject({ validation: { path: 'document.weight' } })
    const find = options => api.find({ model: name, sort: 'weight', ...options })
    expect((await find({})).results.map(row => row.id)).toEqual([a.id, b.id])
    const result = await find({ where: { weight: { lessThan: { value: '0.5', unit: 'kg' } } }, units: { weight: 'kg' } })
    expect(result.results.map(row => row.weight)).toEqual([{ value: '0.454', unit: 'kg' }])
    expect((await api.findById({ model: name, id: a.id })).weight).toEqual(small)
    await expect(find({ units: { weight: 'm' } })).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
    if (drafts) await api.publish({ model: name, id: a.id, expectedVersion: a.version })
    const stored = await sql`select weight, weight_base::text as base from shipment where id=${a.id}`
    expect(stored[0].weight).toEqual(small)
    expect(BigInt(stored[0].base)).toBeGreaterThan(0n)
  }), 60000)

test('canonical uniqueness treats equivalent measures alike and defaults write both columns', () =>
  customScenario([config(false, { unique: true, defaultValue: { value: '1.00', unit: 'kg' } })], async ({ services: { api }, sql }) => {
    const first = await api.create({ model: name, data: {} })
    expect(first.weight).toEqual({ value: '1.00', unit: 'kg' })
    await expect(api.create({ model: name, data: { weight: { value: '1000', unit: 'g' } } }))
      .rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
    const indexes = await sql`select indexdef from pg_indexes where tablename='shipment' and indexdef like '%(weight_base)%'`
    expect(indexes).toHaveLength(1)
    expect(indexes[0].indexdef).toContain('UNIQUE')
  }), 60000)

test('measurement cursors sort exact equivalent values by id and bind requested output units', () =>
  scenario(async ({ services: { api } }) => {
    const ids = []
    for (const [value, unit] of [['1', 'lb'], ['0.45359237', 'kg'], ['500', 'g']]) {
      ids.push((await api.create({ model: name, data: { weight: { value, unit } } })).id)
    }
    const page = (after, unit = 'kg') => api.find({ model: name, sort: 'weight', units: { weight: unit },
      pagination: { mode: 'cursor', limit: 1, ...(after && { after }) } })
    const first = await page()
    const cursor = first.pagination.nav.cursors.next
    expect(cursor).toBeTruthy()
    await expect(page(cursor, 'lb')).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
    const second = await page(cursor)
    const third = await page(second.pagination.nav.cursors.next)
    expect([first, second, third].map(result => result.results[0].id)).toEqual([...ids.slice(0, 2).sort(), ids[2]])
  }, [], undefined, undefined, undefined, { models: [config(false)], contentAPI: { cursorSecret: crypto.randomUUID() } }), 60000)

import { defineUnitFamily } from '../src/units.js'
test('module-defined units share canonical filtering and output without changing source values', () => {
  const reels = defineUnitFamily('film.v1', { frame: '1', reel: '2400' })
  const film = Model({ name: 'film', localization: 'none', schema: {
    length: reels.measurement({ required: false, unit: 'frame', precision: 3, min: 0, index: true }),
  } })
  return customScenario([film], async ({ services: { api } }) => {
    const length = { value: '1.50', unit: reels.unit('reel') }
    const row = await api.create({ model: 'film', data: { length } })
    const frames = { value: '3600', unit: reels.unit('frame') }
    const found = await api.find({ model: 'film', where: { length: { eq: frames } }, units: { length: reels.unit('frame') } })
    expect(found.results.map(item => item.length)).toEqual([frames])
    expect((await api.findById({ model: 'film', id: row.id })).length).toEqual(length)
    await expect(api.find({ model: 'film', units: { length: 'film.v2:frame' } })).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
  })
}, 60000)

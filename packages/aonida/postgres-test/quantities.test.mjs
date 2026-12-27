import { expect, test } from 'vite-plus/test'
import { Model } from '../src/models/declarations.js'
import { dimensions, quantity } from '../src/fields.js'
import { customScenario } from './testing/management.mjs'

test('rejects duplicate axes, non-length dimensions and ambiguous packaging', () => {
  expect(() => dimensions({ unit: 'mm', axes: ['width', 'width'] })).toThrow()
  expect(() => dimensions({ unit: 'kg' })).toThrow()
  expect(() => quantity({ units: ['pair'], defaultUnit: 'box' })).toThrow()
})

test('custom axes use exact measurements and stock retains its own packaging', () => {
  const model = 'part'
  const schema = Model({ name: model, localization: 'none', lifecycle: { drafts: false, revisions: false },
    schema: {
      size: dimensions({ required: false, unit: 'mm', units: ['cm', 'mm'], axes: ['diameter', 'thickness'] }),
      stock: quantity({ required: false, units: ['piece', 'box'], defaultUnit: 'piece', min: 0 }),
    },
  })
  return customScenario([schema], async ({ services: { api } }) => {
    const size = { diameter: { value: '1.50', unit: 'cm' }, thickness: { value: '2', unit: 'mm' } }
    const row = await api.create({ model, data: { size, stock: { value: '10' } } })
    expect(row.stock).toEqual({ value: '10.000000000000000000', unit: 'piece' })
    expect(row.size).toEqual(size)
    const result = await api.find({ model, where: { 'size.diameter': { eq: { value: '15', unit: 'mm' } } } })
    expect(result.results[0].size).toEqual(size)
    for (const stock of [{ value: '-1', unit: 'box' }, { value: '2', unit: 'pack' }])
      await expect(api.create({ model, data: { size, stock } })).rejects.toThrow()
  })
}, 60000)

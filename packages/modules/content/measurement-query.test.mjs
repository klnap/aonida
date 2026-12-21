import { expect, test } from 'vite-plus/test'
import { compileWhere, compileSort, measurementOutput } from './query.js'
import { compileMeasurement } from 'aonida/models/measurement'

const measurement = compileMeasurement({ unit: 'kg', units: ['kg', 'lb', 'g'] }, 'weight')
const weight = { name: 'weight', path: 'weight', type: 'measurement', dataType: 'json', measurement }
const model = { fields: [weight] }
const pound = { value: '1.000', unit: 'lb' }
const kg = { value: '0.45359237', unit: 'kg' }

test('canonical predicates preserve equivalent values across ordered, set and null queries', () => {
  const predicate = where => compileWhere(model, { weight: where })
  const key = predicate({ eq: kg }).value
  expect(predicate({ lessThan: pound })).toMatchObject({ operator: 'lt', value: key })
  expect(predicate({ in: [pound, kg] }).value).toEqual([key, key])
  expect(predicate({ isNull: true })).toMatchObject({ operator: 'isNull', value: true })
  expect(() => predicate({ eq: { value: '12', unit: 'm' } })).toThrow(/configured unit/)
  expect(compileSort(model, '-weight').map(entry => entry.path)).toEqual([['weight'], ['id']])
})

test('output conversion is opt-in and never replaces an original source object', () => {
  const input = { weight: pound }
  expect(measurementOutput(model)).toBeUndefined()
  for (const units of [null, [], { mass: 'kg' }, { weight: 'm' }]) expect(() => measurementOutput(model, units)).toThrow()
  const convert = measurementOutput(model, { weight: 'kg' })
  expect(convert(input)).toEqual({ weight: kg })
  expect(input.weight).toBe(pound)
  for (const value of [kg, null, {}, { value: '2' }]) expect(convert({ weight: value }).weight).toBe(value)
  expect(measurementOutput({ fields: [{ ...weight, precision: 2 }] }, { weight: 'kg' })(input).weight.value).toBe('0.45')
})

import { expect, test } from 'vite-plus/test'
import { convert, type Unit } from './units.js'

test('converts exact scales across all supported families with one final rounding', () => {
  const cases: [string, Unit, Unit, string][] = [
    ['10','kg','lb','22.05'], ['100','cm','in','39.37'], ['32','°F','°C','0'], ['-40','°C','°F','-40'],
    ['0','K','°C','-273.15'], ['1','ha','m²','10000'], ['1','gal-US','mL','3785.41'], ['1','gal-imp','mL','4546.09'],
    ['1','ozt','g','31.1'], ['1','oz','g','28.35'], ['1','ct','mg','200'], ['72','km/h','m/s','20'],
    ['1','bar','kPa','100'], ['1','kWh','kJ','3600'], ['1','kW','W','1000'], ['1','GHz','MHz','1000'],
    ['1','MiB','B','1048576'], ['1','MB','B','1000000'], ['1','turn','rad','6.28'], ['1','kg/L','kg/m³','1000'],
    ['1','kgf','N','9.81'], ['1','A','mA','1000'], ['1','V','mV','1000'], ['1','Ah','C','3600'],
    ['1','N·m','N·cm','100'], ['60','L/min','L/s','1'],
  ]
  for (const [value, from, to, result] of cases) expect(convert(value, from, to, { precision: 2 })).toBe(result)
  expect(convert('9007199254740993.01','kg','g')).toBe('9007199254740993010')
  expect(convert('2.5','g','g',{ precision: 0 })).toBe('2')
  expect(convert('-3.5','g','g',{ precision: 0 })).toBe('-4')
  expect(convert('1','lb','kg')).toBe('0.45359237')
})
test('rejects invalid numbers, ambiguity and incompatible dimensions', () => {
  for (const input of ['NaN', '1e10', '1.2.3', '1'.repeat(129)]) expect(() => convert(input, 'kg', 'lb')).toThrow()
  expect(() => convert('1','kg','m')).toThrow()
  expect(() => convert('1','gal' as Unit,'L')).toThrow()
  expect(() => convert('1','N·m','J')).toThrow()
  expect(() => convert('1','m','ft',{ precision: 101 })).toThrow()
})

test('integer family scales compare affine and recurring units without division', async () => {
  const { unitFactors } = await import('./models/unit-conversion.js')
  function key(value: bigint, unit: Unit) {
    const factor = unitFactors(unit)[unit]!
    return value * BigInt(factor.multiplier) + BigInt(factor.offset)
  }
  expect(key(32n, '°F')).toBe(key(0n, '°C'))
  expect(key(36n, 'km/h')).toBe(key(10n, 'm/s'))
})

import { defineUnitFamily } from './units.js'
test('versioned application units keep decimal ratios local to the definition', () => {
  const tiles = defineUnitFamily('tiles.v1', { piece: '1', tray: '12', carton: '48' })
  expect(tiles.convert('1.5', 'carton', 'tray')).toBe('6')
  expect(tiles.convert('1', 'piece', 'tray', 4)).toBe('0.0833')
  expect(tiles.unit('carton')).toBe('tiles.v1:carton')
  for (const scale of ['0', '-1', '2e10', '1.0000000000000000001']) {
    expect(() => defineUnitFamily('tiles.v1', { piece: '1', tray: scale })).toThrow()
  }
  expect(() => defineUnitFamily('tiles.v0', { piece: '1', tray: '2' })).toThrow()
})

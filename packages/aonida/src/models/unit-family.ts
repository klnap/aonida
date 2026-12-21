import { convertWithFactors, type CustomUnit } from './unit-conversion.js'
import type { MeasurementField } from './types.js'

export const familyDefinition = Symbol.for('aonida.unitFamily')
type Definition = { readonly id: string; readonly scales: Readonly<Record<string, string>> }

export function customFactors(input: unknown) {
  const { id, scales } = input as Definition
  if (typeof id !== 'string' || !/^[a-z][a-zA-Z0-9]{0,31}\.v[1-9]\d{0,5}$/.test(id) ||
      !scales || typeof scales !== 'object' || Array.isArray(scales)) throw new RangeError('Expected a versioned unit family.')
  const entries = Object.entries(scales)
  if (entries.length < 2 || entries.length > 32 || !entries.some(([, scale]) => scale === '1'))
    throw new RangeError('Declare 2–32 units including a base unit with scale 1.')
  return Object.fromEntries(entries.map(([name, scale]) => {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,23}$/.test(name) || typeof scale !== 'string' ||
      !/^\d{1,18}(?:\.\d{1,18})?$/.test(scale)) throw new RangeError('Expected a named positive decimal scale.')
    const [integer, fraction = ''] = scale.split('.')
    // A fixed denominator keeps existing comparison keys stable when new units are added.
    const multiplier = BigInt(integer + fraction.padEnd(18, '0'))
    if (multiplier <= 0n) throw new RangeError('Unit scales must be positive.')
    return [id + ':' + name, { multiplier: String(multiplier), offset: '0' }]
  }))
}

type Options = Omit<MeasurementField, 'name' | 'type' | 'unit' | 'units' | 'admin'> & { dashboard?: MeasurementField['admin'] }

/** A module can export a family alongside its models. No process-wide registry is mutated. */
export function defineUnitFamily<const Id extends `${string}.v${number}`, const Key extends string>(
  id: Id, scales: Readonly<Record<Key, string>>,
) {
  const definition = Object.freeze({ id, scales: Object.freeze({ ...scales }) })
  const factors = customFactors(definition)
  const unit = (key: Key) => {
    const symbol = `${id}:${key}` as `${Id}:${Key}` & CustomUnit
    if (!Object.hasOwn(factors, symbol)) throw new RangeError('Unknown unit in this family.')
    return symbol
  }
  return Object.freeze({
    unit,
    convert: (value: string, from: Key, to: Key, precision = 32) =>
      convertWithFactors(value, unit(from), unit(to), factors, precision),
    measurement<const T extends Options & { unit: Key; units?: readonly Key[] }>(options: T):
      Omit<T, 'unit' | 'units'> & { type: 'measurement'; unit: ReturnType<typeof unit>; units: ReturnType<typeof unit>[] } {
      const { unit: base, units = Object.keys(scales) as Key[], ...rest } = options
      // Retain the compiler metadata at runtime without leaking its private symbol into consumer declarations.
      return Object.assign({ ...rest, type: 'measurement' as const, unit: unit(base), units: units.map(unit) },
        { [familyDefinition]: definition })
    },
  })
}

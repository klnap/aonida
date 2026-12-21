import { familyDefinition, customFactors } from './unit-family.js'
import { fail } from '../errors.js'
import { unitFactors, type MeasurementUnit } from './unit-conversion.js'
import type { Field, MeasurementField } from './types.js'

export interface MeasurementConfig {
  readonly unit: MeasurementUnit
  readonly units: readonly MeasurementUnit[]
  readonly factors: ReturnType<typeof unitFactors>
  readonly minimum?: string
  readonly maximum?: string
}

export function compileMeasurement(field: Field, path: string): MeasurementConfig {
  const { unit, units = [unit], min, max, precision } = field as MeasurementField
  try {
    const family = familyDefinition in field ? field[familyDefinition] : undefined
    const factors = family ? customFactors(family) : unitFactors(unit)
    if (min !== undefined && max !== undefined && min > max || typeof unit !== 'string' || !Array.isArray(units) || !units.includes(unit) ||
        units.length !== new Set(units).size || units.some(item => typeof item !== 'string' || !Object.hasOwn(factors, item)) ||
        precision !== undefined && (!Number.isInteger(precision) || precision < 0 || precision > 32)) throw new RangeError()
    const config = { unit, units: [...units], factors: Object.fromEntries(units.map(key => [key, factors[key]!])) }
    const bound = (value: number) => {
      if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new RangeError()
      return measurementKey({ value: String(value), unit }, config)
    }
    const result = { ...config, ...(min !== undefined && { minimum: bound(min) }), ...(max !== undefined && { maximum: bound(max) }) }
    if (field.defaultValue != null && typeof field.defaultValue !== 'function') measurementKey(field.defaultValue, result)
    return result
  } catch { return fail('INVALID_FIELD', `Invalid measurement unit, family, precision, bound or default at "${path}".`) }
}

/** Integer family ticks. Multiplication and affine adjustment are exact at 32 source decimal places. */
export function measurementKey(input: unknown, config: MeasurementConfig, bounds = true): string {
  if (!input || typeof input !== 'object' || !('unit' in input) || !('value' in input) ||
      Object.keys(input).length !== 2 || typeof input.unit !== 'string' || !Object.hasOwn(config.factors, input.unit) ||
      typeof input.value !== 'string' || !/^[+-]?\d{1,48}(?:\.\d{1,32})?$/.test(input.value)) throw new RangeError('Invalid measurement.')
  const [whole, fraction = ''] = input.value.split('.')
  const number = BigInt(whole + fraction.padEnd(32, '0'))
  const factor = config.factors[input.unit]!
  const key = number * BigInt(factor.multiplier) + BigInt(factor.offset) * 10n ** 32n
  if (bounds && (config.minimum !== undefined && key < BigInt(config.minimum) ||
      config.maximum !== undefined && key > BigInt(config.maximum))) throw new RangeError('Measurement outside bounds.')
  return String(key)
}

import { OperationError } from '../errors.js'
import { decimal, group, measurement, select } from './declarations.js'
import { unitFamily, type Unit } from './unit-conversion.js'
import type { GroupField } from './types.js'

type Common = Pick<GroupField, 'required' | 'label' | 'description' | 'localized' | 'immutable' | 'encrypted' | 'trackChanges'>
type Dimensions = Common & { unit: Unit; units?: readonly Unit[]; axes?: readonly string[]; precision?: number }
type Quantity = Common & { units: readonly string[]; defaultUnit: string; min?: number; max?: number }

export function dimensions({ unit, units, axes = ['width', 'height', 'depth'], precision, ...common }: Dimensions) {
  if (!Array.isArray(axes) || !axes.length || axes.length > 32 || new Set(axes).size !== axes.length ||
      axes.some(axis => typeof axis !== 'string' || !/^[a-z][a-zA-Z0-9]*$/.test(axis)) || unitFamily(unit) !== 'length')
    throw new OperationError('INVALID_FIELD', 'Dimensions require a length unit and 1–32 distinct named axes.')
  return group({ ...common, fields: Object.fromEntries(axes.map(name => [name,
    measurement({ unit, ...(units && { units }), ...(precision !== undefined && { precision }), required: true, min: 0 }),
  ])) })
}

export function quantity({ units, defaultUnit, min, max, ...common }: Quantity) {
  if (!Array.isArray(units) || !units.includes(defaultUnit) || units.some(value => typeof value !== 'string' || !value.trim()) ||
      new Set(units).size !== units.length || [min, max].some(limit => limit !== undefined && !Number.isSafeInteger(limit)) ||
      min !== undefined && max !== undefined && min > max)
    throw new OperationError('INVALID_FIELD', 'Quantity requires distinct package units, a listed default unit and ordered safe integer bounds.')
  return group({ ...common, fields: {
    value: decimal({ required: true, ...(min !== undefined && { minValue: String(min) }), ...(max !== undefined && { maxValue: String(max) }) }),
    unit: select({ required: true, defaultValue: defaultUnit, options: units.map(value => ({ value, label: value })) }),
  } })
}

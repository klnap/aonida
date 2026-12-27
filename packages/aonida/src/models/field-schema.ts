import { z } from 'zod'
import type { JsonValue } from '../contracts/wire-types.js'

export interface RuleContext<Data extends object = Record<string, JsonValue>> {
  readonly data: Readonly<Data>
  readonly locale: string | undefined
  readonly value: JsonValue | undefined
}

export type NativeSchema<T extends string> =
  T extends 'number' | 'integer' | 'percentage' | 'slider' | 'rating' | 'duration' ? z.ZodNumber :
  T extends 'checkbox' ? z.ZodBoolean :
  T extends 'relationship' ? z.ZodString | z.ZodArray<z.ZodString> :
  T extends 'polymorphicRelationship' ? z.ZodObject | z.ZodArray<z.ZodObject> :
  T extends 'tags' | 'array' | 'blocks' | 'multiSelect' | 'checkboxGroup' | 'primitiveList' ? z.ZodArray :
  T extends 'dateRange' | 'timeRange' | 'dateTimeRange' ? z.ZodObject<{ start: z.ZodString; end: z.ZodString }> :
  T extends 'geolocation' ? z.ZodObject<{ latitude: z.ZodNumber; longitude: z.ZodNumber }> :
  T extends 'dictionary' ? z.ZodRecord :
  T extends 'group' | 'measurement' | 'table' | 'address' ? z.ZodObject :
  T extends 'select' | 'radioGroup' | 'segmentedControl' | 'buttonGroup' | 'cardSelect' ? z.ZodEnum<Record<string, string>> :
  T extends 'text' | 'textarea' | 'email' | 'telephone' | 'identifier' | 'url' | 'slug' | 'code' | 'markdown' | 'date' | 'datetime' | 'time' | 'bigInteger' | 'decimal' | 'currency' | 'country' | 'language' | 'locale' | 'timezone' | 'color' | 'icon' | 'userReference' | 'link' | 'alignment' | 'externalReference' ? z.ZodString :
  z.ZodType

export type Portable<S extends z.ZodType> = Omit<RuleContext, 'value'> & {
  readonly schema: S
  readonly parent: Readonly<Record<string, JsonValue>>
  readonly path: string
  readonly value: z.output<S>
}
type Factory<S extends z.ZodType> = {
  validate(context: Portable<S> & import('./validation.js').ValidationContext): z.ZodType<z.output<S> | null | undefined>
}['validate']
export type Validation<S extends z.ZodType> = z.ZodType | Factory<S> | {
  shared(context: Portable<S>): z.ZodType
  readonly server: Factory<S>
}
export type FieldValidation<T extends string = string> = Validation<NativeSchema<T>>

interface Shape {
  readonly minLength?: number
  readonly maxLength?: number
  readonly min?: number
  readonly max?: number
  readonly type: string
  readonly targets?: readonly string[]
  readonly hasMany?: boolean
  readonly dataType?: string
  readonly valueType?: string
  readonly itemType?: string
  readonly options?: readonly { readonly value: string }[]
}

function primitive(type?: string) {
  switch (type) {
    case 'string': return z.string()
    case 'number': return z.number()
    case 'boolean': return z.boolean()
    default: return z.union([z.string(), z.number(), z.boolean()])
  }
}

interface Member extends Shape {
  readonly name: string
  readonly required: boolean
  readonly nullable?: boolean
  readonly fields?: readonly Member[]
}

// Keep row IDs and other framework-owned values intact on assertion parses.
export function nativeObject(fields: readonly Member[], draft = false) {
  const shape: Record<string, z.ZodType> = Object.create(null)
  for (const child of fields) {
    let schema = nativeSchema(child, child.fields, draft)
    if (child.nullable) schema = schema.nullable()
    shape[child.name] = draft || !child.required ? schema.optional() : schema
  }
  return z.looseObject(shape)
}

export function nativeSchema(field: Shape, children?: readonly Member[], draft = false): z.ZodType {
  const options = field.options?.map(option => option.value)
  switch (field.type) {
    case 'relationship': return field.hasMany ? z.array(z.string()) : z.string()
    case 'polymorphicRelationship': {
      const target = z.strictObject({ model: field.targets ? z.enum(field.targets) : z.string(), id: z.string() })
      return field.hasMany ? z.array(target) : target
    }
    case 'tags': return z.array(z.string())
    case 'integer': case 'number': {
      let number = field.type === 'integer' ? z.number().int() : z.number()
      if (field.min !== undefined) number = number.min(field.min)
      if (field.max !== undefined) number = number.max(field.max)
      return number
    }
    case 'datetime': return z.string().datetime({ offset: true })
    case 'date': return z.string().date()
    case 'group': return nativeObject(children ?? [], draft)
    case 'array': return z.array(nativeObject(children ?? [], draft))
    case 'blocks': return z.array(z.looseObject({}))
    case 'primitiveList': return z.array(primitive(field.itemType))
    case 'dictionary': return z.record(z.string(), primitive(field.valueType))
    case 'dateRange': case 'timeRange': case 'dateTimeRange': {
      const endpoint = field.type === 'dateRange' ? z.string().date()
        : field.type === 'dateTimeRange' ? z.string().datetime({ offset: true }) : z.string()
      return z.strictObject({ start: endpoint, end: endpoint })
    }
    case 'geolocation': return z.strictObject({
      latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    })
    case 'address': return z.strictObject({
      line1: z.string(), line2: z.string(), locality: z.string(), region: z.string(),
      postalCode: z.string(), country: z.string(),
    }).partial()
    case 'measurement': return z.object({ value: z.string(), unit: z.string() })
    case 'table': return z.looseObject({ rows: z.array(z.json()) })
    case 'userReference': return field.hasMany ? z.array(z.string()) : z.string()
    case 'multiSelect': case 'checkboxGroup': return z.array(options ? z.enum(options) : z.string())
    case 'select': case 'radioGroup': case 'segmentedControl': case 'buttonGroup': case 'cardSelect':
      return options ? z.enum(options) : z.string()
    case 'checkbox': return z.boolean()
    case 'duration': case 'percentage': case 'slider': case 'rating': return z.number()
    case 'text': case 'textarea': case 'slug': {
      let text = z.string()
      if (field.minLength !== undefined) text = text.min(field.minLength)
      if (field.maxLength !== undefined) text = text.max(field.maxLength)
      return text
    }
  }
  switch (field.dataType) {
    case 'string': case 'date': case 'datetime': case 'decimal': case 'bigInteger': return z.string()
    case 'number': return z.number()
    case 'boolean': return z.boolean()
    default: return z.json().refine(value => value !== null)
  }
}

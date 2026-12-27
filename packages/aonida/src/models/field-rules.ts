import { z } from 'zod'
import { normalizeDecimal } from './exact-number.js'

// Methods stay on the authoring object. Normalization copies only the field metadata.
function methods<D extends object, M extends object>(data: D, api: M) {
  const field = Object.assign({}, data, api)
  for (const key of Object.getOwnPropertyNames(data)) {
    if (!Object.hasOwn(field, key))
      Object.defineProperty(field, key, Object.getOwnPropertyDescriptor(data, key)!)
  }
  for (const key of Object.keys(api)) Object.defineProperty(field, key, { enumerable: false })
  return Object.freeze(field)
}

type InputSchema<V> = z.ZodType<V, V>

export interface Scalar<K, V, Input = InputSchema<V>> {
  readonly type: K
  /** Submitted values, including normalization. Suitable for Standard Schema consumers. */
  readonly inputSchema: Input
  /** Candidate validation also runs on stored values, without replaying normalization. */
  readonly validate: InputSchema<V>
}

export interface Rules<K extends string, V> extends Scalar<K, V> {
  optional(): Scalar<K, V | undefined, z.ZodOptional<InputSchema<V>>> & {
    readonly required: false
    readonly nullable: false
  }
  nullable(): Scalar<K, V | null> & { readonly nullable: true }
  nullish(): Scalar<K, V | null | undefined, z.ZodOptional<z.ZodNullable<InputSchema<V>>>> & {
    readonly required: false
    readonly nullable: true
  }
  default<const T extends V | (() => V)>(
    value: T,
  ): Scalar<K, V, z.ZodOptional<InputSchema<V>>> & { readonly defaultValue: T }
  refine(check: (value: V) => boolean | Promise<boolean>, message?: string): Rules<K, V>
}

function rules<K extends string, V extends string | number | boolean>(
  type: K,
  schema: InputSchema<V>,
  prepare?: InputSchema<V>,
  normalize?: (value: string) => string,
): Rules<K, V> {
  const data = { type, ...(normalize && { normalize }) }
  const inputSchema = prepare ? prepare.pipe(schema) : schema
  return methods(
    { ...data, validate: schema },
    {
      inputSchema,
      optional: () =>
        methods(
          {
            ...data,
            required: false as const,
            nullable: false as const,
            validate: schema.optional(),
          },
          { inputSchema: inputSchema.optional() },
        ),
      nullable: () =>
        methods(
          { ...data, nullable: true as const, validate: schema.nullable() },
          { inputSchema: inputSchema.nullable() },
        ),
      nullish: () =>
        methods(
          {
            ...data,
            required: false as const,
            nullable: true as const,
            validate: schema.nullish(),
          },
          { inputSchema: inputSchema.nullish() },
        ),
      default: <const T extends V | (() => V)>(value: T) =>
        methods(
          { ...data, defaultValue: value, validate: schema },
          { inputSchema: inputSchema.optional() },
        ),
      refine: (check: (value: V) => boolean | Promise<boolean>, message?: string) =>
        rules(type, schema.refine(check, message), prepare, normalize),
    },
  )
}

export interface TextRules<K extends string> extends Rules<K, string> {
  trim(): TextRules<K>
  min(length: number): TextRules<K>
  max(length: number): TextRules<K>
  regex(pattern: RegExp): TextRules<K>
  transform(map: (value: string) => string): Rules<K, string>
}

export function stringRules<K extends string>(
  type: K,
  schema = z.string(),
  prepare?: InputSchema<string>,
): TextRules<K> {
  const validation = rules(type, schema, prepare, prepare && ((value) => prepare.parse(value)))
  // Predicates before a transform constrain the submitted input only.
  const transform = (map: (value: string) => string) =>
    validation.inputSchema.transform(map).pipe(z.string())
  return methods(validation, {
    trim: () =>
      stringRules(
        type,
        z.string(),
        transform((value) => value.trim()),
      ),
    min: (length: number) => stringRules(type, schema.min(length), prepare),
    max: (length: number) => stringRules(type, schema.max(length), prepare),
    regex: (pattern: RegExp) => stringRules(type, schema.regex(pattern), prepare),
    transform: (map: (value: string) => string) => {
      const input = transform(map)
      return rules(type, z.string(), input, (value) => input.parse(value))
    },
  })
}

export interface NumericRules<K extends string> extends Rules<K, number> {
  min(value: number): NumericRules<K>
  max(value: number): NumericRules<K>
}

export function numericRules<K extends string>(
  type: K,
  schema = type === 'integer' ? z.number().int() : z.number(),
): NumericRules<K> {
  return methods(rules(type, schema), {
    min: (value: number) => numericRules(type, schema.min(value)),
    max: (value: number) => numericRules(type, schema.max(value)),
  })
}

export const checkboxRules = () => rules('checkbox', z.boolean())
// Use the same precision and scale as the unconfigured decimal column.
const decimalInput = z.string().transform((value, context) => {
  const normalized = normalizeDecimal(value, 38, 18)
  if (normalized !== undefined) return normalized
  context.addIssue({ code: 'custom', message: 'Expected an exact decimal string.' })
  return z.NEVER
})
export const decimalRules = () => rules('decimal', z.string(), decimalInput)

// The option-object form already supplies its own validation and normalization.
export function chainable<T extends (...args: never[]) => unknown, B>(
  configured: T,
  plain: () => B,
): (() => B) & T
export function chainable(configured: (input: never) => unknown, plain: () => unknown) {
  return (input?: never) => (input === undefined ? plain() : configured(input))
}

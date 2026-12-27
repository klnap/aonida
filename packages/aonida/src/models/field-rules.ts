import { z } from 'zod'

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

export interface Rules<K extends string, V> {
  readonly type: K
  readonly validate: z.ZodType<V>
  optional(): {
    readonly type: K
    readonly required: false
    readonly nullable: false
    readonly validate: z.ZodType<V | undefined>
  }
  nullable(): { readonly type: K; readonly nullable: true; readonly validate: z.ZodType<V | null> }
  nullish(): {
    readonly type: K
    readonly required: false
    readonly nullable: true
    readonly validate: z.ZodType<V | null | undefined>
  }
  default<const T extends V | (() => V)>(
    value: T,
  ): { readonly type: K; readonly defaultValue: T; readonly validate: z.ZodType<V> }
  refine(check: (value: V) => boolean | Promise<boolean>, message?: string): Rules<K, V>
}

function rules<K extends string, V extends string | number | boolean>(
  type: K,
  schema: z.ZodType<V>,
  normalize?: (value: string) => string,
): Rules<K, V> {
  const data = { type, ...(normalize && { normalize }) }
  return methods(
    { ...data, validate: schema },
    {
      optional: () => ({
        ...data,
        required: false as const,
        nullable: false as const,
        validate: schema.optional(),
      }),
      nullable: () => ({ ...data, nullable: true as const, validate: schema.nullable() }),
      nullish: () => ({
        ...data,
        required: false as const,
        nullable: true as const,
        validate: schema.nullish(),
      }),
      default: <const T extends V | (() => V)>(value: T) => ({
        ...data,
        defaultValue: value,
        validate: schema,
      }),
      refine: (check: (value: V) => boolean | Promise<boolean>, message?: string) =>
        rules(type, schema.refine(check, message), normalize),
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
  normalize?: (value: string) => string,
): TextRules<K> {
  // Predicates before a transform constrain the submitted input. Only the
  // remaining output predicates may run again on a stored value.
  function transform(map: (value: string) => string) {
    const input = schema.transform(map).pipe(z.string())
    return (value: string) => input.parse(normalize ? normalize(value) : value)
  }
  return methods(rules(type, schema, normalize), {
    trim: () =>
      stringRules(
        type,
        z.string(),
        transform((value) => value.trim()),
      ),
    min: (length: number) => stringRules(type, schema.min(length), normalize),
    max: (length: number) => stringRules(type, schema.max(length), normalize),
    regex: (pattern: RegExp) => stringRules(type, schema.regex(pattern), normalize),
    transform: (map: (value: string) => string) => rules(type, z.string(), transform(map)),
  })
}

export interface NumericRules<K extends string> extends Rules<K, number> {
  min(value: number): NumericRules<K>
  max(value: number): NumericRules<K>
}

export function numericRules<K extends string>(type: K, schema = z.number()): NumericRules<K> {
  return methods(rules(type, schema), {
    min: (value: number) => numericRules(type, schema.min(value)),
    max: (value: number) => numericRules(type, schema.max(value)),
  })
}

export const checkboxRules = () => rules('checkbox', z.boolean())
export const decimalRules = () => rules('decimal', z.string())

// The option-object form already supplies its own validation and normalization.
export function chainable<T extends (...args: never[]) => unknown, B>(
  configured: T,
  plain: () => B,
): (() => B) & T
export function chainable(configured: (input: never) => unknown, plain: () => unknown) {
  return (input?: never) => (input === undefined ? plain() : configured(input))
}

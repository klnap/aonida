import { OperationError } from '../errors.js'

// Methods are non-enumerable. Object spread carries only the compiler input.
export type Presence<T> = {
  optional(): Wrapped<T & { readonly required: false }>
  nullable(): Wrapped<T & { readonly allowsNull: true }>
  nullish(): Wrapped<T & { readonly required: false; readonly allowsNull: true }>
}
export type Wrapped<T> = T & Presence<T>
export type Fluent<T> = Wrapped<T> & (T extends { type: 'text' | 'textarea' | 'integer' | 'number' } ? {
  min(value: number): Fluent<T>
  max(value: number): Fluent<T>
} : {}) & (T extends { type: 'text' | 'textarea' } ? { trim(): Fluent<T> } : {})

export function fluent<T extends { readonly type: string }>(definition: T): Fluent<T>
export function fluent(definition: { readonly type: string }) {
  // Keep the original data separate from methods named like storage options.
  const text = definition.type === 'text' || definition.type === 'textarea'
  const next = (patch: object) => fluent({ ...definition, ...patch })
  const limit = (key: 'min' | 'max', value: number) => {
    if (!Number.isFinite(value) || text && (!Number.isSafeInteger(value) || value < 0))
      throw new OperationError('INVALID_FIELD', 'Invalid field bound.')
    const name = key + (text ? 'Length' : '')
    const current = Object.getOwnPropertyDescriptor(definition, name)?.value
    const bound = typeof current !== 'number' ? value : key === 'min' ? Math.max(current, value) : Math.min(current, value)
    return next({ [name]: bound })
  }
  const result = { ...definition }
  // These names also occur on the lowered field, so keep their values under
  // a symbol until the keyed declaration is lowered.
  const options = Object.fromEntries(Object.entries(result).filter(([k]) => ['trim','min','max'].includes(k)))
  if (Object.keys(options).length) Object.assign(result, { [bounds]: options })
  Object.defineProperties(result, {
    optional: { value: () => next({ required: false }) },
    nullable: { value: () => next({ allowsNull: true }) },
    nullish: { value: () => next({ required: false, allowsNull: true }) },
    ...(text && { trim: { enumerable: false, value: () => next({ trim: true }) } }),
    ...(text || ['integer','number'].includes(definition.type) ? {
      min: { enumerable: false, value: (n: number) => limit('min', n) },
      max: { enumerable: false, value: (n: number) => limit('max', n) },
    } : {}),
  })
  return result
}
export const bounds = Symbol('static bounds')

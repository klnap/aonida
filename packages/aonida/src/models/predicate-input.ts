import { OperationError } from '../errors.js'
import type { Where } from '../../../modules/content/types.js'

// Validate before authorization, release planning or any recursive query walker.
// Management applies its tighter transport limit before parsing the request.
export function checkPredicateInput(where: unknown): void {
  if (where === undefined) return
  const encoder = new TextEncoder()
  let nodes = 0
  let remaining = 64 * 1024
  function fail(): never {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'where must contain bounded JSON conditions.')
  }
  function charge(value: string) {
    if (value.length > remaining) fail()
    remaining -= encoder.encode(JSON.stringify(value)).length
    if (remaining < 0) fail()
  }
  function visit(value: unknown, depth: number) {
    if (++nodes > 2048 || depth > 16 || remaining < 0) fail()
    if (typeof value === 'string') return charge(value)
    if (typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean' || value === null) {
      remaining -= String(value).length
      return
    }
    if (!value || typeof value !== 'object') fail()
    if (Array.isArray(value)) {
      if (value.length > 1000 || Object.keys(value).length !== value.length) fail()
      remaining -= 2 + Math.max(0, value.length - 1)
      for (let i = 0; i < value.length; i++) {
        const child = Object.getOwnPropertyDescriptor(value, i)
        if (!child || !('value' in child)) fail()
        visit(child.value, depth + 1)
      }
      return
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) fail()
    const keys = Object.keys(value)
    remaining -= 2 + Math.max(0, keys.length - 1) + keys.length
    for (const key of keys) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail()
      charge(key)
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) fail()
      visit(descriptor.value, depth + 1)
    }
  }
  visit(where, 0)
  if (remaining < 0) fail()
}

export function* predicateFields(where: Where, hasNotField: boolean): Generator<[string, unknown]> {
  for (const [key, value] of Object.entries(where)) {
    if ((key === 'and' || key === 'or') && Array.isArray(value)) {
      for (const child of value) if (child && typeof child === 'object') yield* predicateFields(child, hasNotField)
    } else if (key === 'not' && !hasNotField && value && typeof value === 'object' && !Array.isArray(value)) {
      yield* predicateFields(value as Where, hasNotField)
    } else yield [key, value]
  }
}

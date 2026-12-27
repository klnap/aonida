import type { JsonValue } from '../contracts/wire-types.js'
import type { RuleContext } from './field-schema.js'

import type { ComputationExpression } from './types.js'

export function slugify(value: string) {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Only operations with identical local semantics may run without a server resolver.
export const serverOnly = Symbol('server-only')

export function localExpression(expression: ComputationExpression, read: (path: string) => unknown): unknown {
  const child = (item: ComputationExpression) => localExpression(item, read)
  switch (expression.op) {
    case 'literal': return expression.value
    case 'field': return read(expression.path)
    case 'uppercase': {
      const value = child(expression.value)
      return value === serverOnly ? serverOnly : typeof value === 'string' ? value.toUpperCase() : ''
    }
    case 'concat': {
      const values = expression.values.map(child)
      return values.includes(serverOnly) ? serverOnly : values.map(value => value == null ? '' : String(value)).join('')
    }
    case 'coalesce':
      for (const item of expression.values) {
        const value = child(item)
        if (value != null && value !== '') return value
      }
      return null
    case 'if': {
      const condition = child(expression.condition)
      return condition === serverOnly ? serverOnly : child(condition === true ? expression.then : expression.else)
    }
    case 'not': {
      const value = child(expression.value)
      return value === serverOnly ? serverOnly : typeof value === 'boolean' ? !value : null
    }
    default: return serverOnly
  }
}

interface DependencyField {
  readonly name: string
  readonly type: string
  readonly expression?: ComputationExpression
  readonly fields?: readonly DependencyField[]
}

// Resolve only the active branch. A per-evaluation cache shares transitive dependencies.
export function previewGenerated(fields: readonly DependencyField[], path: string, value: (path: string) => unknown) {
  const visiting = new Set<string>()
  const results = new Map<string, unknown>()
  function read(key: string): unknown {
    if (results.has(key)) return results.get(key)
    if (visiting.has(key)) throw new Error('Computed dependency cycle: ' + [...visiting, key].join(' -> '))
    let children: readonly DependencyField[] = fields
    let field: DependencyField | undefined
    for (const segment of key.split('.')) {
      field = children.find(item => item.name === segment)
      if (!field) return serverOnly
      children = field.fields ?? []
    }
    if (field?.type === 'computed') return serverOnly
    visiting.add(key)
    const result = field?.type === 'generated' && field.expression
      ? localExpression(field.expression, read) : value(key)
    visiting.delete(key)
    results.set(key, result)
    return result
  }
  return read(path)
}

export type Compute = (context: RuleContext) => JsonValue | undefined
export interface Computation {
  readonly path: string
  readonly name: string
  readonly localized: boolean
  readonly sensitive?: boolean
  readonly encrypted?: boolean
  readonly type?: string
  readonly compute?: Compute
  readonly fields?: readonly Computation[]
  readonly blocks?: readonly { readonly id: string; readonly fields: readonly Computation[] }[]
}

export function containsCompute(field: Computation): boolean {
  return !!field.compute || !!field.fields?.some(containsCompute) ||
    !!field.blocks?.some(block => block.fields.some(containsCompute))
}

type Row = Record<string, JsonValue>
function row(value: JsonValue | undefined): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Every evaluation has its own graph. Accessors resolve just the active branch,
// including reads across group boundaries and rows moved since the last edit.
export function computedValues(fields: readonly Computation[], source: Readonly<Row>,
  locale?: string, scope?: 'document' | 'localized', readable?: (path: string) => boolean) {
  const values: Row = {}
  if (!fields.some(containsCompute)) return values
  const stack: { path: string; localized: boolean }[] = []
  const pending: (() => void)[] = []
  function view(schema: readonly Computation[], input: Readonly<Row>, output: Row, prefix: string): Row {
    const data: Row = {}
    for (const field of schema) {
      const key = field.name
      const path = prefix + key
      let value = input[key]
      const active = !scope || field.localized === (scope === 'localized')
      let resolved = !field.compute || !active
      if (field.fields && row(value)) {
        const child = { ...value }
        value = view(field.fields, value, child, path + '.')
        if (containsCompute(field)) output[key] = child
      } else if (Array.isArray(value) && (field.blocks || field.fields)) {
        const rows: JsonValue[] = []
        value = value.map((item, index) => {
          if (!row(item)) return item
          const child = { ...item }
          rows.push(child)
          const children = field.fields ?? field.blocks?.find(block => block.id === item.type)?.fields ?? []
          const nested = view(children, item, child, path + '[' + (item.id ?? index) + '].')
          if (item.id !== undefined) nested.id = item.id
          if (item.type !== undefined && !Object.hasOwn(nested, 'type')) nested.type = item.type
          return Object.freeze(nested)
        })
        if (containsCompute(field) && active) output[key] = rows
      }
      function read() {
        const caller = stack.at(-1)
        if (caller && (field.sensitive || field.encrypted || !caller.localized && field.localized || readable && !readable(field.path)))
          throw new Error('Invalid computed dependency: ' + caller.path + ' -> ' + path)
        if (resolved || !field.compute) return value
        if (stack.some(item => item.path === path))
          throw new Error('Computed dependency cycle: ' + [...stack.map(item => item.path), path].join(' -> '))
        stack.push({ path, localized: field.localized })
        try {
          value = field.compute({ data: root, locale: field.localized ? locale : undefined, value: undefined })
          if (field.type === 'slug' && typeof value === 'string') value = slugify(value)
          if (value === undefined) delete output[key]
          else output[key] = value
          resolved = true
          return value
        } finally { stack.pop() }
      }
      Object.defineProperty(data, key, { get: read, enumerable: true })
      if (!resolved) pending.push(read)
    }
    return data
  }
  const root = Object.freeze(view(fields, source, values, ''))
  for (const resolve of pending) resolve()
  return values
}

import type { ModuleRegistry } from '../models/registry.js'

// Only the structural subset of the registry's JSON wire schemas is used for
// browser types. Metadata, server validators and callbacks never cross over.
interface Wire {
  type?: string
  format?: string
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  properties?: Record<string, Wire>
  required?: string[]
  items?: Wire
  prefixItems?: Wire[]
  anyOf?: Wire[]
  oneOf?: Wire[]
  allOf?: Wire[]
  enum?: unknown[]
  const?: unknown
  additionalProperties?: Wire | boolean
}

function wireType(schema: Wire): string {
  if (Object.hasOwn(schema, 'const')) return JSON.stringify(schema.const)
  if (schema.enum) return schema.enum.map(value => JSON.stringify(value)).join(' | ') || 'never'
  const choices = schema.oneOf ?? schema.anyOf
  if (choices) return choices.map(wireType).join(' | ') || 'never'
  if (schema.allOf) return schema.allOf.map(item => '(' + wireType(item) + ')').join(' & ') || 'unknown'
  switch (schema.type) {
    case 'string':
    case 'boolean':
    case 'null': return schema.type
    case 'number':
    case 'integer': return 'number'
    case 'array': {
      if (schema.prefixItems) return '[' + schema.prefixItems.map(wireType).join(', ') +
        (schema.items ? ', ...Array<' + wireType(schema.items) + '>' : '') + ']'
      return 'Array<' + wireType(schema.items ?? {}) + '>'
    }
    case 'object': {
      if (!schema.properties && typeof schema.additionalProperties === 'object')
        return 'Record<string, ' + wireType(schema.additionalProperties) + '>'
      const fields = Object.entries(schema.properties ?? {}).map(([key, value]) =>
        JSON.stringify(key) + (schema.required?.includes(key) ? '' : '?') + ': ' + wireType(value))
      return fields.length ? '{ ' + fields.join('; ') + ' }' :
        schema.additionalProperties === false ? 'Record<string, never>' : 'Record<string, unknown>'
    }
    default: return 'unknown'
  }
}

export function operationPagination(input: Wire, output: Wire): 'page' | 'cursor' | undefined {
  const request = input.properties?.pagination?.properties
  const response = output.properties?.pagination?.properties
  if (!request || !response || output.properties?.results?.type !== 'array' ||
      !output.required?.includes('pagination') || !output.required.includes('results')) return
  const mode = response.mode?.const
  if (request.mode && request.mode.const !== mode) return
  const nav = response.nav?.properties
  if (mode === 'page' && ['number', 'integer'].includes(request.page?.type ?? '') && nav?.pages?.properties?.next)
    return 'page'
  if (mode === 'cursor' && request.mode?.const === 'cursor' && request.after?.type === 'string' && nav?.cursors?.properties?.next)
    return 'cursor'
}

interface EditorHint {
  name: string
  type: string
  required: boolean
  fields?: EditorHint[]
  choices?: string[]
  min?: number
  max?: number
  step?: number
  minLength?: number
  maxLength?: number
  format?: 'date'
}

type UnsupportedInput = { path: string; segments?: string[]; optionalParents: string[] }

function editorHints(input: Wire, mutation: boolean, unsupported: UnsupportedInput[], prefix = '', optionalParents: string[] = []): EditorHint[] {
  const hints: EditorHint[] = []
  for (const [name, schema] of Object.entries(input.properties ?? {})) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(name) || name === 'constructor' || name === 'prototype' ||
        Object.hasOwn(schema, 'const') || !schema.type) continue
    const type = schema.type === 'integer' ? 'number' : schema.type
    const hint: EditorHint = { name, type, required: input.required?.includes(name) ?? false }
    if (type === 'object' && mutation && schema.properties) {
      const path = prefix + name
      hint.fields = editorHints(schema, true, unsupported, path + '.', hint.required ? optionalParents : [...optionalParents, path])
      if (!hint.fields.length) continue
    } else if (!['string', 'number', 'boolean'].includes(type)) continue
    if (schema.enum) {
      if (type !== 'string' || !schema.enum.length || !schema.enum.every(value => typeof value === 'string' && value.length > 0)) continue
      hint.choices = schema.enum as string[]
    }
    if (mutation && type === 'number') {
      if (schema.type === 'integer') hint.step = 1
      if (schema.minimum !== undefined) hint.min = schema.minimum
      if (schema.maximum !== undefined) hint.max = schema.maximum
    }
    if (mutation && type === 'string') {
      if (schema.format === 'date') hint.format = 'date'
      if (schema.minLength !== undefined) hint.minLength = schema.minLength
      if (schema.maxLength !== undefined) hint.maxLength = schema.maxLength
    }
    hints.push(hint)
  }
  if (mutation) {
    const supported = new Set(hints.map(field => field.name))
    for (const name of input.required ?? []) {
      if (supported.has(name)) continue
      if (name === '' || /[.[\]]/.test(name)) {
        const segments = [...prefix.split('.').slice(0, -1), name]
        unsupported.push({ path: `${prefix.slice(0, -1)}[${JSON.stringify(name)}]`, segments, optionalParents })
        continue
      }
      const path = prefix + name
      if (!unsupported.some(child => child.optionalParents.length === optionalParents.length &&
        (child.path.startsWith(path + '.') || child.path.startsWith(path + '[')))) {
        unsupported.push({ path, optionalParents })
      }
    }
  }
  return hints
}

/** Generation runs against the offline registry, without opening an App. */
export function managementContracts(registry: ModuleRegistry) {
  return registry.describeOperations().filter(entry => entry.management)
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(({ owner, name, kind, idempotent }) => {
      const { input, output } = registry.management.get(name)!
      const pagination = kind === 'query' && operationPagination(input, output)
      const unsupportedRequired: UnsupportedInput[] = []
      const fields = editorHints(input, kind === 'mutation', unsupportedRequired)
      return {
        owner, name, kind, idempotent, ...(pagination && { pagination }),
        fields, ...(unsupportedRequired.length && { unsupportedRequired }),
        inputType: wireType(input), outputType: wireType(output),
      }
    })
}

/** Internal generated client. The host supplies its session-bound DashboardClient on every call. */
export function managementClientSource(registry: ModuleRegistry) {
  const js = ['export const operations = Object.freeze({']
  const types = ["import type { DashboardClient } from 'aonida/dashboard'", 'export declare const operations: {']
  for (const { inputType, outputType, ...contract } of managementContracts(registry)) {
    const key = JSON.stringify(contract.name)
    const options = (contract.idempotent ? 'options: { idempotencyKey: string; ' : 'options?: { ') +
      'signal?: AbortSignal' + (contract.kind === 'mutation'
        ? '; onChanges?: (changes: { readonly models: readonly string[]; readonly overflow: boolean }) => void' : '') + ' }'
    js.push('  ' + key + ': Object.freeze({ ...' + JSON.stringify(contract) +
      ', execute: (client, input, options) => client.execute(' + key + ', input, options) }),')
    types.push('  readonly ' + key + ': ' + JSON.stringify(contract) +
      ' & { execute(client: DashboardClient, input: ' + inputType + ', ' + options + '): Promise<' + outputType + '> }')
  }
  return { javascript: js.join('\n') + '\n})\n', declarations: types.join('\n') + '\n}\n' }
}

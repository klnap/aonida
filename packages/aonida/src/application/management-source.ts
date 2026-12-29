import type { ModuleRegistry } from '../models/registry.js'

// Only the structural subset of the registry's JSON wire schemas is used for
// browser types. Metadata, server validators and callbacks never cross over.
interface Wire {
  type?: string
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

function editorHints(input: Wire) {
  return Object.entries(input.properties ?? {}).flatMap(([name, schema]) => {
    const type = schema.type === 'integer' ? 'number' : schema.type
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(name) || name === 'constructor' || name === 'prototype' ||
        Object.hasOwn(schema, 'const') || !type || !['string', 'number', 'boolean'].includes(type)) return []
    const choices = schema.enum
    if (choices && (type !== 'string' || !choices.length || choices.some(value => typeof value !== 'string' || !value))) return []
    return [{ name, type, required: input.required?.includes(name) ?? false, ...(choices && { choices }) }]
  })
}

/** Generation runs against the offline registry, without opening an App. */
export function managementContracts(registry: ModuleRegistry) {
  return registry.describeOperations().filter(entry => entry.management)
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(({ owner, name, kind, idempotent }) => {
      const { input, output } = registry.management.get(name)!
      const pagination = kind === 'query' && operationPagination(input, output)
      return {
        owner, name, kind, idempotent, ...(pagination && { pagination }),
        fields: editorHints(input), inputType: wireType(input), outputType: wireType(output),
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

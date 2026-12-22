import { ConfigurationError } from '../errors.js'
import { validModuleName } from '../models/module-definition.js'
import type { ModuleRegistry } from '../models/registry.js'
import { managementContracts } from './management-source.js'
import { facadeSource } from './facade-source.js'

const runtime = "'aonida/dashboard/api/facades.js'"
const capitalize = (key: string) => key[0]!.toUpperCase() + key.slice(1)

export function dashboardFacadeSource(registry: ModuleRegistry) {
  const builtins = 'export { api, auth, media } from ' + runtime
  const js = [builtins, 'import * as $ from ' + runtime]
  const types = [builtins, 'import type * as $ from ' + runtime]
  const groups = new Map<string, Map<string, string>>()
  for (const [index, contract] of managementContracts(registry).entries()) {
    const { owner, name, inputType, outputType, ...metadata } = contract
    const [prefix, ...segments] = name.split('.')
    const method = prefix === owner ? segments.join('.') : name
    const [first, ...rest] = method.split('.')
    const key = first! + rest.map(capitalize).join('')
    const hook = 'use' + capitalize(key)
    const group = groups.get(owner) ?? new Map<string, string>()
    if (!validModuleName(key) || group.has(key) || group.has(hook))
      throw new ConfigurationError('Invalid or conflicting Dashboard operation: ' + name)
    const factory = contract.kind === 'mutation' ? 'bindMutation' : contract.pagination ? 'bindPages' : 'bindQuery'
    js.push('const { use: $h' + index + ', ...$o' + index + ' } = $.' + factory + '(' + JSON.stringify({ name, ...metadata }) + ')')
    types.push('type $o' + index + ' = ReturnType<typeof $.' + factory + '<' + inputType + ', ' + outputType + '>>')
    group.set(key, '$o' + index)
    group.set(hook, '$h' + index)
    groups.set(owner, group)
  }
  for (const [owner, members] of groups) {
    // Reuse the server binding checks for invalid and reserved ESM identifiers.
    facadeSource([{ name: owner, methods: undefined }])
    js.push('export const ' + owner + ' = Object.freeze({')
    types.push('export declare const ' + owner + ': {')
    for (const [key, ref] of members) {
      const isHook = ref.startsWith('$h')
      js.push('  ' + key + ': ' + (isHook ? ref : 'Object.freeze(' + ref + ')') + ',')
      types.push('  readonly ' + key + ': ' + (isHook ? ref.replace('$h', '$o') + "['use']" : "Omit<" + ref + ", 'use'>"))
    }
    js.push('})')
    types.push('}')
  }
  return { js: js.join('\n') + '\n', types: types.join('\n') + '\n' }
}

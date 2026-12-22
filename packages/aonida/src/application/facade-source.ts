import { ConfigurationError } from '../errors.js'
import { validModuleName } from '../models/module-definition.js'

export const services = [
  'api', 'auth', 'cache', 'email', 'events', 'importExport', 'jobs', 'locale',
  'logger', 'media', 'notifications', 'rateLimit', 'storage', 'tags', 'workflows',
]
const reserved = new Set([
  ...services, 'modules', 'rbac',
  ...('arguments await break case catch class const continue debugger default delete do else enum ' +
    'eval export extends false finally for function if implements import in instanceof interface let ' +
    'new null package private protected public return static super switch this throw true try typeof ' +
    'var void while with yield').split(' '),
])

/** Emit only static application bindings. No App or module implementation is captured. */
export function facadeSource(entries: readonly { name: string; methods: readonly string[] | undefined }[]) {
  const lines = [
    "import { modules, OperationError } from 'aonida'",
    "export { " + services.join(', ') + " } from 'aonida'",
  ]
  const names = new Set<string>()
  for (const { name, methods } of [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (names.has(name)) throw new ConfigurationError('Duplicate facade: ' + name)
    names.add(name)
    if (methods?.length === 0) continue
    if (!validModuleName(name) || name.includes('-') || reserved.has(name))
      throw new ConfigurationError('Invalid or reserved facade: ' + name)
    if (!methods) {
      // Factory methods cannot be enumerated without executing user code.
      lines.push(
        'export const ' + name + ' = new Proxy(Object.freeze(Object.create(null)), {',
        '  get(_, key) {',
        '    if (typeof key !== "string" || key === "then") return',
        '    return (...args) => {',
        '      const method = modules.get("' + name + '")[key]',
        '      if (!method) throw new OperationError("INVALID_OPERATION", "Missing method ' + name + '." + key)',
        '      return method(...args)',
        '    }',
        '  },',
        '})',
      )
      continue
    }
    lines.push('export const ' + name + ' = Object.freeze({')
    const seen = new Set<string>()
    for (const key of [...methods].sort()) {
      if (!validModuleName(key) || seen.has(key))
        throw new ConfigurationError('Invalid or duplicate method: ' + name + '.' + key)
      seen.add(key)
      lines.push(
        '  ' + JSON.stringify(key) + '(...args) {',
        '    const method = modules.get("' + name + '")[' + JSON.stringify(key) + ']',
        '    if (!method) throw new OperationError("INVALID_OPERATION", "Missing method ' + name + '.' + key + '")',
        '    return method(...args)',
        '  },',
      )
    }
    lines.push('})')
  }
  return lines.join('\n') + '\n'
}

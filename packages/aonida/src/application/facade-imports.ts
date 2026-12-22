import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, sep } from 'node:path'
import { parse } from 'acorn'
import { ConfigurationError } from '../errors.js'

// Only the CLI has a Bun runtime. Keep parsing off the server import path.
export async function facadeImports(root: string, entry: string) {
  const files = new Set([entry])
  const names = new Set<string>()
  let bytes = 0
  for (const file of files) {
    const loader = extname(file).slice(1).replace(/^[cm]/, '')
    if (loader !== 'js' && loader !== 'jsx' && loader !== 'ts' && loader !== 'tsx') continue
    bytes += (await stat(file)).size
    if (files.size > 4096 || bytes > 32 * 1024 * 1024)
      throw new ConfigurationError('Application configuration exceeds the facade import scan limit.')
    const code = await readFile(file, 'utf8')
    const transpiler = new Bun.Transpiler({ loader })
    const imports = transpiler.scanImports(code)
    for (const dependency of imports) {
      if (!dependency.path.startsWith('.') && !dependency.path.startsWith('#')) continue
      if (dependency.path === '#aonida/facades') continue
      let path
      try {
        path = Bun.resolveSync(dependency.path, dirname(file))
      } catch {
        continue // Let the configuration loader diagnose unresolved imports.
      }
      if (path.startsWith(root + sep) && !path.includes(sep + 'node_modules' + sep)) files.add(path)
    }
    if (!imports.some(item => item.path === '#aonida/facades')) continue
    const { body } = parse(transpiler.transformSync(code), { ecmaVersion: 'latest', sourceType: 'module' })
    for (const statement of body) {
      if (statement.type === 'ImportDeclaration' && statement.source.value === '#aonida/facades') {
        for (const specifier of statement.specifiers) {
          if (specifier.type !== 'ImportSpecifier' || specifier.imported.type !== 'Identifier')
            throw new ConfigurationError('Use named imports from #aonida/facades.')
          names.add(specifier.imported.name)
        }
      }
    }
  }
  return [...names]
}

import { execFileSync } from 'node:child_process'
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import architecture from '../../tsconfig.architecture.json' with { type: 'json' }
import modules from '../../packages/modules/package.json' with { type: 'json' }
import rules from '../../.dependency-cruiser.cjs'
import runtime from '../../.dependency-cruiser-runtime.cjs'

// The resolver in dependency-cruiser keeps the .js suffix when expanding *.js.
// Expand only the declared patterns so unexported paths still fail resolution.
function sourcePaths(temp) {
  // Model public exports as re-exports, keeping private relative imports
  // distinguishable without losing traversal of the implementation graph.
  let index = 0
  function publicEntry(entry) {
    const file = temp + '/' + index++ + '.ts'
    writeFileSync(file, 'export * from ' + JSON.stringify(relative(temp, entry)) + '\n')
    return ['./' + file]
  }
  const paths = { ...architecture.compilerOptions.paths }
  for (const [name, [pattern]] of Object.entries(paths)) {
    if (!name.endsWith('/*.js')) continue
    const moduleExport = name.startsWith('@aonida/modules/')
    if (moduleExport && !Object.hasOwn(modules.exports, name.replace('@aonida/modules', '.')))
      throw Error('Undeclared module export ' + name)
    const directory = pattern.slice(0, -1)
    for (const file of globSync('**/*.{ts,tsx}', { cwd: directory })) {
      const source = directory + file
      paths[name.replace('*', file.replace(/\.tsx?$/, ''))] = moduleExport
        ? publicEntry(source)
        : [source]
    }
  }
  paths['aonida/database/postgres'] = publicEntry('packages/aonida/src/database/postgres/index.ts')
  return paths
}

export function checkArchitecture(files) {
  if (!files.length) throw Error('Expected architecture inputs')
  mkdirSync('artifacts', { recursive: true })
  const temp = mkdtempSync('artifacts/architecture-')
  try {
    const paths = sourcePaths(temp)
    const fileName = temp + '/tsconfig.json'
    writeFileSync(
      fileName,
      JSON.stringify({
        extends: resolve('tsconfig.json'),
        compilerOptions: { ...architecture.compilerOptions, baseUrl: resolve('.'), paths },
      }),
    )
    for (const config of [rules, runtime]) {
      const file = temp + '/rules.json'
      writeFileSync(
        file,
        JSON.stringify({
          ...config,
          options: { ...config.options, tsConfig: { fileName } },
        }),
      )
      execFileSync('node_modules/.bin/depcruise', ['--config', file, ...files], {
        stdio: 'inherit',
      })
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) checkArchitecture(process.argv.slice(2))

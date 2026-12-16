// Concatenate runtime-policy.mjs before this script on stdin in the isolated image.
import { readFileSync, existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'

const root = resolve('node_modules')
const nodes = new Map()
function visit(file) {
  const app = file === resolve('package.json')
  const path = app ? '.' : relative(root, file).slice(0, -'/package.json'.length)
  if (nodes.has(path)) return path
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  if (!pkg.name || (!app && (!pkg.version || pkg.name !== path.split('node_modules/').at(-1))))
    throw Error('Unsupported or aliased package at ' + path)
  const targets = new Set()
  const node = { path, name: pkg.name, version: pkg.version, targets: [] }
  nodes.set(path, node)
  const from = createRequire(file)
  const names = Object.keys({
    ...pkg.dependencies,
    ...pkg.optionalDependencies,
    ...pkg.peerDependencies,
  })
  for (const name of names.sort()) {
    if ((app || pkg.name === 'aonida') && excludedFromRuntime(name)) continue
    if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) || name === '..' || name === '.')
      throw Error('Invalid package name')
    const manifest = from.resolve
      .paths(name + '/package.json')
      ?.map((dir) => join(dir, name, 'package.json'))
      .find((candidate) => candidate.startsWith(root + '/') && existsSync(candidate))
    if (manifest) {
      if (realpathSync(manifest) !== manifest) throw Error('Unsupported symlink: ' + manifest)
      targets.add(visit(manifest))
    } else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name]) {
      throw Error('Missing installed dependency ' + name + ' of ' + path)
    }
  }
  node.targets = [...targets].sort()
  return path
}
visit(resolve('package.json'))
console.log(JSON.stringify([...nodes.values()], null, 2))

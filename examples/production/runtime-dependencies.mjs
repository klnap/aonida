// Run in the disposable production-install stage. Keep the full builder for maintenance.
// Only skip direct edges that this fixture uses to compile the browser application.
// A transitive dependency on the same package always takes precedence.
import { cpSync, readdirSync, existsSync, readFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'

const buildOnly = new Set([
  '@base-ui/react', '@medusajs/icons', '@medusajs/ui-preset', '@tailwindcss/vite',
  '@visulima/vite-overlay', '@vitejs/plugin-react', 'cmdk', 'codemirror', 'media-chrome',
  'react-aria-components', 'react-hook-form', 'react-markdown', 'sonner', 'tailwind-variants',
  'tailwindcss', 'vite',
])
const root = resolve('node_modules')
const visited = new Set()
function visit(file) {
  if (visited.has(file)) return
  visited.add(file)
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  const from = createRequire(file)
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
    if ((pkg.name === 'aonida' || file === resolve('package.json')) &&
        (buildOnly.has(name) || name.startsWith('@codemirror/') || name.startsWith('@tanstack/'))) continue
    const manifest = from.resolve.paths(name + '/package.json')?.map(dir => join(dir, name, 'package.json'))
      .find(path => path.startsWith(root + '/') && existsSync(path))
    if (manifest) visit(manifest)
    else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name]) throw Error('Missing dependency ' + name)
  }
}
visit(resolve('package.json'))
for (const file of visited) {
  if (file === resolve('package.json')) continue
  const dir = dirname(file)
  cpSync(dir, join('/runtime/node_modules', relative(root, dir)), {
    recursive: true,
    filter: path => !path.endsWith('/node_modules') && !/\.(?:[cm]?js\.map|d\.[cm]?ts)$/.test(path),
  })
}
const { bin } = JSON.parse(readFileSync('node_modules/aonida/package.json', 'utf8'))
mkdirSync('/runtime/node_modules/.bin')
symlinkSync(join('../aonida', bin.aonida), '/runtime/node_modules/.bin/aonida')

// Retain attribution from build-time packages whose code may ship in Dashboard assets.
function preserveNotices(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const path = join(directory, entry.name)
    if (entry.name.startsWith('@')) {
      preserveNotices(path)
      continue
    }
    if (!visited.has(join(path, 'package.json'))) {
      for (const file of readdirSync(path)) {
        if (/^(licen[cs]e|notice|copying|copyright)/i.test(file))
          cpSync(join(path, file), join('/runtime/notices', relative(root, path), file), { recursive: true })
      }
    }
    if (existsSync(join(path, 'node_modules'))) preserveNotices(join(path, 'node_modules'))
  }
}
preserveNotices(root)

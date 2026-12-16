// Feed the installed and bundle-matched inventory from inspect.sh, never registry guesses.
// The base operating system and runtime binary have a separate image inventory.
import { readFileSync } from 'node:fs'

const [header, ...rows] = readFileSync('distribution.tsv', 'utf8').trimEnd().split('\n')
if (!header.endsWith('\truntime\tdashboard_version_match')) throw Error('Run inspect.sh first')
const components = []
const paths = new Set()
for (const line of rows) {
  const [path, version, role, license, notices, runtime, dashboard] = line.split('\t')
  if (paths.has(path) || line.split('\t').length !== 7)
    throw Error('Duplicate or malformed row ' + path)
  paths.add(path)
  if (!path || !version || !['yes', '-'].includes(runtime) || !['yes', '-'].includes(dashboard))
    throw Error('Incomplete distribution row')
  if (runtime !== 'yes' && dashboard !== 'yes') continue
  const name = path.split('node_modules/').at(-1)
  const scoped = name.startsWith('@')
  components.push({
    type: 'library',
    'bom-ref': 'npm:' + path,
    ...(scoped ? { group: name.split('/')[0] } : {}),
    name: name.split('/').at(-1),
    version,
    purl: 'pkg:npm/' + name.replace('@', '%40') + '@' + encodeURIComponent(version),
    properties: Object.entries({ role, license, notices, runtime, dashboard }).map(
      ([key, value]) => ({
        name: 'aonida:' + key,
        value,
      }),
    ),
  })
}
if (!components.some((row) => row.name === 'aonida')) throw Error('Missing installed framework')
const graph = JSON.parse(readFileSync('runtime-graph.json', 'utf8'))
const ref = (path) => (path === '.' ? 'application' : 'npm:' + path)
const installed = new Map(
  components
    .filter((component) =>
      component.properties.some((p) => p.name === 'aonida:runtime' && p.value === 'yes'),
    )
    .map((component) => [component['bom-ref'], component.version]),
)
const seen = new Map()
for (const node of graph) {
  const id = ref(node.path)
  if (
    seen.has(id) ||
    !Array.isArray(node.targets) ||
    new Set(node.targets).size !== node.targets.length
  )
    throw Error('Duplicate or malformed graph entry: ' + id)
  if (
    id !== 'application' &&
    (!installed.has(id) ||
      installed.get(id) !== node.version ||
      node.name !== node.path.split('node_modules/').at(-1))
  )
    throw Error('Runtime identity mismatch: ' + id)
  for (const target of node.targets) {
    if (!installed.has(ref(target))) throw Error('Dangling runtime edge: ' + target)
  }
  seen.set(id, node)
}
const app = seen.get('application')
if (!app?.name || seen.size !== installed.size + 1) throw Error('Incomplete runtime inventory')
const reachable = new Set(['application'])
for (const id of reachable) for (const path of seen.get(id).targets) reachable.add(ref(path))
if (reachable.size !== seen.size) throw Error('Unreachable runtime packages')
const dependencies = [...seen.keys()].sort().map((id) => ({
  ref: id,
  dependsOn: seen.get(id).targets.map(ref).sort(),
}))
const metadata = {
  component: {
    type: 'application',
    'bom-ref': 'application',
    name: app.name,
    version: app.version,
  },
}
console.log(
  JSON.stringify(
    { bomFormat: 'CycloneDX', specVersion: '1.6', version: 1, metadata, components, dependencies },
    null,
    2,
  ),
)

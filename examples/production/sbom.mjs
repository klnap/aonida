// Feed the installed and bundle-matched inventory from inspect.sh, never registry guesses.
// The base operating system and runtime binary have a separate image inventory.
import { readFileSync } from 'node:fs'

const [header, ...rows] = readFileSync('distribution.tsv', 'utf8').trimEnd().split('\n')
if (!header.endsWith('\truntime\tdashboard_version_match')) throw Error('Run inspect.sh first')
const components = []
for (const line of rows) {
  const [path, version, role, license, notices, runtime, dashboard] = line.split('\t')
  if (!path || !version || !['yes', '-'].includes(runtime) || !['yes', '-'].includes(dashboard))
    throw Error('Incomplete distribution row')
  if (runtime !== 'yes' && dashboard !== 'yes') continue
  const name = path.split('node_modules/').at(-1)
  const scoped = name.startsWith('@')
  components.push({
    type: 'library', 'bom-ref': 'npm:' + path,
    ...(scoped ? { group: name.split('/')[0] } : {}),
    name: name.split('/').at(-1), version,
    purl: 'pkg:npm/' + name.replace('@', '%40') + '@' + encodeURIComponent(version),
    properties: Object.entries({ role, license, notices, runtime, dashboard }).map(([key, value]) => ({
      name: 'aonida:' + key, value,
    })),
  })
}
if (!components.some(row => row.name === 'aonida')) throw Error('Missing installed framework')
console.log(JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6', version: 1, components }, null, 2))

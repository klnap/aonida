// Feed to Node on stdin at the runtime image's /app. One row per installed package.
import { readFileSync, readdirSync, existsSync } from 'node:fs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const framework = json('node_modules/aonida/package.json')
const consumer = json('package.json')
const rows = []
function inspect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    const path = directory + '/' + entry.name
    if (entry.name.startsWith('@')) {
      inspect(path)
      continue
    }
    const manifest = json(path + '/package.json')
    const name = manifest.name
    const direct = path === 'node_modules/' + name
    const role = direct && framework.dependencies[name] ? 'direct'
      : direct && framework.optionalDependencies[name] ? 'optional'
      : direct && consumer.dependencies[name] ? 'consumer' : 'transitive'
    const notices = readdirSync(path).filter(file => /^(license|licence|notice|copying|copyright)/i.test(file)).sort()
    rows.push([path.slice(13), manifest.version, role, manifest.license?.type ?? manifest.license ?? 'unknown', notices.join(',') || '-'].join('\t'))
    if (existsSync(path + '/node_modules')) inspect(path + '/node_modules')
  }
}
inspect('node_modules')
console.log('installed_path\tversion\trole\tdeclared_license\troot_notices')
console.log(rows.sort().join('\n'))

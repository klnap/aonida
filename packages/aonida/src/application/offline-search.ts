import { lstat, readFile } from 'node:fs/promises'
import { catalogue } from './offline-catalogue.js'

interface GuideImport { entry: string; symbol: string; local: string; typeOnly: boolean; line: number }
interface Guide { name: string; headings: string[]; imports: GuideImport[]; sha256?: string }
export async function installedIndex(version: string | null, file = new URL('./guidance.json', import.meta.url)) {
  if (!version || !(await lstat(file)).isFile()) return
  const index: { formatVersion: number; version: string; documents: Guide[]; developmentSkillSha256?: string; catalogueSha256?: string } = JSON.parse(await readFile(file, 'utf8'))
  if (index.formatVersion === 2 && index.version === version && Array.isArray(index.documents) &&
    index.documents.every(doc => typeof doc?.name === 'string' && Array.isArray(doc.headings) &&
      Array.isArray(doc.imports) && doc.imports.every(item => typeof item?.typeOnly === 'boolean')))
    return index
}
interface Result { id: string; title: string; guidance: string; summary: string; example?: string; source?: GuideImport; availability?: { installed: boolean; registration: string; readiness: string; reason: string } }

async function registeredModules(version: string | null) {
  let payload = ''
  let bytes = 0
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > 1024 * 1024) return null
    payload += chunk
  }
  const info = JSON.parse(payload)
  if (typeof info?.version !== 'string' || !Array.isArray(info.modules) || !info.modules.every((name: unknown) => typeof name === 'string')) return null
  if (info.truncated !== undefined && info.truncated !== false) return null
  if (info.kind !== undefined || info.formatVersion !== undefined) {
    if (info.kind !== 'module-registration' || info.formatVersion !== 1 ||
        Object.keys(info).some(key => !['version', 'formatVersion', 'kind', 'modules'].includes(key))) return null
  }
  return info.version === version ? new Set<string>(info.modules) : 'version_mismatch'
}

export async function discoverOffline(command: string, args: string[], version: string | null) {
  const report = (status: string, results: Result[] = []) => ({ formatVersion: 1, packageVersion: version, status, results })
  const flags = args.filter(arg => arg.startsWith('-'))
  const words = args.filter(arg => !arg.startsWith('-'))
  const query = words[1]?.trim().toLowerCase() ?? ''
  if (flags.some(flag => flag !== '--json' && flag !== '--app-info') || new Set(flags).size !== flags.length ||
    (command === 'capabilities' ? words.length !== 0 : command === 'components' ? words.length !== 1 || words[0] !== 'list' :
      words.length !== 2 || words[0] !== 'search' || !query || query.length > 128)) return report('invalid_arguments')
  if (!version) return report('version_mismatch')
  const modules = flags.includes('--app-info') ? await registeredModules(version).catch(() => null) : undefined
  if (modules === null) return report('invalid_app_info')
  if (modules === 'version_mismatch') return report(modules)
  const results: Result[] = []
  if (import.meta.url.endsWith('.js')) {
    const documents = (await installedIndex(version))?.documents
    if (!documents) return report('version_mismatch')
    if (command === 'docs') {
      const seen = new Set<string>()
      for (const { name, headings, imports } of documents) for (const source of imports) {
        const { entry, symbol, local, typeOnly } = source
        if (symbol.toLowerCase() !== query && local.toLowerCase() !== query) continue
        const id = entry + '#' + symbol + (local === symbol ? '' : ':' + local)
        if (seen.has(id)) continue
        seen.add(id)
        const binding = symbol + (local === symbol ? '' : ' as ' + local)
        results.push({ id, title: symbol, guidance: 'dist/docs/' + name, source,
          summary: headings[0] ?? name, example: `import ${typeOnly ? 'type ' : ''}{ ${binding} } from '${entry}'` })
      }
    }
    if (command === 'docs') for (const { name, headings } of documents) {
      const match = headings.find(heading => heading.toLowerCase().includes(query))
      if (match || name.includes(query)) results.push({ id: name, title: headings[0] ?? name, guidance: 'dist/docs/' + name, summary: match ?? '' })
    }
  }
  for (const entry of catalogue) {
    if (command === 'components' && entry.kind !== 'component') continue
    if (query && ![entry.id, entry.title, entry.summary, ...entry.keywords].join(' ').toLowerCase().includes(query)) continue
    const missing = entry.modules.filter(name => !modules?.has(name))
    const registration = !entry.modules.length ? 'not_required' : !modules ? 'unknown' : missing.length ? 'disabled' : 'registered'
    const availability = { installed: true, registration, readiness: 'unknown',
      ...(modules && { evidence: 'unverified_snapshot', contribution: 'unknown' }),
      reason: registration === 'disabled' ? 'Enable required modules: ' + missing.join(', ') : 'Use app:info for declarations and doctor for readiness.' }
    results.push({ ...entry, availability })
  }
  return report(results.length ? 'ok' : 'no_matches', results.slice(0, 20))
}

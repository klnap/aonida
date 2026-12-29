import { readFile } from 'node:fs/promises'
import { catalogue } from './offline-catalogue.js'

interface Guide { name: string; headings: string[] }
interface Result { id: string; title: string; guidance: string; summary: string; example?: string; availability?: { installed: boolean; registration: string; readiness: string; reason: string } }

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
    const index: { version: string; documents: Guide[] } = JSON.parse(await readFile(new URL('./guidance.json', import.meta.url), 'utf8'))
    if (index.version !== version) return report('version_mismatch')
    if (command === 'docs') for (const { name, headings } of index.documents) {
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
      reason: registration === 'disabled' ? 'Enable required modules: ' + missing.join(', ') : 'Use app:info for declarations and doctor for readiness.' }
    results.push({ ...entry, availability })
  }
  return report(results.length ? 'ok' : 'no_matches', results.slice(0, 20))
}

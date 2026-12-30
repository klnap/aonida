import { isMainThread, Worker } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { messageDiagnostic, parseMessages, resolveDashboardI18n, type TranslationMessages } from '../models/i18n.js'
import { defineCatalog } from '../i18n/index.js'
import type { FeatureDiscovery, TranslationChannel } from './feature-discovery.js'
import { digest, inspectArtifact } from './generated-artifact.js'

interface CatalogGroup { owner: string; channel: TranslationChannel; entries: { locale: string; file: string; source: string }[] }

// Only expose diagnostics assembled here. Imports and accessors may throw private details.
const diagnostics = new WeakMap<Error, string>()
export function catalogDiagnostic(error: unknown) {
  return error instanceof Error ? diagnostics.get(error) : undefined
}

function invalidCatalog(message: string) {
  const error = new Error(message)
  diagnostics.set(error, message)
  return error
}

function quote(value: string) { return JSON.stringify(value) }


type Locales = Record<string, TranslationMessages>
export type DashboardDefaults = Record<string, Locales>

export function mergeDashboardDefaults(defaults: Locales, explicit: Locales = {}): Locales {
  function merge(base: TranslationMessages, overlay: TranslationMessages): TranslationMessages {
    const result = { ...base }
    for (const [key, value] of Object.entries(overlay)) {
      const current = base[key]
      result[key] = typeof current === 'object' && typeof value === 'object' ? merge(current, value) : value
    }
    return result
  }
  const result = { ...defaults }
  for (const [tag, messages] of Object.entries(resolveDashboardI18n({ translations: explicit }).translations)) {
    result[tag] = merge(defaults[tag] ?? {}, messages)
  }
  return result
}

type CatalogResult = { defaults: DashboardDefaults } | { diagnostic?: string }

// Bun --watch tracks dynamic imports even when Vite handles the edit. Keep the
// validation graph out of the serving process, including dictionary helpers.
async function developmentCatalogs(root: string, discovery: FeatureDiscovery) {
  const script = import.meta.url.endsWith('.ts') ? './translation-worker.ts' : './translation-worker.js'
  const worker = new Worker(new URL(script, import.meta.url), { workerData: { root, discovery } })
  try {
    const result = await new Promise<CatalogResult>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('Catalog validation stopped before completion.')))
    })
    if ('defaults' in result) return result.defaults
    throw invalidCatalog(result.diagnostic ?? 'Dashboard translations could not be loaded.')
  } finally {
    await worker.terminate()
  }
}

export async function validateTranslationCatalogs(discovery: FeatureDiscovery) {
  const defaults: DashboardDefaults = Object.create(null)
  const groups = new Map<string, CatalogGroup>()
  for (const entry of discovery.resolved.filter(item => item.kind === 'translation')) {
    const key = `${entry.owner}\0${entry.channel}`
    if (!entry.channel) throw new Error(`Missing translation channel for ${entry.source}.`)
    const group: CatalogGroup = groups.get(key) ?? { owner: entry.owner, channel: entry.channel, entries: [] }
    const source = /^[\w./-]+$/.test(entry.source) && !entry.source.startsWith('/') && !entry.source.split('/').includes('..')
      ? entry.source : '[catalog]'
    let locale: string
    try { locale = Intl.getCanonicalLocales(entry.name)[0]! }
    catch { throw invalidCatalog(`${source}: invalid locale for ${entry.owner} ${entry.channel}.`) }
    group.entries.push({ locale, file: entry.file, source })
    groups.set(key, group)
  }
  // Validate both channels before replacing either generated entry.
  const englishTypes = new Map<CatalogGroup, string>()
  for (const group of groups.values()) {
    const { owner, channel, entries } = group
    const resources = new Map<string, CatalogGroup['entries'][number]>()
    for (const entry of entries) {
      const previous = resources.get(entry.locale)
      if (previous) throw invalidCatalog(`Duplicate ${owner} ${channel} ${entry.locale}: ${previous.source} and ${entry.source}`)
      resources.set(entry.locale, entry)
    }
    const source = resources.get('en')
    if (!source) throw invalidCatalog(`Missing English ${channel} catalog for ${owner}. Add en.ts alongside ${entries[0]!.source}.`)
    const load = async ({ file, source, locale }: CatalogGroup['entries'][number]) => {
      // A long-lived CLI process must validate the current file after edits.
      const url = pathToFileURL(file)
      url.searchParams.set('revision', createHash('sha256').update(await readFile(file)).digest('hex'))
      const dictionary = (await import(/* @vite-ignore */ url.href)).default
      try { return parseMessages(dictionary, `${owner}.${channel}.${locale}`) }
      catch (error) {
        const detail = messageDiagnostic(error) ?? `invalid ${owner}.${channel}.${locale} dictionary. Use a default export with nested plain text messages.`
        throw invalidCatalog(`${source}: ${detail}`)
      }
    }
    const english = await load(source)
    // Plain default exports widen messages to string. Preserve placeholders in the generated type only.
    englishTypes.set(group, JSON.stringify(english))
    const locales: Locales = { en: english }
    if (channel === 'dashboard' && owner.startsWith('module:')) defaults[owner.slice('module:'.length)] = locales
    for (const [locale, entry] of resources) {
      if (locale === 'en') continue
      const messages = await load(entry)
      locales[locale] = messages
      try {
        defineCatalog({ owner, channel, english, translations: { [locale]: messages } })
      } catch (error) {
        if (!(error instanceof TypeError)) throw error
        throw invalidCatalog(`${entry.source}: ${error.message}`)
      }
    }
  }
  return { defaults, groups, englishTypes }
}

export async function writeTranslationCatalogs(root: string, discovery: FeatureDiscovery): Promise<DashboardDefaults> {
  if (isMainThread && process.env.AONIDA_DEV_SUPERVISOR && discovery.resolved.some(entry => entry.channel === 'dashboard'))
    return developmentCatalogs(root, discovery)
  const { defaults, groups, englishTypes } = await validateTranslationCatalogs(discovery)
  const target = resolve(root, '.aonida')
  await mkdir(target, { recursive: true })
  const write = async (channel: 'dashboard' | 'server', selected: CatalogGroup[]) => {
    const lines = [`import { defineCatalog } from 'aonida/i18n'`]
    const exports: string[] = []
    selected.sort((a, b) => a.owner.localeCompare(b.owner) || a.channel.localeCompare(b.channel))
    selected.forEach((group, index) => {
      const english = group.entries.find(item => item.locale === 'en')
      if (!english) throw new Error(`Missing English ${group.channel} catalog for ${group.owner}.`)
      const base = `catalog${index}`
      let englishPath = relative(target, english.file).split(sep).join('/')
      if (!englishPath.startsWith('.')) englishPath = `./${englishPath}`
      lines.push(`import ${base}En from ${quote(englishPath)}`)
      const localeEntries = group.entries.filter(item => item !== english).sort((a, b) => a.locale.localeCompare(b.locale))
      const localeImports = localeEntries.map((item, localeIndex) => {
        const name = `${base}Locale${localeIndex}`
        let path = relative(target, item.file).split(sep).join('/')
        if (!path.startsWith('.')) path = `./${path}`
        lines.push(`import ${name} from ${quote(path)}`)
        return `${quote(item.locale)}: ${name}`
      })
      exports.push(`${quote(`${group.owner}:${group.channel}`)}: defineCatalog({ owner: ${quote(group.owner)}, channel: ${quote(group.channel)}, english: ${base}En as ${englishTypes.get(group)}, translations: { ${localeImports.join(', ')} } })`)
    })
    lines.push(`export const catalogs = { ${exports.join(', ')} } as const`, '')
    const path = resolve(target, `i18n-${channel}.ts`)
    const contents = lines.join('\n')
    const current = await inspectArtifact(path)
    if (current.state === 'present' && current.sha256 === digest(Buffer.from(contents)).sha256) return
    const temporary = `${path}.${process.pid}.tmp`
    await writeFile(temporary, contents, { mode: 0o600 })
    await rename(temporary, path)
  }
  const values = [...groups.values()]
  await write('dashboard', values.filter(group => group.channel === 'dashboard'))
  await write('server', values.filter(group => group.channel !== 'dashboard'))
  return defaults
}

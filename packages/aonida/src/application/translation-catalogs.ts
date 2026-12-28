import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseMessages, resolveDashboardI18n, type TranslationMessages } from '../models/i18n.js'
import { defineCatalog } from '../i18n/index.js'
import type { FeatureDiscovery, TranslationChannel } from './feature-discovery.js'

interface CatalogGroup { owner: string; channel: TranslationChannel; entries: { locale: string; file: string }[] }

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

export async function writeTranslationCatalogs(root: string, discovery: FeatureDiscovery): Promise<DashboardDefaults> {
  const defaults: DashboardDefaults = Object.create(null)
  const target = resolve(root, '.aonida')
  await mkdir(target, { recursive: true })
  const groups = new Map<string, CatalogGroup>()
  for (const entry of discovery.resolved.filter(item => item.kind === 'translation')) {
    const key = `${entry.owner}\0${entry.channel}`
    if (!entry.channel) throw new Error(`Missing translation channel for ${entry.source}.`)
    const group: CatalogGroup = groups.get(key) ?? { owner: entry.owner, channel: entry.channel, entries: [] }
    group.entries.push({ locale: entry.name, file: entry.file })
    groups.set(key, group)
  }
  // Validate both channels before replacing either generated entry.
  const englishTypes = new Map<CatalogGroup, string>()
  for (const group of groups.values()) {
    const { owner, channel, entries } = group
    const resources = new Map<string, string>()
    for (const { locale, file } of entries) {
      const tag = Intl.getCanonicalLocales(locale)[0]!
      const previous = resources.get(tag)
      if (previous) throw new Error(`Duplicate ${owner} ${channel} ${tag}: ${relative(root, previous)} and ${relative(root, file)}`)
      resources.set(tag, file)
    }
    const source = resources.get('en')
    if (!source) throw new Error(`Missing English ${channel} catalog for ${owner}.`)
    const load = async (file: string) => {
      // A long-lived CLI process must validate the current file after edits.
      const url = pathToFileURL(file)
      url.searchParams.set('revision', createHash('sha256').update(await readFile(file)).digest('hex'))
      return parseMessages((await import(/* @vite-ignore */ url.href)).default, relative(root, file))
    }
    const english = await load(source)
    // Plain default exports widen messages to string. Preserve placeholders in the generated type only.
    englishTypes.set(group, JSON.stringify(english))
    const locales: Locales = { en: english }
    if (channel === 'dashboard' && owner.startsWith('module:')) defaults[owner.slice('module:'.length)] = locales
    for (const [locale, file] of resources) {
      if (locale === 'en') continue
      const messages = await load(file)
      locales[locale] = messages
      try {
        defineCatalog({ owner, channel, english, translations: { [locale]: messages } })
      } catch (error) {
        if (!(error instanceof TypeError)) throw error
        throw new Error(`${relative(root, file)}: ${error.message}`)
      }
    }
  }
  const write = async (channel: 'dashboard' | 'server', selected: CatalogGroup[]) => {
    const lines = [`import { defineCatalog } from 'aonida/i18n'`]
    const exports: string[] = []
    selected.sort((a, b) => a.owner.localeCompare(b.owner) || a.channel.localeCompare(b.channel))
    selected.forEach((group, index) => {
      const english = group.entries.find(item => Intl.getCanonicalLocales(item.locale)[0] === 'en')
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
        return `${quote(Intl.getCanonicalLocales(item.locale)[0]!)}: ${name}`
      })
      exports.push(`${quote(`${group.owner}:${group.channel}`)}: defineCatalog({ owner: ${quote(group.owner)}, channel: ${quote(group.channel)}, english: ${base}En as ${englishTypes.get(group)}, translations: { ${localeImports.join(', ')} } })`)
    })
    lines.push(`export const catalogs = { ${exports.join(', ')} } as const`, '')
    const path = resolve(target, `i18n-${channel}.ts`)
    const temporary = `${path}.${process.pid}.tmp`
    await writeFile(temporary, lines.join('\n'), { mode: 0o600 })
    await rename(temporary, path)
  }
  const values = [...groups.values()]
  await write('dashboard', values.filter(group => group.channel === 'dashboard'))
  await write('server', values.filter(group => group.channel !== 'dashboard'))
  return defaults
}

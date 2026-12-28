/** Serializable Dashboard text and language configuration. The Dashboard package owns the message catalog and its typing. */
export interface TranslationMessages {
  readonly [key: string]: string | TranslationMessages
}

export interface DashboardI18nConfig {
  readonly defaultLanguage?: string
  readonly languages?: Readonly<Record<string, { readonly label?: string }>>
  readonly translations?: Readonly<Record<string, TranslationMessages>>
}

export interface DashboardI18nResources {
  readonly defaultLanguage: string
  readonly languages: Readonly<Record<string, { readonly label?: string }>>
  readonly translations: Readonly<Record<string, TranslationMessages>>
  readonly moduleTranslations: Readonly<Record<string, TranslationMessages>>
}

export type LocalizedDashboardText = string | Readonly<Record<string, string>>


/** Languages with a built-in Dashboard catalog. The catalog itself belongs to the Dashboard package. */
const builtInLanguages: Record<string, { label?: string }> = { en: {} }

export function normalizeDashboardText(value: LocalizedDashboardText, path: string): LocalizedDashboardText {
  if (typeof value === 'string') return value
  const entries = languageEntries(value, path)
  if (!entries.length) throw new Error(`${path} needs at least one translation.`)
  return Object.fromEntries(entries.map(([language, text]) => [language, nonBlank(text, `${path}.${language}`)]))
}

export function resolveDashboardText(value: LocalizedDashboardText | undefined, language: string, fallback?: string): string | undefined {
  if (typeof value === 'string' || value === undefined) return value ?? fallback
  for (const candidate of [...languageHierarchy(language), 'en']) {
    if (Object.hasOwn(value, candidate)) return value[candidate]
  }
  return fallback
}

function languageHierarchy(language: string): string[] {
  try {
    const locale = new Intl.Locale(language)
    return [...new Set([locale.baseName, ...(locale.script ? [`${locale.language}-${locale.script}`] : []), locale.language])]
  } catch { return [] }
}

export function resolveConfiguredLanguage(language: string, languages: DashboardI18nResources['languages']): string | undefined {
  if (Object.hasOwn(languages, language)) return language
  return languageHierarchy(language).find(candidate => Object.hasOwn(languages, candidate))
}

type ModuleTranslations = {
  readonly name: string
  readonly dashboardTranslations?: Readonly<Record<string, TranslationMessages>>
}

const emptyResources: DashboardI18nResources = {
  defaultLanguage: 'en', languages: builtInLanguages, translations: {}, moduleTranslations: {},
}

export function resolveDashboardI18n(config: DashboardI18nConfig | undefined, modules: readonly ModuleTranslations[] = []): DashboardI18nResources {
  if (!config && !modules.some(module => module.dashboardTranslations)) return emptyResources
  if (config !== undefined) entries(config, 'dashboard.i18n')
  const languages: Record<string, { label?: string }> = { ...builtInLanguages }
  for (const [language, entry] of languageEntries(config?.languages ?? {}, 'dashboard.i18n.languages')) {
    entries(entry, `dashboard.i18n.languages.${language}`)
    const label = (entry as { label?: unknown }).label
    languages[language] = label === undefined ? {} : { label: nonBlank(label, `dashboard.i18n.languages.${language}.label`) }
  }
  const translations: Record<string, TranslationMessages> = {}
  for (const [language, value] of languageEntries(config?.translations ?? {}, 'dashboard.i18n.translations')) {
    translations[language] = parseMessages(value, `dashboard.i18n.translations.${language}`)
    languages[language] ??= {}
  }
  const contributions: Record<string, Record<string, TranslationMessages>> = {}
  for (const module of modules) {
    if (!module.dashboardTranslations) continue
    checkKey(module.name, 'module identifier')
    for (const [language, value] of languageEntries(module.dashboardTranslations, `modules.${module.name}.dashboardTranslations`)) {
      const languageModules = contributions[language] ??= {}
      languageModules[module.name] = parseMessages(value, `modules.${module.name}.${language}`)
      languages[language] ??= {}
    }
  }
  const requested = config?.defaultLanguage === undefined ? 'en' : languageTag(config.defaultLanguage, 'dashboard.i18n.defaultLanguage')
  const defaultLanguage = resolveConfiguredLanguage(requested, languages)
  if (!defaultLanguage) throw new Error(`Dashboard language "${requested}" has no language metadata or catalog.`)
  const moduleTranslations = Object.fromEntries(
    Object.entries(contributions).map(([language, modules]) => [language, { modules }]),
  )
  return { defaultLanguage, languages, translations, moduleTranslations }
}

const messageErrors = new WeakMap<Error, string>()

function invalidMessage(detail: string) {
  const error = new Error(detail)
  messageErrors.set(error, detail)
  return error
}

export function messageDiagnostic(error: unknown) {
  return error instanceof Error ? messageErrors.get(error) : undefined
}

function entries(value: unknown, path: string): [string, unknown][] {
  if (typeof value !== 'object' || value === null || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw invalidMessage(`${path} must be a plain object.`)
  }
  return Object.entries(value)
}

function languageTag(value: string, path: string): string {
  try {
    if (typeof value === 'string') {
      const [tag] = Intl.getCanonicalLocales(value)
      if (tag) return tag
    }
  } catch { /* Report the configuration path below. */ }
  throw new Error(`${path} must be a BCP 47 language tag.`)
}

function languageEntries(value: unknown, path: string): [string, unknown][] {
  const seen = new Set<string>()
  return entries(value, path).map(([input, resource]) => {
    const language = languageTag(input, `${path}.${input}`)
    if (seen.has(language)) throw new Error(`${path} defines "${language}" more than once.`)
    seen.add(language)
    return [language, resource]
  })
}

function checkKey(key: string, path: string) {
  if (!/^[\w-]+$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) {
    throw invalidMessage(`Invalid translation key at ${path}[${JSON.stringify(key.slice(0, 100))}].`)
  }
}

function nonBlank(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim()) throw invalidMessage(`${path} must be non-empty text.`)
  return value
}

export function parseMessages(value: unknown, path: string, depth = 0): TranslationMessages {
  if (depth > 16) throw invalidMessage(`${path} exceeds the translation nesting limit.`)
  return Object.fromEntries(entries(value, path).map(([key, child]) => {
    checkKey(key, path)
    const childPath = `${path}.${key}`
    if (typeof child !== 'string') return [key, parseMessages(child, childPath, depth + 1)]
    const text = nonBlank(child, childPath)
    if (text.includes('$t(')) throw invalidMessage(`${childPath} must use plain text and interpolation.`)
    return [key, text]
  }))
}

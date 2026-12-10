import type { DashboardBootstrap, DashboardModel } from '@aonida/runtime/dashboard-contract'
import { isRecord } from '../../components/dashboard-format.js'

export const allLocaleOption = 'all'

export function readLocaleSearch(search: Record<string, unknown>): string | undefined {
  return search.localeMode === allLocaleOption ? allLocaleOption : typeof search.locale === 'string' ? search.locale : undefined
}

const localePreferenceKey = 'tbd-dashboard-locale'
type LocalePreference = { selection?: string | undefined; lastLocale?: string | undefined }

function readLocalePreference(): LocalePreference {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(localePreferenceKey) ?? '{}')
    if (!isRecord(value)) return {}
    return {
      selection: typeof value.selection === 'string' ? value.selection : undefined,
      lastLocale: typeof value.lastLocale === 'string' ? value.lastLocale : undefined,
    }
  } catch { return {} }
}

export function saveLocalePreference(selection: string, lastLocale?: string): void {
  try { localStorage.setItem(localePreferenceKey, JSON.stringify({ selection, lastLocale })) } catch { /* optional browser preference */ }
}

export function isContentLocale(bootstrap: DashboardBootstrap, locale: unknown): locale is string {
  return typeof locale === 'string' && locale !== allLocaleOption && bootstrap.locales.includes(locale)
}

export function resolveLocaleScope(bootstrap: DashboardBootstrap | undefined, model: DashboardModel | undefined, requested?: string): LocalePreference & { activeLocale?: string | undefined } {
  if (!bootstrap) return {}
  const stored = readLocalePreference()
  const valid = (locale: string | undefined) => locale === allLocaleOption || isContentLocale(bootstrap, locale)
  const defaultLocale = defaultModelLocale(bootstrap, undefined)
  const remembered = isContentLocale(bootstrap, stored.lastLocale) ? stored.lastLocale
    : (model ? localStorageLocale(model.id, bootstrap.locales) : undefined) ?? defaultLocale
  const selection = valid(requested) ? requested : valid(stored.selection) ? stored.selection : remembered
  const lastLocale = isContentLocale(bootstrap, selection) ? selection : remembered
  const available = model?.localization === 'none' ? [] : model?.effectiveLocales ?? bootstrap.locales
  const activeLocale = isAvailable(available, lastLocale) ? lastLocale
    : selection === allLocaleOption ? defaultModelLocale(bootstrap, model) : undefined
  return { selection, lastLocale, activeLocale }
}

export function defaultModelLocale(bootstrap: DashboardBootstrap | undefined, model: DashboardModel | undefined): string | undefined {
  if (!bootstrap || model?.localization === 'none') return undefined
  const available = model?.effectiveLocales ?? bootstrap.locales
  return isAvailable(available, bootstrap.defaultLocale) ? bootstrap.defaultLocale : available[0]
}

function isAvailable(locales: readonly string[], locale: string | undefined): locale is string {
  return locale !== undefined && locale !== allLocaleOption && locales.includes(locale)
}

function localStorageLocale(model: string, locales: readonly string[]): string | undefined {
  try { const value = localStorage.getItem(`tbd-studio-locale:${model}`); return value && value !== allLocaleOption && locales.includes(value) ? value : undefined } catch { return undefined }
}

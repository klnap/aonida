import type { DashboardBootstrap, DashboardModel } from '@klnap/cms-backend/dashboard-contract'
import { isRecord } from '../../components/dashboard-format.js'

export const allLocaleOption = 'all'
export const chooseModelLocaleOption = 'choose-locale'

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
  const available = model?.localization === 'none' ? [] : model?.effectiveLocales ?? bootstrap.locales
  const stored = readLocalePreference()
  const legacy = model ? localStorageLocale(model.id, available) : undefined
  const lastLocale = isAvailable(available, stored.lastLocale) ? stored.lastLocale : legacy ?? (isAvailable(available, bootstrap.defaultLocale) ? bootstrap.defaultLocale : undefined)
  const valid = (locale: string | undefined) => locale === allLocaleOption || isAvailable(available, locale)
  // An explicit stale URL selection must not silently open another locale.
  const selection = requested !== undefined && !valid(requested)
    ? chooseModelLocaleOption
    : valid(requested) ? requested : valid(stored.selection) ? stored.selection : lastLocale
  const anchor = selection === allLocaleOption ? lastLocale : selection === chooseModelLocaleOption ? undefined : selection
  return { selection, lastLocale: anchor ?? lastLocale, activeLocale: model?.localization === 'none' || selection === chooseModelLocaleOption ? undefined : anchor }
}

function isAvailable(locales: readonly string[], locale: string | undefined): locale is string {
  return locale !== undefined && locale !== allLocaleOption && locales.includes(locale)
}

function localStorageLocale(model: string, locales: readonly string[]): string | undefined {
  try { const value = localStorage.getItem(`tbd-studio-locale:${model}`); return value && value !== allLocaleOption && locales.includes(value) ? value : undefined } catch { return undefined }
}

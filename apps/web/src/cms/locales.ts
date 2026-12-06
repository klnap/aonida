import 'server-only'
import { websiteConfig } from './config'
import { getLocalization } from './data'
import type { CmsLocalization } from './client'

export interface ResolvedLocale {
  readonly locale: string
  readonly direction: 'ltr' | 'rtl'
  readonly label: string
}

function canonical(value: string): string | undefined {
  try { return Intl.getCanonicalLocales(value)[0] } catch { return undefined }
}

/**
 * A request locale is served only if the application exposes it AND the CMS has registered it.
 * Returns undefined for anything else (unknown, malformed, or not exposed), which the caller turns into a
 * 404. A CMS outage throws instead, so it is never mistaken for an unknown locale.
 */
export async function resolveLocale(param: string): Promise<ResolvedLocale | undefined> {
  const locale = canonical(decodeURIComponent(param))
  const config = websiteConfig()
  if (!locale || locale !== param || !config.locales.includes(locale)) return undefined
  const registered = (await getLocalization(config.namespace)).locales.find(item => item.code === locale)
  return registered ? { locale, direction: registered.direction, label: registered.label } : undefined
}

/** Whether a model has public content in this locale under its own policy. No fallback to another language. */
export function modelSupportsLocale(localization: CmsLocalization, model: string, locale: string): boolean {
  return localization.models.find(entry => entry.model === model)?.locales.includes(locale) ?? false
}

/** Website locales that are also registered in the CMS and usable for this model. */
export function alternateLocales(localization: CmsLocalization, model: string): readonly string[] {
  return websiteConfig().locales.filter(locale => modelSupportsLocale(localization, model, locale))
}

/** The website's entry locale: the configured default if the CMS knows it, else the first exposed locale it knows. */
export async function defaultWebsiteLocale(): Promise<string | undefined> {
  const config = websiteConfig()
  const registered = new Set((await getLocalization(config.namespace)).locales.map(item => item.code))
  return [config.defaultLocale, ...config.locales].find(locale => registered.has(locale))
}

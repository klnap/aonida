import 'server-only'

/**
 * Application-owned configuration. Website locales are separate from the CMS locale registry and from
 * each model's locale policy: a locale is served only when all three allow it.
 *
 * `locales` and `defaultLocale` are the deployment fallback and the prerender sample. At runtime the website
 * reads its exposed locales from the published site-settings singleton (`websiteLocales`,
 * `defaultWebsiteLocale`), so an administrator can expose a registered locale without a redeploy.
 */
export interface WebsiteConfig {
  readonly url: string
  /** Names this CMS installation in cache keys and tags. */
  readonly namespace: string
  readonly locales: readonly string[]
  readonly defaultLocale: string
}

export function canonical(value: string): string {
  const [locale] = Intl.getCanonicalLocales(value.trim())
  if (!locale) throw new Error(`Invalid locale "${value}".`)
  return locale
}

let cached: WebsiteConfig | undefined
/** Fails closed: a missing or malformed setting throws instead of falling back to a guess. */
export function websiteConfig(): WebsiteConfig {
  if (cached) return cached
  const url = process.env.CMS_URL
  if (!url) throw new Error('CMS_URL is required, for example http://127.0.0.1:4176.')
  const parsed = new URL(url)
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) throw new Error('CMS_URL must be an HTTP(S) origin without credentials.')
  const namespace = process.env.CMS_NAMESPACE ?? 'default'
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(namespace)) throw new Error('CMS_NAMESPACE must be lowercase letters, digits and hyphens.')
  const locales = [...new Set((process.env.WEBSITE_LOCALES ?? 'pl,en').split(',').map(canonical))]
  const defaultLocale = canonical(process.env.WEBSITE_DEFAULT_LOCALE ?? locales[0]!)
  if (!locales.includes(defaultLocale)) throw new Error('WEBSITE_DEFAULT_LOCALE must be one of WEBSITE_LOCALES.')
  return cached = { url: parsed.origin, namespace, locales, defaultLocale }
}

/** Parses a comma-separated locale list from content. Malformed entries are dropped, never repaired. */
export function parseLocaleList(raw: string | null | undefined): string[] {
  const locales: string[] = []
  for (const part of (raw ?? '').split(',').slice(0, 50)) {
    try { const locale = canonical(part); if (!locales.includes(locale)) locales.push(locale) } catch { /* ignore */ }
  }
  return locales
}

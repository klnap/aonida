import { createInstance } from 'i18next'
import type { i18n } from 'i18next'
import { en } from './translations/en.js'
import { builtInDashboardTranslations, validateDashboardOverrides } from './config.js'
import { parseMessages, resolveConfiguredLanguage, resolveDashboardI18n } from 'aonida/models/i18n'
import type { DashboardI18nResources } from './types.js'

export const dashboardNamespace = 'dashboard'
const preferenceKey = (installation: string) => `tbd-dashboard:language:${encodeURIComponent(installation)}`

export function createDashboardI18n(): i18n {
  const instance = createInstance()
  void instance.init({
    resources: { en: { [dashboardNamespace]: structuredClone(en) } },
    lng: 'en',
    fallbackLng: 'en',
    load: 'all',
    ns: [dashboardNamespace],
    defaultNS: dashboardNamespace,
    initAsync: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false, skipOnVariables: true },
  })
  return instance
}

export async function registerDashboardResources(instance: i18n, installation: string, config: DashboardI18nResources = resolveDashboardI18n(undefined)): Promise<void> {
  const supported = Object.keys(config.languages)
  if (!supported.includes('en') || !supported.includes(config.defaultLanguage) ||
      supported.some(language => Intl.getCanonicalLocales(language)[0] !== language)) {
    throw new Error('Dashboard resources need English and a valid supported default language.')
  }
  let preferred: string | null = null
  try { preferred = window.localStorage.getItem(preferenceKey(installation)) } catch { /* Storage is optional. */ }
  const language = (preferred ? resolveConfiguredLanguage(preferred, config.languages) : undefined) ?? config.defaultLanguage
  const resourceEntries = (resources: DashboardI18nResources['translations'], domain: string) =>
    Object.entries(resources).map(([language, messages]) => {
      if (!supported.includes(language)) throw new Error(`Unsupported Dashboard resource language: ${language}`)
      return [language, parseMessages(messages, `${domain}.${language}`)] as const
    })
  const moduleResources = resourceEntries(config.moduleTranslations, 'Dashboard modules')
  for (const [, messages] of moduleResources) {
    if (Object.keys(messages).some(key => key !== 'modules')) throw new Error('Module resources must use the modules translation group.')
  }
  const consumerResources = resourceEntries(config.translations, 'Dashboard translations')
  const builtInResources = Object.entries(builtInDashboardTranslations).filter(([language]) => language !== 'en' && supported.includes(language))
  validateDashboardOverrides([...builtInResources, ...consumerResources], moduleResources.map(([, resource]) => resource))
  // Replace only the Dashboard namespace after validating the entire incoming configuration.
  for (const language of Object.keys(instance.store.data)) instance.removeResourceBundle(language, dashboardNamespace)
  instance.addResourceBundle('en', dashboardNamespace, structuredClone(en), true, true)
  for (const [language, messages] of [...builtInResources, ...moduleResources, ...consumerResources]) {
    instance.addResourceBundle(language, dashboardNamespace, messages, true, true)
  }
  await instance.changeLanguage(language)
}

export function saveDashboardLanguage(instance: i18n, installation: string, language: string) {
  void instance.changeLanguage(language)
  try { window.localStorage.setItem(preferenceKey(installation), language) } catch { /* The current session still uses the selected language. */ }
}

export function dashboardLanguageLabel(language: string, metadata: { readonly label?: string }): string {
  if (metadata.label) return metadata.label
  return new Intl.DisplayNames([language], { type: 'language' }).of(language) ?? language
}

/** A rejected development edit must not unmount an editor with unsaved changes. */
export async function refreshDashboardResources(instance: i18n, installation: string, next: DashboardI18nResources) {
  try {
    await registerDashboardResources(instance, installation, next)
    return true
  } catch {
    console.warn('Dashboard translation update rejected. Check the language and translation keys.')
    return false
  }
}

import { canonicalLocaleCode } from '@aonida/modules/browser'
import { hasLocaleFlag } from 'aonida/dashboard/components/locale-flag.js'

const languageDefaults: Readonly<Record<string, string>> = {
  pl: 'PL', en: 'GB', de: 'DE', fr: 'FR', es: 'ES', it: 'IT', pt: 'PT',
  uk: 'UA', cs: 'CZ', nl: 'NL', sv: 'SE', da: 'DK', fi: 'FI',
}

export function validLocaleCode(value: string) {
  try { return canonicalLocaleCode(value.trim()) }
  catch { return undefined }
}

export function localeIdentityKey(value: string) {
  return (validLocaleCode(value) ?? value.trim()).toLowerCase()
}

export function suggestLocaleFlag(value: string): string | null {
  const code = validLocaleCode(value)
  if (!code) return null
  const locale = new Intl.Locale(code)
  const flag = locale.region ?? languageDefaults[locale.baseName] ?? locale.maximize().region
  return flag && hasLocaleFlag(flag) ? flag : null
}

export function searchKey(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

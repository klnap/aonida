import type { DashboardBootstrap } from 'aonida/contracts/dashboard'
import { useTranslation } from 'react-i18next'
import { LocaleFlag } from './locale-flag.js'

/** Preserve registry order within a group and leave ordinary catalogs untouched. */
export function groupedLocales(codes: readonly string[], metadata?: DashboardBootstrap['localeMetadata']) {
  if (!codes.some(code => metadata?.[code]?.group)) return codes
  return [...codes].sort((a, b) => {
    const left = metadata?.[a]?.group, right = metadata?.[b]?.group
    if (left === right) return 0
    return !right || (left && left < right) ? -1 : 1
  })
}

export function localeName(code: string, metadata?: DashboardBootstrap['localeMetadata'], language = code): string {
  const label = metadata?.[code]?.label
  if (label) return metadata?.[code]?.group ? metadata[code].group + ' / ' + label : label
  try {
    const name = new Intl.DisplayNames([language], { type: 'language', languageDisplay: 'standard' }).of(code) ?? code
    return name.charAt(0).toLocaleUpperCase(language) + name.slice(1)
  } catch { return code }
}

export function LocaleLabel({ locale, metadata, wrap = false, label, size }: {
  locale: string; metadata?: DashboardBootstrap['localeMetadata']; wrap?: boolean; label?: string; size?: 16 | 18 | 20
}) {
  const { i18n } = useTranslation('dashboard')
  return <span className="inline-flex min-w-0 max-w-full items-center gap-2">
    <LocaleFlag flag={metadata?.[locale]?.flag} size={size ?? 16} />
    <span className={wrap ? 'min-w-0 wrap-anywhere whitespace-normal' : 'min-w-0 truncate'}>{label ?? localeName(locale, metadata, i18n.language)}</span>
  </span>
}

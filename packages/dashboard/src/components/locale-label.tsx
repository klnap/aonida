import type { DashboardBootstrap } from '@aonida/backend/dashboard-contract'
import { useTranslation } from 'react-i18next'
import { LocaleFlag } from './locale-flag.js'

export function localeName(code: string, metadata?: DashboardBootstrap['localeMetadata'], language = code): string {
  const label = metadata?.[code]?.label
  if (label) return label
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

import type { DashboardBootstrap } from '@klnap/cms-backend/dashboard-contract'

export function localeName(code: string, metadata?: DashboardBootstrap['localeMetadata']): string {
  const label = metadata?.[code]?.label
  if (label) return label
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code
    return name.charAt(0).toLocaleUpperCase() + name.slice(1)
  } catch { return code }
}

export function LocaleLabel({ locale, metadata, wrap = false, label }: { locale: string; metadata?: DashboardBootstrap['localeMetadata']; wrap?: boolean; label?: string }) {
  const flag = metadata?.[locale]?.flagUrl
  return <span className="inline-flex min-w-0 max-w-full items-center gap-2">
    {flag?.startsWith('data:image/svg+xml,') && <img src={flag} alt="" className="aspect-3/2 w-[18px] shrink-0 rounded-xs" />}
    <span className={wrap ? 'min-w-0 wrap-anywhere whitespace-normal' : 'min-w-0 truncate'}>{label ?? localeName(locale, metadata)}</span>
  </span>
}

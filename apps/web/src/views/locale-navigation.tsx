import Link from 'next/link'
import { websiteConfig } from '@/cms/config'
import { getLocalization } from '@/cms/data'
import { exposedLocales } from '@/cms/locales'

/** Language links for locales that the website exposes and the CMS has registered. */
export async function LocaleNavigation({ current }: { current: string }) {
  const config = websiteConfig()
  const registered = new Map((await getLocalization(config.namespace)).locales.map(locale => [locale.code, locale]))
  return (
    <nav aria-label="Language">
      <Link href={`/${current}`}>Home</Link>{' · '}
      <Link href={`/${current}/articles`}>Articles</Link>{' · '}
      {(await exposedLocales()).locales.flatMap(locale => {
        const entry = registered.get(locale)
        return entry ? [<Link key={locale} href={`/${locale}`} hrefLang={locale} lang={locale} aria-current={locale === current ? 'true' : undefined}>{entry.label}</Link>] : []
      })}
    </nav>
  )
}

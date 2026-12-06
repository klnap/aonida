import type { ReactNode } from 'react'
import { websiteConfig } from '@/cms/config'
import { getLocalization } from '@/cms/data'
import { exposedLocales } from '@/cms/locales'
import { LocaleNavigation } from '@/views/locale-navigation'

// The deployment fallback locales are prerendered. This list is only a sample: any other locale the
// administrator exposes in site settings and the CMS has registered is rendered on demand and cached, with no rebuild.
export function generateStaticParams() {
  return websiteConfig().locales.map(locale => ({ locale }))
}

export default async function LocaleLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params
  const config = websiteConfig()
  // The layout never throws for an unknown locale (it owns <html>); pages answer 404 through resolveLocale.
  const registered = (await getLocalization(config.namespace)).locales.find(item => item.code === locale)
  const exposed = (await exposedLocales()).locales.includes(locale) && registered
  return (
    <html lang={exposed ? locale : 'und'} dir={exposed ? registered.direction : 'ltr'}>
      <body>
        {exposed && <LocaleNavigation current={locale} />}
        <main>{children}</main>
      </body>
    </html>
  )
}

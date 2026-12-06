import { notFound, redirect } from 'next/navigation'
import { defaultWebsiteLocale } from '@/cms/locales'

// `/` → `/<default website locale>`, resolved from application configuration and the CMS registry
// (cached), never hardcoded and never fetched from Proxy.
export default async function RootRedirectPage() {
  const locale = await defaultWebsiteLocale()
  if (!locale) notFound()
  redirect(`/${locale}`)
}

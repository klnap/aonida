import { notFound } from 'next/navigation'
import { websiteConfig } from '@/cms/config'
import { getSiteSettings } from '@/cms/data'
import { resolveLocale } from '@/cms/locales'
import { ArticleList } from '@/views/article-list'

export default async function HomePage({ params }: { params: Promise<{ locale: string }> }) {
  const resolved = await resolveLocale((await params).locale)
  if (!resolved) notFound()
  const settings = await getSiteSettings(websiteConfig().namespace)
  return (
    <>
      <h1>{settings?.siteName ?? 'Website'}</h1>
      <ArticleList locale={resolved.locale} />
    </>
  )
}

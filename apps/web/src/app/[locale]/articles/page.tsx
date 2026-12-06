import { notFound } from 'next/navigation'
import { getLocalization } from '@/cms/data'
import { websiteConfig } from '@/cms/config'
import { modelSupportsLocale, resolveLocale } from '@/cms/locales'
import { ArticleList } from '@/views/article-list'

export default async function ArticlesPage({ params }: { params: Promise<{ locale: string }> }) {
  const resolved = await resolveLocale((await params).locale)
  if (!resolved) notFound()
  // The model's own policy decides, not the global registry: no fallback to another language.
  if (!modelSupportsLocale(await getLocalization(websiteConfig().namespace), 'articles', resolved.locale)) notFound()
  return (
    <>
      <h1>Articles</h1>
      <ArticleList locale={resolved.locale} />
    </>
  )
}

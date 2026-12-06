import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { websiteConfig } from '@/cms/config'
import { getArticleBySlug, getArticleSlug, getLocalization } from '@/cms/data'
import { alternateLocales, modelSupportsLocale, resolveLocale } from '@/cms/locales'

type Props = { params: Promise<{ locale: string; slug: string }> }

// No generateStaticParams here: article slugs are runtime data, so each page is rendered on first request
// and then cached. A build-time slug list would otherwise become the only reachable set.
async function load({ params }: Props) {
  const { locale: raw, slug: rawSlug } = await params
  const resolved = await resolveLocale(raw)
  if (!resolved) return undefined
  const { namespace } = websiteConfig()
  if (!modelSupportsLocale(await getLocalization(namespace), 'articles', resolved.locale)) return undefined
  const slug = decodeURIComponent(rawSlug)
  const article = await getArticleBySlug(namespace, resolved.locale, slug)
  return article ? { locale: resolved.locale, article, slug } : undefined
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const found = await load(props)
  if (!found) return {}
  const { namespace } = websiteConfig()
  const localization = await getLocalization(namespace)
  // Alternates only for exposed website locales where this document has a published translation.
  const languages: Record<string, string> = {}
  for (const locale of await alternateLocales(localization, 'articles')) {
    const slug = locale === found.locale ? found.article.slug : await getArticleSlug(namespace, locale, found.article.id)
    if (slug) languages[locale] = `/${locale}/articles/${encodeURIComponent(slug)}`
  }
  return {
    title: found.article.seo?.metaTitle ?? found.article.title,
    description: found.article.excerpt ?? undefined,
    alternates: { canonical: `/${found.locale}/articles/${encodeURIComponent(found.article.slug ?? found.slug)}`, languages },
  }
}

async function Article(props: Props) {
  const found = await load(props)
  if (!found) notFound()
  const { article } = found
  return (
    <article>
      <h1>{article.title}</h1>
      {article.category?.name ? <p>{article.category.name}</p> : null}
      {article.excerpt ? <p><strong>{article.excerpt}</strong></p> : null}
      {article.content ? <p>{article.content}</p> : null}
    </article>
  )
}

export default function ArticlePage(props: Props) {
  return <Suspense fallback={<p>Loading…</p>}><Article {...props} /></Suspense>
}

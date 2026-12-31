import 'server-only'
import { cacheLife, cacheTag } from 'next/cache'
import { cache } from './cache'
import { cms, fetchLocalization, upstream } from './client'
import { canonical, parseLocaleList } from './config'

/*
 * Published content only: the Content API serves the published snapshot unless a verified draft grant is
 * supplied, and none is. Every function is a shared cache scope: arguments are plain serializable values
 * resolved by the caller (never params or headers), the namespace is part of the key, and a thrown
 * upstream failure is not cached.
 *
 * Tags: each function tags what it reads. Lookups tag the exact (model, locale, slug) so a cached "not
 * found" is invalidated when that slug appears. Results that expand related documents also carry the
 * related model's model-wide tag, a conservative dependency because the Content API gives no finer one.
 */

export async function getLocalization(ns: string) {
  'use cache'
  cacheLife('cmsLocalization')
  cacheTag(cache.tags.localization({ ns }))
  return fetchLocalization()
}

/**
 * Locales the website exposes, owned by the application and edited in the published site-settings singleton.
 * An unset or empty list falls back to the deployment configuration. Exposure is only half the story: a locale is
 * served when it is also registered in the CMS and supported by the model being rendered.
 */
export async function getWebsiteLocales(ns: string, fallback: readonly string[], fallbackDefault: string) {
  'use cache'
  cacheLife('cmsContent')
  cacheTag(cache.tags.modelLocale({ ns, model: 'site-settings', locale: 'shared' }))
  const settings = await upstream(() => cms().single({ model: 'site-settings', select: { websiteLocales: true, defaultWebsiteLocale: true } }))
  const locales = parseLocaleList(settings?.websiteLocales)
  if (!locales.length) return { locales: [...fallback], defaultLocale: fallbackDefault }
  let preferred: string | undefined
  try { preferred = settings?.defaultWebsiteLocale ? canonical(settings.defaultWebsiteLocale) : undefined } catch { preferred = undefined }
  return { locales, defaultLocale: preferred && locales.includes(preferred) ? preferred : locales[0]! }
}

export async function getSiteSettings(ns: string) {
  'use cache'
  cacheLife('cmsContent')
  cacheTag(cache.tags.modelLocale({ ns, model: 'site-settings', locale: 'shared' }))
  return upstream(() => cms().single({ model: 'site-settings', select: { siteName: true } }))
}

export async function listArticles(ns: string, locale: string, page: number) {
  'use cache'
  cacheLife('cmsContent')
  cacheTag(cache.tags.localization({ ns }), cache.tags.modelLocale({ ns, model: 'articles', locale }))
  return upstream(() => cms().find({
    model: 'articles', locale, draft: false, select: { id: true, title: true, slug: true, excerpt: true },
    sort: '-title', pagination: { mode: 'page', page, limit: 12 },
  }))
}

export async function getArticleBySlug(ns: string, locale: string, slug: string) {
  'use cache'
  cacheLife('cmsContent')
  cacheTag(cache.tags.localization({ ns }), cache.tags.slug({ ns, model: 'articles', locale, slug }), cache.tags.model({ ns, model: 'categories' }), cache.tags.model({ ns, model: 'articles' }))
  const article = await upstream(() => cms().findOne({
    model: 'articles', locale, draft: false, where: { slug: { equals: slug } },
    select: { id: true, title: true, slug: true, excerpt: true, content: true, illustration: true,
      category: { name: true, ancestors: { name: true } }, seo: { metaTitle: true } },
  }))
  // Tagged after the fetch: the identity is only known once the document is found.
  if (article) cacheTag(cache.tags.document({ ns, model: 'articles', id: article.id }))
  return article
}

/** Slug of the same document in another locale, or null when that translation is not published. */
export async function getArticleSlug(ns: string, locale: string, id: string) {
  'use cache'
  cacheLife('cmsContent')
  cacheTag(cache.tags.localization({ ns }), cache.tags.documentLocale({ ns, model: 'articles', id, locale }))
  const article = await upstream(() => cms().findById({ model: 'articles', id, locale, draft: false, select: { slug: true } }))
  return article?.slug ?? null
}

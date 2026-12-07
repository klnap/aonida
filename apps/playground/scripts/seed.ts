import { createRuntime } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../config.js'
import { seedMedia } from './seed-media.js'

const databaseUrl = process.env.DATABASE_URL ?? 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432/tbdcms'
assertLocalDemoDatabase(databaseUrl)
const runtime = await createRuntime({ ...config, database: postgres({ url: databaseUrl, maxConnections: 2 }) })

try {
  const category = await runtime.api.findOne({ model: 'categories', locale: 'pl', where: { code: { eq: 'studio-guides' } } })
  const categoryDocument = category ?? await runtime.api.create({ model: 'categories', locale: 'pl', data: { code: 'studio-guides', name: 'Poradniki' } })
  if (!await runtime.api.findById({ model: 'categories', id: categoryDocument.id, locale: 'en' })) {
    await runtime.api.createLocale({ model: 'categories', id: categoryDocument.id, locale: 'en', expectedVersion: requiredVersion(categoryDocument), data: { name: 'Guides' } })
  }

  for (let index = 1; index <= 12; index += 1) {
    const slug = `studio-article-${String(index).padStart(2, '0')}`
    let article = await runtime.api.findOne({ model: 'articles', locale: 'pl', where: { slug: { eq: slug } } })
    if (!article) {
      article = await runtime.api.create({
        model: 'articles',
        locale: 'pl',
        data: {
          title: articleTitle(index),
          slug,
          excerpt: `Krótkie wprowadzenie do tematu ${index}.`,
          content: `Treść demonstracyjna artykułu ${index}. Dane pochodzą z bazy PostgreSQL.`,
          richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: articleTitle(index) }] }, { type: 'paragraph', content: [{ type: 'text', text: `Semantyczna treść Rich Text artykułu ${index}.` }] }, { type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout dostarczony przez moduł example.' }] }] }] },
          featured: index % 3 === 0,
          externalId: `ARTICLE-${String(index).padStart(2, '0')}`,
          category: categoryDocument.id,
          relatedArticles: [],
          seo: { metaTitle: articleTitle(index), canonicalUrl: `/articles/${slug}` },
          links: [{ label: 'Dokumentacja', url: '/docs' }, { label: 'Strona główna', url: '/' }],
          layout: [{ type: 'hero', title: articleTitle(index), description: `Blok demonstracyjny ${index}.` }],
        },
      })
    }
    if (article.richContent == null) {
      article = await runtime.api.update({ model: 'articles', id: article.id, locale: 'pl', expectedVersion: requiredVersion(article), data: { richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: articleTitle(index) }] }, { type: 'paragraph', content: [{ type: 'text', text: `Semantyczna treść Rich Text artykułu ${index}.` }] }] } } })
    }
    if (index <= 8) {
      let english = await runtime.api.findById({ model: 'articles', id: article.id, locale: 'en' })
      if (!english) english = await runtime.api.createLocale({
        model: 'articles',
        id: article.id,
        locale: 'en',
        expectedVersion: requiredVersion(article),
        data: {
          title: `A practical guide ${index}`,
          slug: `studio-guide-${String(index).padStart(2, '0')}`,
          excerpt: `A short introduction to topic ${index}.`,
          content: `Demonstration content for article ${index}, stored in PostgreSQL.`,
          richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: `A practical guide ${index}` }] }, { type: 'paragraph', content: [{ type: 'text', text: `Structured Rich Text content for article ${index}.` }] }] },
          seo: { metaTitle: `A practical guide ${index}` },
          links: [{ label: 'Documentation', url: '/docs' }, { label: 'Home', url: '/' }],
          layout: [{ type: 'hero', title: `A practical guide ${index}`, description: `Demonstration block ${index}.` }],
        },
      })
      if (english.richContent == null) {
        await runtime.api.update({ model: 'articles', id: article.id, locale: 'en', expectedVersion: requiredVersion(english), data: { richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: `A practical guide ${index}` }] }, { type: 'paragraph', content: [{ type: 'text', text: `Structured Rich Text content for article ${index}.` }] }] } } })
      }
    }
  }

  const calloutSlug = 'studio-rich-text-callout'
  let calloutArticle = await runtime.api.findOne({ model: 'articles', locale: 'pl', where: { slug: { eq: calloutSlug } } })
  if (!calloutArticle) {
    calloutArticle = await runtime.api.create({ model: 'articles', locale: 'pl', data: {
      title: 'Rich Text module example',
      slug: calloutSlug,
      excerpt: 'A real module-provided Callout node in the Dashboard editor.',
      richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Structured editorial content' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'This document demonstrates native ProseMirror JSON and a module feature.' }] }, { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout node supplied by the example module.' }] }] }] },
    } })
  }
  if (!await runtime.api.findById({ model: 'articles', id: calloutArticle.id, locale: 'en' })) {
    await runtime.api.createLocale({ model: 'articles', id: calloutArticle.id, locale: 'en', expectedVersion: requiredVersion(calloutArticle), data: {
      title: 'Rich Text module example',
      slug: `${calloutSlug}-en`,
      excerpt: 'A real module-provided Callout node in the Dashboard editor.',
      richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Structured editorial content' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'This document demonstrates native ProseMirror JSON and a module feature.' }] }, { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout node supplied by the example module.' }] }] }] },
    } })
  }

  for (let index = 1; index <= 3; index += 1) {
    const path = `/studio-page-${index}`
    const page = await runtime.api.findOne({ model: 'pages', locale: 'pl', where: { path: { eq: path } } })
    const document = page ?? await runtime.api.create({ model: 'pages', locale: 'pl', data: { title: `Strona Dashboard ${index}`, path, body: `Treść strony demonstracyjnej ${index}.` } })
    if (index === 1 && !await runtime.api.findById({ model: 'pages', id: document.id, locale: 'en' })) await runtime.api.createLocale({ model: 'pages', id: document.id, locale: 'en', data: { title: `Dashboard Page ${index}`, path: `/studio-page-en-${index}`, body: `Demonstration page content ${index}.` } })
  }

  if (!await runtime.api.findOne({ model: 'example-records', where: { name: { eq: 'Example module record' } } })) {
    await runtime.api.create({ model: 'example-records', data: { name: 'Example module record' } })
  }

  const settings = await runtime.api.get({ model: 'site-settings' })
  await runtime.api.update({ model: 'site-settings', ...(settings?.version !== undefined ? { expectedVersion: settings.version } : {}), data: { siteName: settings?.siteName ?? 'Dashboard' } })

  await seedMedia(runtime)

  const articleCount = await runtime.api.count({ model: 'articles', locale: 'pl' })
  const englishCount = await runtime.api.count({ model: 'articles', locale: 'en' })
  console.log(`Seed complete: ${articleCount} Polish articles, ${englishCount} English articles, 1 category, 3 pages, singleton settings and example module data.`)
} finally {
  await runtime.close()
}

function articleTitle(index: number): string {
  const subjects = ['Modelowanie treści', 'Lokalizacja dokumentów', 'Moduły CMS', 'Projektowanie schematów', 'Praca z relacjami', 'Bloki i sekcje']
  return `${subjects[(index - 1) % subjects.length]} — część ${index}`
}

function requiredVersion(document: { readonly version?: number }): number {
  if (document.version === undefined) throw new Error('Publishing-enabled demo documents must expose their concurrency version.')
  return document.version
}

function assertLocalDemoDatabase(value: string): void {
  const url = new URL(value)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port !== '55432' || url.pathname !== '/tbdcms') {
    throw new Error('The idempotent Dashboard seed only runs against the local tbdcms database bound to loopback. Set DATABASE_URL to postgres://...@127.0.0.1:55432/tbdcms.')
  }
}

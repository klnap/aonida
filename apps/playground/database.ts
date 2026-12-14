import { createAppServices } from 'aonida/internal'
import { postgres } from 'aonida/database/postgres'
import type { AppDefinition } from 'aonida/internal'
import { config } from './config.js'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('Set DATABASE_URL to an isolated local PostgreSQL database after running bun run db:migrate.')

const runtime = await createAppServices({ ...config, database: postgres({ url: databaseUrl }) } satisfies AppDefinition)
const suffix = Date.now().toString(36)

try {
  const { category, article } = await runtime.api.transaction(async tx => {
    const category = await tx.create({
      model: 'categories',
      locale: 'pl',
      data: { identifier: `tech-${suffix}`, name: 'Technologia' },
    })
    const article = await tx.create({
      model: 'articles',
      locale: 'pl',
      data: {
        title: 'Pierwszy artykuł o treści',
        slug: `pierwszy-artykul-${suffix}`,
        excerpt: 'Przykładowy opis',
        content: 'Treść robocza po polsku',
        richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Historia firmy' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Tworzymy przemyślane produkty cyfrowe.' }] }, { type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'To rozszerzenie pochodzi z modułu example.' }] }] }] },
        featured: true,
        category: category.id,
        relatedArticles: [],
        seo: { metaTitle: 'Artykuł o treści', canonicalUrl: `/articles/${suffix}` },
        links: [{ label: 'Strona główna', url: '/' }],
        layout: [{ type: 'hero', title: 'Witamy', description: 'Blok demonstracyjny' }],
      },
    })
    return { category, article }
  })

  const english = await runtime.api.createLocale({
    model: 'articles',
    id: article.id,
    locale: 'en',
    data: {
      title: 'First article about content',
      slug: `first-article-${suffix}`,
      excerpt: 'Example excerpt',
      content: 'Working English content',
      richContent: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Our story' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'We create thoughtful digital experiences.' }] }] },
      seo: { metaTitle: 'Article about content' },
      links: [{ label: 'Homepage', url: '/' }],
      layout: [{ type: 'hero', title: 'Welcome', description: 'Example block' }],
    },
  })

  const page = await runtime.api.create({
    model: 'pages',
    data: { title: 'Playground page', path: `/playground/${suffix}`, body: 'Created using the Local API.' },
  })

  const filtered = await runtime.api.find({
    model: 'articles',
    locale: 'pl',
    where: {
      and: [
        { featured: { eq: true } },
        { title: { contains: 'treści' } },
      ],
    },
    sort: ['-createdAt'],
    page: 1,
    limit: 10,
  })
  const first = await runtime.api.findOne({ model: 'articles', locale: 'pl', where: { slug: { eq: `pierwszy-artykul-${suffix}` } } })
  const byId = await runtime.api.findById({ model: 'articles', id: article.id, locale: 'en' })
  const beforeUpdate = {
    localizedTitle: english.title,
    sharedFeatured: english.featured,
    parentId: english.id,
    localeId: english.localeId,
  }

  await runtime.api.update({ model: 'articles', id: article.id, locale: 'en', data: { title: 'Updated article about content', featured: false } })
  const polishAfterUpdate = await runtime.api.findById({ model: 'articles', id: article.id, locale: 'pl' })
  const englishAfterUpdate = await runtime.api.findById({ model: 'articles', id: article.id, locale: 'en' })
  const articleCount = await runtime.api.count({ model: 'articles', locale: 'pl' })

  const settingsBefore = await runtime.api.get({ model: 'site-settings' })
  const settings = await runtime.api.update({ model: 'site-settings', data: { siteName: `Dashboard ${suffix}` } })
  const settingsAfter = await runtime.api.get({ model: 'site-settings' })

  console.log(JSON.stringify({
    created: { category, article, english, page },
    query: { docs: filtered.docs, totalDocs: filtered.totalDocs, page: filtered.page, limit: filtered.limit, totalPages: filtered.totalPages, first, byId },
    update: { before: beforeUpdate, polish: polishAfterUpdate, english: englishAfterUpdate, articleCount },
    singleton: { before: settingsBefore, updated: settings, after: settingsAfter },
  }, null, 2))

  const removedLocale = await runtime.api.deleteLocale({ model: 'articles', id: article.id, locale: 'en' })
  const removedPage = await runtime.api.delete({ model: 'pages', id: page.id })
  const removedArticle = await runtime.api.delete({ model: 'articles', id: article.id })
  const removedCategory = await runtime.api.delete({ model: 'categories', id: category.id })
  if (settings.id) await runtime.api.delete({ model: 'site-settings', id: settings.id })
  console.log(JSON.stringify({ cleanup: { removedLocale, removedPage, removedArticle, removedCategory } }, null, 2))
} finally {
  await runtime.close()
}

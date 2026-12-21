import { Model } from 'aonida'
import { array, blocks, boolean, group, link, media, reference, richText, text, textarea } from 'aonida/fields'
import { Hero } from '@aonida/example-module'

export const Articles = Model.collection({
  name: 'articles',
  allowExtensions: ['example'],
  content: { public: true },
  labels: { singular: 'Article', plural: 'Articles' },
  lifecycle: { drafts: true, revisions: true },
  dashboard: {
    tabs: [
      { id: 'story', label: 'Story', fields: ['title', 'slug', 'excerpt', 'content', 'richContent', 'layout'] },
      { id: 'details', label: 'Details', fields: ['illustration', 'featured', 'externalId', 'category', 'relatedArticles', 'seo', 'links'] },
    ],
    columns: [
      { field: 'title', visible: true, width: 'wide' },
      { field: 'illustration', label: 'Illustration', visible: true, width: 'compact' },
      { field: 'slug', visible: true },
      { field: 'featured', label: 'Featured', visible: false, width: 'compact' },
    ],
  },
  search: { fields: {
    title: 'high', slug: 'high', excerpt: 'medium', content: 'low', richContent: 'low',
    'seo.metaTitle': 'medium', 'links.label': 'low', 'layout.hero.title': 'medium',
  } },
  fields: {
    title: text({
      required: true,
      dashboard: { order: 10, section: { id: 'story', label: 'Story' } },
      content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true },
    }),
    slug: text({ unique: true, dashboard: { order: 20, section: { id: 'story', label: 'Story' } }, content: { public: true, filter: ['equals'], sort: true, search: true } }),
    excerpt: textarea({ dashboard: { order: 30, section: { id: 'body', label: 'Body' } }, content: { public: true, search: true } }),
    content: textarea({ dashboard: { order: 40, section: { id: 'body', label: 'Body' } }, content: { public: true, search: true } }),
    richContent: richText({
      label: 'Rich content',
      description: 'Structured article content with headings, lists, tables and module callouts.',
      dashboard: { order: 50, section: { id: 'body', label: 'Body' } },
      editor: { features: ['example.callout', 'media'] },
      content: { public: true },
    }),
    illustration: media({ to: 'assets' }),
    featured: boolean({ localized: false, defaultValue: false }),
    externalId: text({ localized: false }),
    category: reference('categories', { localized: false, content: { public: true } }),
    relatedArticles: reference('articles', { many: true, localized: false, content: { public: true } }),
    seo: group({
      content: { public: true },
      fields: {
        metaTitle: text({ content: { public: true } }),
        canonicalUrl: text({ localized: false, trackChanges: false }),
      },
    }),
    links: array({
      content: { public: true },
      fields: {
        label: text({ content: { public: true } }),
        url: link({ content: { public: true } }),
      },
    }),
    layout: blocks({ blocks: [Hero.id] }),
  },
})

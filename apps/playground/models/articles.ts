import { Model } from 'aonida'
import { array, blocks, boolean, group, link, media, reference, richText, text, textarea } from 'aonida/fields'
import { Hero } from '@aonida/example-module'

export const Articles = Model({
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
  schema: {
    title: text({
      required: true,
      dashboard: { order: 10, section: { id: 'story', label: 'Story' } },
      content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true },
    }),
    slug: text({ required: false, unique: true, dashboard: { order: 20, section: { id: 'story', label: 'Story' } }, content: { public: true, filter: ['equals'], sort: true, search: true } }),
    excerpt: textarea({ required: false, dashboard: { order: 30, section: { id: 'body', label: 'Body' } }, content: { public: true, search: true } }),
    content: textarea({ required: false, dashboard: { order: 40, section: { id: 'body', label: 'Body' } }, content: { public: true, search: true } }),
    richContent: richText({
      required: false,
      label: 'Rich content',
      description: 'Structured article content with headings, lists, tables and module callouts.',
      dashboard: { order: 50, section: { id: 'body', label: 'Body' } },
      editor: { features: ['example.callout', 'media'] },
      content: { public: true },
    }),
    illustration: media({ required: false, to: 'assets' }),
    featured: boolean({ required: false, localized: false, defaultValue: false }),
    externalId: text({ required: false, localized: false }),
    category: reference('categories', { required: false, localized: false, content: { public: true } }),
    relatedArticles: reference('articles', { required: false, many: true, localized: false, content: { public: true } }),
    seo: group({
      required: false,
      content: { public: true },
      fields: {
        metaTitle: text({ required: false, content: { public: true } }),
        canonicalUrl: text({ required: false, localized: false, trackChanges: false }),
      },
    }),
    links: array({
      required: false,
      content: { public: true },
      fields: {
        label: text({ required: false, content: { public: true } }),
        url: link({ required: false, content: { public: true } }),
      },
    }),
    layout: blocks({ required: false, blocks: [Hero.id] }),
  },
})

import type { Collection } from '@aonida/cms'
import { Hero } from '@aonida/example-module'

export const Articles: Collection = {
  id: 'articles',
  content: { public: true },
  labels: { singular: 'Article', plural: 'Articles' },
  publishing: true,
  admin: {
    tabs: [
      { id: 'story', label: 'Story', fields: ['title', 'slug', 'excerpt', 'content', 'richContent', 'layout'] },
      { id: 'details', label: 'Details', fields: ['illustration', 'featured', 'externalId', 'category', 'relatedArticles', 'seo', 'links'] },
    ],
    columns: [
      { field: 'title', visible: true, width: 'wide', thumbnail: 'illustration' },
      { field: 'slug', visible: true },
      { field: 'illustration', label: 'Illustration', visible: false, width: 'compact' },
      { field: 'featured', label: 'Featured', visible: false, width: 'compact' },
    ],
  },
  search: { fields: {
    title: 'high', slug: 'high', excerpt: 'medium', content: 'low', richContent: 'low',
    'seo.metaTitle': 'medium', 'links.label': 'low', 'layout.hero.title': 'medium',
  } },
  fields: [
    { name: 'title', type: 'text', required: true, admin: { order: 10, section: { id: 'story', label: 'Story' } }, content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } },
    { name: 'slug', type: 'text', unique: true, admin: { order: 20, section: { id: 'story', label: 'Story' } }, content: { public: true, filter: ['equals'], sort: true, search: true } },
    { name: 'excerpt', type: 'textarea', admin: { order: 30, section: { id: 'body', label: 'Body' } }, content: { public: true, search: true } },
    { name: 'content', type: 'textarea', admin: { order: 40, section: { id: 'body', label: 'Body' } }, content: { public: true, search: true } },
    { name: 'richContent', type: 'richText', label: 'Rich content', description: 'Structured article content with headings, lists, tables and module callouts.', admin: { order: 50, section: { id: 'body', label: 'Body' } }, editor: { features: ['example.callout', 'media'] }, content: { public: true } },
    { name: 'illustration', type: 'assetUsage', relationTo: 'assets' },
    { name: 'featured', type: 'checkbox', localized: false, defaultValue: false },
    { name: 'externalId', type: 'text', localized: false },
    { name: 'category', type: 'relationship', relationTo: 'categories', localized: false, content: { public: true } },
    { name: 'relatedArticles', type: 'relationship', relationTo: 'articles', hasMany: true, localized: false, content: { public: true } },
    {
      name: 'seo',
      type: 'group',
      content: { public: true },
      fields: [
        { name: 'metaTitle', type: 'text', content: { public: true } },
        { name: 'canonicalUrl', type: 'text', localized: false, trackChanges: false },
      ],
    },
    { name: 'links', type: 'array', content: { public: true }, fields: [
      { name: 'label', type: 'text', content: { public: true } },
      { name: 'url', type: 'link', content: { public: true } },
    ] },
    { name: 'layout', type: 'blocks', blocks: [Hero] },
  ],
}

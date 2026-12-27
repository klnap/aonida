import rules from './articles.rules.js'
import { Model } from 'aonida'
import { withRules, array, blocks, boolean, group, link, media, relationship, richText, text, textarea, slug, select, datetime } from 'aonida/fields'
import { Hero } from '@aonida/example-module'

export const schema = {
  title: text({
    content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true },
  }),
  heading: text(),
  type: select({ default: 'news', options: ['news', 'event'] }),
  eventDate: datetime().optional(),
  format: select({

    optionsFrom: { field: 'type', choices: {
      news: [{ value: 'brief', label: 'Brief' }, { value: 'report', label: 'Report' }],
      event: [{ value: 'online', label: 'Online' }, { value: 'onsite', label: 'In person' }],
    } },
  }).optional(),
  slug: slug({ computed: { resolve: ({ data }) => data.title, override: true }, unique: true, content: { public: true, filter: ['equals'], sort: true, search: true } }),
  excerpt: textarea({ content: { public: true, search: true } }).optional(),
  content: textarea({ content: { public: true, search: true } }).optional(),
  richContent: richText({
    label: 'Rich content',
    description: 'Structured article content with headings, lists, tables and module callouts.',
    editor: { features: ['example.callout', 'media'] },
    content: { public: true },
  }).optional(),
  illustration: media({ to: 'assets' }).optional(),
  featured: boolean({ localized: false, default: false }),
  externalId: text({ localized: false }).optional(),
  category: relationship({ model: 'categories', localized: false, content: { public: true } }).optional(),
  relatedArticles: relationship({ model: 'articles', multiple: true, localized: false, content: { public: true } }).optional(),
  seo: group({
    content: { public: true },
    schema: {
      metaTitle: text({ content: { public: true } }).optional(),
      canonicalUrl: text({ localized: false, trackChanges: false }).optional(),
    },
  }).optional(),
  links: array({
    content: { public: true },
    schema: {
      label: text({ content: { public: true } }),
      url: link({ content: { public: true } }),
    },
  }).optional(),
  layout: blocks({ blocks: [Hero.id] }).optional(),
} as const

export const Articles = Model({
  name: 'articles',
  localization: 'document',
  useAsTitle: 'title',
  allowExtensions: ['example'],
  content: { public: true },
  labels: { singular: 'Article', plural: 'Articles' },
  lifecycle: { drafts: { autosave: { debounce: 800, maxWait: 5000 } }, revisions: true },
  dashboard: {
    tabs: [
      { id: 'story', label: 'Story', fields: ['title', 'excerpt', 'content', 'richContent', 'layout'] },
      { id: 'details', label: 'Details', fields: ['heading', 'type', 'eventDate', 'format', 'featured', 'externalId', 'seo', 'links', 'relatedArticles'] },
    ],
    layout: { primary: [], aside: ['slug', 'category'] },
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
  schema: withRules(schema, rules),
  validate: ({ schema }) => schema.refine(data => data.type !== 'event' || !!data.eventDate, {
    path: ['eventDate'], error: 'Choose a date for the event.',
  }),
})

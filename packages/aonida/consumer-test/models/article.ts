import { Model } from 'aonida'
import { boolean, integer, relationship, slug, text, textarea } from 'aonida/fields'

export default Model({
  name: 'articles',
  localization: true,
  lifecycle: {
    drafts: { autosave: { debounce: 1200, maxWait: 5000 } },
    revisions: { max: 100 },
    actions: { delete: false },
  },
  schema: {
    title: text().trim().min(3).max(200),
    slug: slug({ computed: ({ data }) => data.title, unique: true }),
    summary: textarea().max(500).optional(),
    category: text({ index: true }),
    featured: boolean({ default: false, localized: false }),
    priority: integer({ default: 0, localized: false }),
    authors: relationship({
      model: 'reviewers', multiple: true, localized: false,
      validate: ({ schema }) => schema.min(1).max(5),
    }),
  },
  indexes: [{ on: ['featured', 'priority'] }],
})

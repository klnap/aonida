import { Model } from 'aonida'
import { identifier, text } from 'aonida/fields'

export const Categories = Model({
  name: 'categories',
  content: { public: true },
  labels: { singular: 'Category', plural: 'Categories' },
  lifecycle: { drafts: true, revisions: true },
  localization: 'field',
  hierarchy: true,
  path: { mode: 'path' },
  schema: {
    identifier: identifier({ label: 'Identifier', from: 'name', previousName: 'code', content: { public: true, filter: ['equals'], sort: true } }),
    name: text({ required: false, localized: true, content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } }),
    slug: text({ required: false, localized: true, content: { public: true, filter: ['equals'] } }),
  },
})

import { Model } from 'aonida'
import { text, textarea } from 'aonida/fields'

export const Pages = Model({
  name: 'pages',
  localization: 'document',
  content: { public: true },
  labels: { singular: 'Page', plural: 'Pages' },
  search: { fields: { title: 'high', path: 'high', body: 'low' } },
  schema: {
    title: text({ content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } }),
    path: text({ unique: true, content: { public: true, filter: ['equals'], sort: true, search: true } }),
    body: textarea({ content: { public: true, search: true } }).optional(),
  },
})

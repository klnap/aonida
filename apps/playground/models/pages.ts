import { defineModel, text, textarea } from 'aonida'

export const Pages = defineModel({
  name: 'pages',
  content: { public: true },
  labels: { singular: 'Page', plural: 'Pages' },
  search: { fields: { title: 'high', path: 'high', body: 'low' } },
  fields: {
    title: text({ required: true, content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } }),
    path: text({ unique: true, content: { public: true, filter: ['equals'], sort: true, search: true } }),
    body: textarea({ content: { public: true, search: true } }),
  },
})

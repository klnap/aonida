import type { Collection } from '@aonida/cms'

export const Pages: Collection = {
  id: 'pages',
  content: { public: true },
  labels: { singular: 'Page', plural: 'Pages' },
  search: { fields: { title: 'high', path: 'high', body: 'low' } },
  fields: [
    { name: 'title', type: 'text', required: true, content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } },
    { name: 'path', type: 'text', unique: true, content: { public: true, filter: ['equals'], sort: true, search: true } },
    { name: 'body', type: 'textarea', content: { public: true, search: true } },
  ],
}

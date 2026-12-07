import type { Collection } from '@aonida/cms'

export const articles = {
  id: 'articles',
  labels: { singular: 'Article', plural: 'Articles' },
  publishing: true,
  content: { public: true },
  fields: [
    { type: 'text', name: 'title', required: true, content: { public: true } },
    { type: 'textarea', name: 'summary', content: { public: true } },
  ],
} satisfies Collection

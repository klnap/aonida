import type { Collection } from '@aonida/cms'

export const pages = {
  id: 'pages',
  labels: { singular: 'Page', plural: 'Pages' },
  publishing: true,
  content: { public: true },
  fields: [
    { type: 'text', name: 'title', required: true, content: { public: true } },
    { type: 'richText', name: 'body', content: { public: true } },
  ],
} satisfies Collection

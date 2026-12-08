import type { Collection } from '@aonida/cms'

export const Categories: Collection = {
  id: 'categories',
  content: { public: true },
  labels: { singular: 'Category', plural: 'Categories' },
  publishing: true,
  localization: 'field',
  hierarchy: true,
  path: { mode: 'path' },
  fields: [
    { name: 'code', type: 'text', content: { public: true, filter: ['equals'], sort: true } },
    { name: 'name', type: 'text', localized: true, content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } },
    { name: 'slug', type: 'text', localized: true, content: { public: true, filter: ['equals'] } },
  ],
}

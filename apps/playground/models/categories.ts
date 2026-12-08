import { identifier } from '@aonida/cms'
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
    identifier({ from: 'name', previousName: 'code', content: { public: true, filter: ['equals'], sort: true } }),
    { name: 'name', type: 'text', localized: true, content: { public: true, filter: ['equals', 'contains', 'startsWith'], sort: true, search: true } },
    { name: 'slug', type: 'text', localized: true, content: { public: true, filter: ['equals'] } },
  ],
}

import { identifier } from '@aonida/cms'
import type { Collection } from '@aonida/cms'

export const Products: Collection = {
  id: 'products',
  labels: { singular: 'Product', plural: 'Products' },
  publishing: true,
  localization: 'field',
  path: { mode: 'slug' },
  content: { public: true },
  admin: {
    columns: [
      { field: 'title', visible: true, width: 'wide' },
      { field: 'price', visible: true },
      { field: 'identifier', visible: true },
      { field: 'slug', visible: true },
    ],
  },
  fields: [
    identifier({ from: 'title', previousName: 'code', content: { public: true, filter: ['equals'], sort: true } }),
    { name: 'title', type: 'text', localized: true, required: true, content: { public: true, filter: ['equals', 'contains'], search: true, sort: true } },
    { name: 'slug', type: 'text', localized: true, required: true, unique: true, content: { public: true, filter: ['equals'] } },
    { name: 'price', type: 'number', localized: false, required: true, min: 0, content: { public: true, filter: ['equals', 'gte', 'lte'], sort: true } },
    {
      name: 'images', type: 'array', localized: false, content: { public: true },
      fields: [
        { name: 'image', type: 'assetUsage', relationTo: 'assets', localized: false, content: { public: true, media: ['alt', 'url', 'width', 'height'] } },
      ],
    },
    {
      name: 'categories', type: 'relationship', relationTo: 'categories', localized: false, hasMany: true,
      inverse: 'products', assignment: 'non-overlapping', content: { public: true },
    },
  ],
}

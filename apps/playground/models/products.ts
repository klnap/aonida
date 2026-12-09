import { identifier, table } from '@aonida/cms'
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
    table({
      name: 'sizeChart', localized: true, label: 'Size chart', content: { public: true },
      columns: [
        { name: 'size', type: 'text', required: true, label: 'Size' },
        { name: 'width', type: 'number', min: 0, label: 'Width (cm)' },
        { name: 'length', type: 'number', min: 0, defaultValue: 60, label: 'Length (cm)' },
      ],
      maxRows: 100,
    }),
    table({
      name: 'materialComposition', label: 'Material composition', content: { public: true },
      columns: [
        { name: 'material', type: 'text', required: true, label: 'Material' },
        { name: 'percentage', type: 'number', min: 0, max: 100, label: 'Percentage' },
        { name: 'origin', type: 'text', defaultValue: 'Unknown', label: 'Origin' },
      ],
      maxRows: 100,
    }),
    table({
      name: 'specifications', label: 'Specifications', content: { public: true },
      allowedColumnTypes: ['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link'],
      maxColumns: 12,
      maxRows: 100,
    }),
    {
      name: 'tableGroup', type: 'group', localized: false, content: { public: true },
      fields: [table({ name: 'contents', label: 'Group table', content: { public: true },
        columns: [{ name: 'label', type: 'text', label: 'Label' }, { name: 'quantity', type: 'number', min: 0, label: 'Quantity' }] })],
    },
    {
      name: 'tableRows', type: 'array', localized: true, content: { public: true },
      fields: [
        { name: 'label', type: 'text', localized: true, content: { public: true } },
        table({ name: 'contents', label: 'Array item table', content: { public: true },
          columns: [{ name: 'label', type: 'text', label: 'Label' }, { name: 'quantity', type: 'number', min: 0, label: 'Quantity' }] }),
      ],
    },
    {
      name: 'tableBlocks', type: 'blocks', localized: true, content: { public: true },
      blocks: [{ id: 'table-content', label: 'Table content', fields: [table({ name: 'contents', label: 'Block table', content: { public: true },
        allowedColumnTypes: ['text', 'number'], maxColumns: 4, maxRows: 10 })] }],
    },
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

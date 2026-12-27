import { Model } from 'aonida'
import { array, blocks, group, identifier, media, number, relationship, table, text } from 'aonida/fields'

export const Products = Model({
  name: 'products',
  labels: { singular: 'Product', plural: 'Products' },
  lifecycle: { drafts: true, revisions: true },
  localization: 'field',
  path: { mode: 'slug' },
  content: { public: true },
  dashboard: {
    columns: [
      { field: 'title', visible: true, width: 'wide' },
      { field: 'price', visible: true },
      { field: 'identifier', visible: true },
      { field: 'slug', visible: true },
    ],
  },
  schema: {
    identifier: identifier({ label: 'Identifier', from: 'title', previousName: 'code', content: { public: true, filter: ['equals'], sort: true } }),
    title: text({ localized: true, content: { public: true, filter: ['equals', 'contains'], search: true, sort: true } }),
    slug: text({ localized: true, unique: true, content: { public: true, filter: ['equals'] } }),
    price: number({ localized: false, content: { public: true, filter: ['equals', 'gte', 'lte'], sort: true } }).min(0),
    sizeChart: table({
      localized: true,
      label: 'Size chart',
      content: { public: true },
      columns: [
        { name: 'size', type: 'text', label: 'Size' },
        { name: 'width', type: 'number', min: 0, label: 'Width (cm)' },
        { name: 'length', type: 'number', min: 0, defaultValue: 60, label: 'Length (cm)' },
      ],
      maxRows: 100,
    }).optional(),
    materialComposition: table({
      label: 'Material composition',
      content: { public: true },
      columns: [
        { name: 'material', type: 'text', label: 'Material' },
        { name: 'percentage', type: 'number', min: 0, max: 100, label: 'Percentage' },
        { name: 'origin', type: 'text', defaultValue: 'Unknown', label: 'Origin' },
      ],
      maxRows: 100,
    }).optional(),
    specifications: table({
      label: 'Specifications',
      content: { public: true },
      allowedColumnTypes: ['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link'],
      maxColumns: 12,
      maxRows: 100,
    }).optional(),
    tableGroup: group({
      localized: false,
      content: { public: true },
      schema: {
        contents: table({
          label: 'Group table',
          content: { public: true },
          columns: [
            { name: 'label', type: 'text', label: 'Label' },
            { name: 'quantity', type: 'number', min: 0, label: 'Quantity' },
          ],
        }),
      },
    }).optional(),
    tableRows: array({
      localized: true,
      content: { public: true },
      schema: {
        label: text({ localized: true, content: { public: true } }),
        contents: table({
          label: 'Array item table',
          content: { public: true },
          columns: [
            { name: 'label', type: 'text', label: 'Label' },
            { name: 'quantity', type: 'number', min: 0, label: 'Quantity' },
          ],
        }),
      },
    }).optional(),
    tableBlocks: blocks({
      localized: true,
      content: { public: true },
      blocks: [{
        id: 'table-content',
        label: 'Table content',
        fields: {
          contents: table({ label: 'Block table', content: { public: true }, allowedColumnTypes: ['text', 'number'], maxColumns: 4, maxRows: 10 }),
        },
      }],
    }).optional(),
    images: array({
      localized: false,
      content: { public: true },
      schema: {
        image: media({ to: 'assets', localized: false, content: { public: true, media: ['alt', 'url', 'width', 'height'] } }),
      },
    }).optional(),
    categories: relationship({ model: 'categories', multiple: true, localized: false, content: { public: true }, inverse: 'products', assignment: 'non-overlapping' }).optional(),
  },
})

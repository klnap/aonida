import { Model } from 'aonida'
import { array, blocks, group, identifier, media, number, reference, table, text } from 'aonida/fields'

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
    title: text({ localized: true, required: true, content: { public: true, filter: ['equals', 'contains'], search: true, sort: true } }),
    slug: text({ localized: true, required: true, unique: true, content: { public: true, filter: ['equals'] } }),
    price: number({ localized: false, required: true, min: 0, content: { public: true, filter: ['equals', 'gte', 'lte'], sort: true } }),
    sizeChart: table({
      required: false,
      localized: true,
      label: 'Size chart',
      content: { public: true },
      columns: [
        { name: 'size', type: 'text', required: true, label: 'Size' },
        { name: 'width', type: 'number', min: 0, label: 'Width (cm)' },
        { name: 'length', type: 'number', min: 0, defaultValue: 60, label: 'Length (cm)' },
      ],
      maxRows: 100,
    }),
    materialComposition: table({
      required: false,
      label: 'Material composition',
      content: { public: true },
      columns: [
        { name: 'material', type: 'text', required: true, label: 'Material' },
        { name: 'percentage', type: 'number', min: 0, max: 100, label: 'Percentage' },
        { name: 'origin', type: 'text', defaultValue: 'Unknown', label: 'Origin' },
      ],
      maxRows: 100,
    }),
    specifications: table({
      required: false,
      label: 'Specifications',
      content: { public: true },
      allowedColumnTypes: ['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link'],
      maxColumns: 12,
      maxRows: 100,
    }),
    tableGroup: group({
      required: false,
      localized: false,
      content: { public: true },
      fields: {
        contents: table({
          required: false,
          label: 'Group table',
          content: { public: true },
          columns: [
            { name: 'label', type: 'text', label: 'Label' },
            { name: 'quantity', type: 'number', min: 0, label: 'Quantity' },
          ],
        }),
      },
    }),
    tableRows: array({
      required: false,
      localized: true,
      content: { public: true },
      fields: {
        label: text({ required: false, localized: true, content: { public: true } }),
        contents: table({
          required: false,
          label: 'Array item table',
          content: { public: true },
          columns: [
            { name: 'label', type: 'text', label: 'Label' },
            { name: 'quantity', type: 'number', min: 0, label: 'Quantity' },
          ],
        }),
      },
    }),
    tableBlocks: blocks({
      required: false,
      localized: true,
      content: { public: true },
      blocks: [{
        id: 'table-content',
        label: 'Table content',
        fields: {
          contents: table({ required: false, label: 'Block table', content: { public: true }, allowedColumnTypes: ['text', 'number'], maxColumns: 4, maxRows: 10 }),
        },
      }],
    }),
    images: array({
      required: false,
      localized: false,
      content: { public: true },
      fields: {
        image: media({ required: false, to: 'assets', localized: false, content: { public: true, media: ['alt', 'url', 'width', 'height'] } }),
      },
    }),
    categories: reference('categories', { required: false, many: true, localized: false, content: { public: true }, inverse: 'products', assignment: 'non-overlapping' }),
  },
})

import type { Collection } from '@aonida/cms'

export const Assets: Collection = {
  id: 'assets',
  labels: { singular: 'Asset', plural: 'Assets' },
  localization: 'none',
  upload: true,
  search: { fields: ['name', 'alt'] },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'alt', type: 'text', label: 'Alternative text' },
    { name: 'framing', type: 'mediaFraming', label: 'Default framing', defaultValue: {} },
    { name: 'poster', type: 'relationship', relationTo: 'assets', label: 'Video poster' },
    { name: 'posterFraming', type: 'mediaFraming', label: 'Poster framing', defaultValue: {} },
  ],
}

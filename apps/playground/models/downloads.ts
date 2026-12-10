import type { Collection } from 'aonida'

export const Downloads: Collection = {
  id: 'downloads',
  labels: { singular: 'Download', plural: 'Downloads' },
  localization: 'none',
  upload: { mimeTypes: ['audio/*', 'application/pdf'] },
  fields: [{ name: 'name', type: 'text', required: true }],
}

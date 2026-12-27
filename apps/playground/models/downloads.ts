import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const Downloads = Model({
  name: 'downloads',
  labels: { singular: 'Download', plural: 'Downloads' },
  localization: 'none',
  upload: { mimeTypes: ['audio/*', 'application/pdf'] },
  schema: {
    name: text({ required: true }),
  },
})

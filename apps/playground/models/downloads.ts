import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const Downloads = Model.collection({
  name: 'downloads',
  labels: { singular: 'Download', plural: 'Downloads' },
  localization: 'none',
  upload: { mimeTypes: ['audio/*', 'application/pdf'] },
  fields: {
    name: text({ required: true }),
  },
})

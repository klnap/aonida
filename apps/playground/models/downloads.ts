import { defineModel, text } from 'aonida'

export const Downloads = defineModel({
  name: 'downloads',
  labels: { singular: 'Download', plural: 'Downloads' },
  localization: 'none',
  upload: { mimeTypes: ['audio/*', 'application/pdf'] },
  fields: {
    name: text({ required: true }),
  },
})

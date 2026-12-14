import { defineModel, mediaFraming, reference, text } from 'aonida'

export const Assets = defineModel({
  name: 'assets',
  labels: { singular: 'Asset', plural: 'Assets' },
  localization: 'none',
  upload: true,
  search: { fields: ['name', 'alt'] },
  fields: {
    name: text({ required: true }),
    alt: text({ label: 'Alternative text' }),
    framing: mediaFraming({ label: 'Default framing', defaultValue: {} }),
    poster: reference({ to: 'assets', label: 'Video poster' }),
    posterFraming: mediaFraming({ label: 'Poster framing', defaultValue: {} }),
  },
})

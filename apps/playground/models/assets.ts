import { Model } from 'aonida'
import { mediaFraming, reference, text } from 'aonida/fields'

export const Assets = Model({
  name: 'assets',
  labels: { singular: 'Asset', plural: 'Assets' },
  localization: 'none',
  upload: true,
  search: { fields: ['name', 'alt'] },
  schema: {
    name: text({ required: true }),
    alt: text({ required: false, label: 'Alternative text' }),
    framing: mediaFraming({ required: false, label: 'Default framing', defaultValue: {} }),
    poster: reference('assets', { required: false, label: 'Video poster' }),
    posterFraming: mediaFraming({ required: false, label: 'Poster framing', defaultValue: {} }),
  },
})

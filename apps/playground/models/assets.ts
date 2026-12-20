import { Model } from 'aonida'
import { mediaFraming, reference, text } from 'aonida/fields'

export const Assets = Model.collection({
  name: 'assets',
  labels: { singular: 'Asset', plural: 'Assets' },
  localization: 'none',
  upload: true,
  search: { fields: ['name', 'alt'] },
  fields: {
    name: text({ required: true }),
    alt: text({ label: 'Alternative text' }),
    framing: mediaFraming({ label: 'Default framing', defaultValue: {} }),
    poster: reference('assets', { label: 'Video poster' }),
    posterFraming: mediaFraming({ label: 'Poster framing', defaultValue: {} }),
  },
})

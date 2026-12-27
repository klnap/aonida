import { Model } from 'aonida'
import { mediaFraming, relationship, text } from 'aonida/fields'

export const Assets = Model({
  name: 'assets',
  labels: { singular: 'Asset', plural: 'Assets' },
  localization: 'none',
  upload: true,
  search: { fields: ['name', 'alt'] },
  schema: {
    name: text(),
    alt: text({ label: 'Alternative text' }).optional(),
    framing: mediaFraming({ label: 'Default framing', default: {} }),
    poster: relationship({ model: 'assets', label: 'Video poster' }).optional(),
    posterFraming: mediaFraming({ label: 'Poster framing', default: {} }),
  },
})

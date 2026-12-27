import type { FieldRules } from 'aonida/fields'
import type { schema } from './articles.js'

const rules: Pick<FieldRules<typeof schema>, 'title' | 'excerpt' | 'heading' | 'eventDate'> = {
  title: { validate: z => z.min(3).max(120) },
  excerpt: {
    validate: z => z.max(500).optional(),
    readOnly: ({ data }) => data.featured === true,
  },
  heading: { compute: ({ data }) => data.title?.toUpperCase() ?? '' },
  eventDate: {
    validate: (z, { data }) => data.type === 'event' ? z : z.optional(),
    hidden: ({ data }) => data.type !== 'event',
  },
}

export default rules


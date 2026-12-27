import { Model } from 'aonida'
import { email, integer, relationship, text, textarea } from 'aonida/fields'

export default Model({
  name: 'reservations', localization: false, lifecycle: false,
  schema: {
    code: text({ unique: true }).trim().min(1),
    seats: integer().min(1),
    notes: textarea().max(800).optional(),
    externalCode: text().nullable(),
    contact: email().nullish(),
    minGuests: integer().min(1),
    maxGuests: integer().min(1),
    organizer: relationship({ model: 'reviewers' }),
    attendees: relationship({ model: 'reviewers', multiple: true, validate: ({ schema }) => schema.max(50) }),
  },
  validate: ({ schema }) => schema
    .refine(data => data.minGuests <= data.maxGuests,
      { path: ['maxGuests'], error: 'Maximum must cover the minimum.' })
    .refine(data => !data.attendees.includes(data.organizer),
      { path: ['attendees'], error: 'The organizer cannot also be an attendee.' }),
})

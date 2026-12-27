import { Model } from 'aonida'
import { array, email, group, text } from 'aonida/fields'

export default Model({
  name: 'addresses', localization: false,
  schema: {
    address: group({ schema: { city: text(), postcode: text().trim().min(1) } }),
    contacts: array({
      schema: { name: text(), email: email(), backup: email().optional() },
      validate: ({ schema }) => schema.max(20),
    }),
  },
})

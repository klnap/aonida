import { Model } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

export const order = Model.collection({
  name: 'order',
  label: 'Orders',
  localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  fields: {
    number: text({ required: true, unique: true }),
    state: text({ required: true, defaultValue: 'pending', access: { write: { operations: ['orders.shipOrder'] } }, validate: z.enum(['pending', 'shipped']) }),
  },
  access: {
    update: ({ user }) => Boolean(user?.superAdmin || user?.permissions.includes('orders:ship')),
  },
})

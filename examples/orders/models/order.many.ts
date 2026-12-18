import { defineModel, text } from 'aonida'
import { z } from 'zod'

export const order = defineModel({
  name: 'order',
  label: 'Orders',
  localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  fields: {
    number: text({ required: true, unique: true }),
    state: text({ required: true, defaultValue: 'pending', rules: z.enum(['pending', 'shipped']) }),
  },
  access: {
    update: ({ user }) => Boolean(user?.superAdmin || user?.permissions.includes('orders:ship')),
  },
})

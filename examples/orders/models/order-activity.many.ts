import { defineModel, reference, text } from 'aonida'

export const orderActivity = defineModel({
  name: 'orderActivity',
  label: 'Order activity',
  localization: 'none',
  fields: {
    order: reference({ to: 'order', required: true }),
    message: text({ required: true }),
  },
  access: {
    create: ({ user }) => Boolean(user?.superAdmin || user?.permissions.includes('orders:ship')),
    update: false,
    delete: false,
  },
})

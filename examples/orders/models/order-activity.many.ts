import { Model } from 'aonida'
import { relationship, text } from 'aonida/fields'

export const orderActivity = Model({
  name: 'orderActivity',
  label: 'Order activity',
  localization: 'none',
  schema: {
    order: relationship({ model: 'order', access: { write: { operations: ['orders.shipOrder'] } } }),
    message: text({ access: { write: { operations: ['orders.shipOrder'] } } }),
  },
  access: {
    create: ({ user }) => Boolean(user?.superAdmin || user?.permissions.includes('orders:ship')),
    update: false,
    delete: false,
  },
})

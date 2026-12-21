import { Model } from 'aonida'
import { reference, text } from 'aonida/fields'

export const orderActivity = Model.collection({
  name: 'orderActivity',
  label: 'Order activity',
  localization: 'none',
  fields: {
    order: reference('order', { required: true, access: { write: { operations: ['orders.shipOrder'] } } }),
    message: text({ required: true, access: { write: { operations: ['orders.shipOrder'] } } }),
  },
  access: {
    create: ({ user }) => Boolean(user?.superAdmin || user?.permissions.includes('orders:ship')),
    update: false,
    delete: false,
  },
})

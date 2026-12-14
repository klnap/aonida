import { defineModule } from 'aonida'
import { order } from './models/order.many.js'
import { orderActivity } from './models/order-activity.many.js'
import { shipOrder } from './operations/ship-order.operation.js'
import { orderShipped } from './events/order-shipped.event.js'

export const orders = defineModule({
  name: 'orders',
  migrations: 'owners/orders',
  models: [order, orderActivity],
  permissions: [{ id: 'orders:ship', resource: 'orders', action: 'ship', label: 'Ship orders', group: 'orders' }],
  operations: [shipOrder],
  events: [orderShipped],
  subscriptions: [app => app.events.on(orderShipped, ({ payload, eventId }) => {
    app.logger({ level: 'info', component: 'orders', event: 'orders.orderShipped', eventId, ...payload })
  }, { id: 'orders.logShipment' })],
})

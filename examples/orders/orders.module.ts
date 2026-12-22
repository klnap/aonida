import { events, logger, Module } from 'aonida'
import { order } from './models/order.many.js'
import { orderActivity } from './models/order-activity.many.js'
import { shipOrder, prepareDispatch } from './operations/ship-order.operation.js'
import { orderShipped } from './events/order-shipped.event.js'

export const orders = Module({
  name: 'orders',
  dashboardTranslations: { en: { dispatch: 'Dispatch queue' }, pl: { dispatch: 'Kolejka wysyłek' } },
  migrations: 'owners/orders',
  models: [order, orderActivity],
  permissions: [{ id: 'orders:ship', resource: 'orders', action: 'ship', label: 'Ship orders', group: 'orders' }],
  operations: [shipOrder],
  jobs: [prepareDispatch],
  events: [orderShipped],
  subscriptions: [() => events.on(orderShipped, ({ payload, eventId }) => {
    logger({ level: 'info', component: 'orders', event: 'orders.orderShipped', eventId, ...payload })
  }, { id: 'orders.logShipment' })],
})

import { lazy } from 'react'
import { Clock } from 'aonida/icons'
import type { DashboardConfig } from 'aonida/dashboard'
import { OrderTimeline } from './order-timeline.js'

const dashboard: DashboardConfig = {
  extensions: [{
    id: 'orders', module: 'orders',
    routes: [{
      id: 'dispatch', label: 'modules.orders.dispatch', icon: Clock,
      available: ({ administrator, permissions, stage }) => stage === 'draft' && (administrator === true ||
        ['orders:ship', 'model.order:read', 'field.order.number:read', 'field.order.state:read',
          'model.orderactivity:read', 'field.orderactivity.order:read', 'field.orderactivity.message:read']
          .every(id => permissions?.includes(id))),
      component: lazy(() => import('./dispatch.js')),
      record: lazy(() => import('./dispatch.js').then(view => ({ default: view.OrderDetail }))),
    }],
    widgets: [{ id: 'orders.timeline', zone: 'document.main.after', models: ['order'], component: OrderTimeline }],
  }],
}
export default dashboard

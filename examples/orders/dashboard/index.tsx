import type { DashboardConfig } from 'aonida/dashboard'
import { OrderTimeline } from './order-timeline.js'

const dashboard: DashboardConfig = {
  extensions: [{
    id: 'orders', module: 'orders',
    widgets: [{ id: 'orders.timeline', zone: 'document.main.after', models: ['order'], component: OrderTimeline }],
  }],
}
export default dashboard

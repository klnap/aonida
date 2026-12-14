import { defineDashboardExtension, type DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { NotificationInboxPage, NotificationBell } from './notifications/notifications.js'
const pages = [
  { id: 'notifications-inbox', path: '/inbox', label: 'Inbox', labelKey: 'notifications.title', icon: dashboardIcons.navigation.notifications, component: NotificationInboxPage }
] as const



const extension: DashboardExtension = defineDashboardExtension({
  id: 'notifications',
  pages,
  views: { NotificationBell },
})

export default extension

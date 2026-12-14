import { defineDashboardExtension, type DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { JobsSettings, SchedulesSettings } from './jobs-settings.js'
import { SchedulingSettings } from './scheduling-settings.js'
const pages = [
  { id: 'settings-jobs', path: '/settings/jobs', label: 'Jobs', labelKey: 'settings.jobs.title', icon: dashboardIcons.navigation.system, component: JobsSettings, settings: { group: 'system' } },
  { id: 'settings-schedules', path: '/settings/schedules', label: 'Schedules', labelKey: 'settings.schedules.title', icon: dashboardIcons.navigation.recent, component: SchedulesSettings, settings: { group: 'system' } },
  { id: 'settings-scheduling', path: '/settings/scheduling', label: 'Scheduling', labelKey: 'settings.scheduling.title', icon: dashboardIcons.navigation.recent, component: SchedulingSettings, settings: { group: 'system' } }
] as const



const extension: DashboardExtension = defineDashboardExtension({
  id: 'jobs',
  pages,
})

export default extension

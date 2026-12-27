import { DashboardView } from '../extensions/dashboard-views.js'

// Keep the existing collaboration.team slot identity for host overrides.
function TeamActivity() {
  return <DashboardView name="TeamActivity" />
}

export const collaboration = {
  id: 'collaboration',
  slots: { 'shell.header.end': { id: 'team', component: TeamActivity, order: 10 } },
} as const

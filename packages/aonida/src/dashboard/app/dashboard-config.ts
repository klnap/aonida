import type { DashboardExtension } from '../extensions/dashboard-actions.js'
import type { DashboardConfig } from './mount.js'

type Declaration = Omit<DashboardExtension, 'id'> & { readonly id?: string }
export function Dashboard<const T extends Declaration | DashboardConfig>(config: T): T {
  return config
}

export { DashboardConfigurationContext, type BrowserRule, type BrowserRules } from '../hooks/dashboard-configuration.js'

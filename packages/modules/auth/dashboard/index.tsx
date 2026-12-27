import { SessionMonitor } from './authentication/session-monitor.js'
import type { ReactNode } from 'react'
import { useDashboardTitle } from 'aonida/dashboard/layouts/metadata.js'
import { AccountMenu } from './account/account-menu.js'
import { DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { AccountSettings } from './account/account-settings.js'
import { AccessManagement } from './access/access-management.js'
import { AccessTokens } from './account/access-tokens.js'
import { TeamsManagement } from './access/teams-management.js'
import { AuthenticationFlow } from './authentication/authentication-screens.js'
import { OAuthConsent } from './authentication/oauth-consent.js'

function Shell({ children, documentLanguage }: { children: ReactNode; documentLanguage: boolean }) {
  const consent = window.location.pathname.replace(/\/+$/, '').endsWith('/oauth/consent')
  useDashboardTitle(undefined, documentLanguage && consent)
  return consent ? <OAuthConsent /> : <>{children}</>
}

const pages = [
  { id: 'account-settings', path: '/account', label: 'Account', labelKey: 'account.title', icon: dashboardIcons.navigation.account, component: AccountSettings },
  { id: 'access-management', path: '/access-management', label: 'Access Management', icon: dashboardIcons.navigation.account, component: AccessManagement, settings: { group: 'access', order: 10 }, administratorOnly: true },
  { id: 'access-teams', path: '/settings/access/teams', label: 'Teams', labelKey: 'settings.teams.title', icon: dashboardIcons.navigation.account, component: TeamsManagement, settings: { group: 'access', order: 20 }, administratorOnly: true },
  { id: 'access-api-keys', path: '/settings/access/api-keys', label: 'API Keys', labelKey: 'account.tokens.title', icon: dashboardIcons.navigation.tokens, component: AccessTokens, settings: { group: 'access', order: 30 }, administratorOnly: true }
] as const

const extension: DashboardExtension = DashboardExtension({
  id: 'auth',
  provider: SessionMonitor,
  slots: { 'sidebar.footer': { id: 'account', component: AccountMenu } },
  pages,
  views: { AuthenticationFlow, Shell },
})

export default extension

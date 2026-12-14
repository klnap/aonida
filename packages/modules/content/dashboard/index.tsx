import { DocumentHistory } from './document-history.js'
import { PublicationScheduleModal } from './publication-schedule-modal.js'
import { diffContent } from '../diff.js'
import { EditorialHome } from './editorial-home.js'
import { ConflictResolution } from './revision-review.js'
import { DocumentJsonModal } from './document-json-modal.js'
import { IntegrityDrawer } from './integrity-drawer.js'
import { RemovalImpactDrawer } from './integrity-drawer.js'
import { RevisionChangeList } from './revision-review.js'
import { RevisionValue } from './revision-review.js'
import { integrityFieldKey } from './integrity-drawer.js'
import { revisionChanges } from './revision-review.js'
import { revisionScopes } from './revision-review.js'
import { revisionValue } from './revision-review.js'
import { workspaceValues } from './revision-review.js'
import { defineDashboardExtension, type DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { ContentHealthRoute, TrashRoute } from './content-integrity-routes.js'
import { PublicationSchedulesSettings } from './publication-schedules-settings.js'
import { ContentReleasesSettings } from './content-releases-settings.js'
import { ContentCalendar } from './content-calendar.js'
const pages = [
  { id: 'settings-publication-schedules', path: '/settings/publication-schedules', label: 'Publication schedules', labelKey: 'publishing.scheduleOverview', icon: dashboardIcons.navigation.recent, component: PublicationSchedulesSettings, settings: { group: 'system' } },
  { id: 'content-releases', path: '/releases', label: 'Content Releases', labelKey: 'settings.contentReleases.title', icon: dashboardIcons.navigation.recent, component: ContentReleasesSettings },
  { id: 'content-calendar', path: '/content-calendar', label: 'Content Calendar', labelKey: 'calendar.title', icon: dashboardIcons.navigation.calendar, component: ContentCalendar }
] as const
import { useContext, lazy } from 'react'
import type { ReactNode, RefObject } from 'react'
import { DashboardPresentation } from 'aonida/dashboard/extensions/dashboard-views.js'
import type { WorkspaceSession } from './query-playground/session.js'
import { RichTextFeatureLoaderContext, RichTextFeaturesContext } from './rich-text-context.js'
import type { DashboardQueryPlaygroundProps } from 'aonida/dashboard/extensions/dashboard-views.js'

const RichTextFieldEditor = lazy(() => import('./rich-text-editor.js').then(module => ({ default: module.RichTextFieldEditor })))
const RichTextReadOnly = lazy(() => import('./rich-text-readonly.js').then(module => ({ default: module.RichTextReadOnly })))
const UIPlayground = lazy(() => import('./playground/ui-playground.js').then(module => ({ default: module.UIPlayground })))
const QueryOverlay = lazy(() => import('./query-playground/workspace.js'))
function QueryPlayground({ holder, ...props }: DashboardQueryPlaygroundProps) {
  return <QueryOverlay {...props} holder={holder as RefObject<WorkspaceSession | undefined>} />
}
function ContentProvider({ children }: { children: ReactNode }) {
  const { richTextFeatures, richTextFeatureLoader } = useContext(DashboardPresentation)
  return <RichTextFeatureLoaderContext.Provider value={richTextFeatureLoader}>
    <RichTextFeaturesContext.Provider value={richTextFeatures}>{children}</RichTextFeaturesContext.Provider>
  </RichTextFeatureLoaderContext.Provider>
}

const extension: DashboardExtension = defineDashboardExtension({
  id: 'content',
  modelContributions: { 'content': { DocumentHistory, PublicationScheduleModal, diffContent, ConflictResolution, DocumentJsonModal, IntegrityDrawer, RemovalImpactDrawer, RevisionChangeList, RevisionValue, RichTextFieldEditor, RichTextReadOnly, integrityFieldKey, revisionChanges, revisionScopes, revisionValue, workspaceValues } },
  provider: ContentProvider,
  pages,
  views: { ContentHealthRoute, TrashRoute, EditorialHome, UIPlayground, QueryPlayground },
})

export default extension

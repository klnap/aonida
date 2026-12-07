import { lazy } from 'react'
import { IconDownload as ArrowDownTray, IconBook2 as BookOpen, IconSettings as CogSixTooth, IconFileText as DocumentText, IconLibraryPhoto as Images, IconNews as Newspaper, IconLibraryPlus as SquaresPlus, IconTag as Tag } from '@tabler/icons-react'
import type { DashboardConfig, DashboardExtension, DashboardNavigation, DashboardPage } from '@aonida/cms/dashboard'

const modelIcons = {
  articles: Newspaper,
  categories: Tag,
  pages: DocumentText,
  assets: Images,
  downloads: ArrowDownTray,
  'example-records': SquaresPlus,
  'site-settings': CogSixTooth,
}

const ExampleHome = lazy(() => import('./navigation-example.js').then(module => ({ default: module.ExampleHome })))
const EditorialOverview = lazy(() => import('./navigation-example.js').then(module => ({ default: module.EditorialOverview })))
const WorkspaceGuide = lazy(() => import('./navigation-example.js').then(module => ({ default: module.WorkspaceGuide })))
const ModuleReference = lazy(() => import('./navigation-example.js').then(module => ({ default: module.ModuleReference })))

const pages = [
  { id: 'editorial-overview', path: '/editorial', label: 'Editorial overview', icon: DocumentText, component: EditorialOverview },
  { id: 'workspace-guide', path: '/workspace-guide', label: 'Workspace guide', icon: BookOpen, component: WorkspaceGuide },
] satisfies readonly DashboardPage[]

const extensions = [{
  id: 'example',
  routes: [{ id: 'reference', label: 'modules.example.navigation.reference', component: ModuleReference }],
}] satisfies readonly DashboardExtension[]

const singleSidebar = {
  items: [
    { destination: { page: 'editorial-overview' } },
    { destination: { model: 'articles' }, children: [{ destination: { model: 'categories' } }] },
    { destination: { model: 'pages' } },
    { destination: { system: 'media' } },
    { destination: { model: 'assets' }, children: [{ destination: { model: 'downloads' } }] },
    { destination: { model: 'site-settings' } },
    { destination: { system: 'health' } },
    { destination: { system: 'trash' } },
    { destination: { model: 'example-records' } },
    { destination: { extension: 'example', route: 'reference' } },
    { destination: { page: 'workspace-guide' } },
  ],
} satisfies DashboardNavigation

const sectionSidebar = {
  sections: [
    { id: 'editorial', label: 'Editorial', icon: Newspaper, landing: { page: 'editorial-overview' }, items: [
      { destination: { page: 'editorial-overview' } },
      { id: 'editorial-articles', destination: { model: 'articles' }, children: [{ destination: { model: 'categories' } }] },
      { destination: { model: 'pages' } },
      { label: 'Workspace', children: [{ destination: { model: 'site-settings' } }, { destination: { system: 'health' } }, { destination: { system: 'trash' } }] },
      { destination: { model: 'example-records' } },
      { destination: { extension: 'example', route: 'reference' } },
    ] },
    { id: 'library', label: 'Library', icon: Images, landing: { system: 'media' }, items: [
      { destination: { system: 'media' } },
      { destination: { model: 'assets' }, children: [{ destination: { model: 'downloads' } }] },
      { id: 'library-articles', destination: { model: 'articles' }, label: 'Related articles', icon: DocumentText },
    ] },
    { id: 'guide', label: 'Workspace guide', icon: BookOpen, landing: { page: 'workspace-guide' } },
  ],
} satisfies DashboardNavigation

const env = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
const layout = env.PUBLIC_DASHBOARD_NAVIGATION
const custom = layout !== 'automatic'
const navigation = layout === 'sections' ? sectionSidebar : custom ? singleSidebar : undefined
const home = env.PUBLIC_DASHBOARD_HOME === 'example' ? ExampleHome : undefined

export default {
  uiPlayground: true,
  modelIcons,
  pages,
  extensions,
  ...(navigation ? { navigation } : {}),
  ...(home ? { home } : {}),
  richTextFeatureLoader: () => import('@aonida/example-module/rich-text').then(module => [module.CalloutFeature]),
} satisfies DashboardConfig

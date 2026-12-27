import { lazy } from 'react'
import { ArrowDownTray, BookOpen, CogSixTooth, DocumentText, Photo as Images, Newspaper, SquaresPlus, Tag, CubeSolid as Package } from 'aonida/icons'
import type { DashboardConfig, DashboardExtension, DashboardNavigation, DashboardPage, DashboardPlanShorthand } from 'aonida/dashboard'
import { redirectsDashboardExtension } from 'aonida/dashboard'
import { dashboardExampleDeclarations, exampleDashboardModule } from './examples.js'

const env = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
function envFlag(name: string) { return env[name] === '1' }

const modelIcons = {
  articles: Newspaper,
  categories: Tag,
  products: Package,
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

const extensions = [redirectsDashboardExtension, {
  id: 'example',
  module: 'example',
  routes: [{ id: 'reference', label: 'modules.example.navigation.reference', component: ModuleReference }],
}, ...(envFlag('PUBLIC_DASHBOARD_EXAMPLES') ? [...dashboardExampleDeclarations, exampleDashboardModule] : [])] satisfies readonly (DashboardExtension | DashboardPlanShorthand)[]

const singleSidebar = {
  items: [
    { destination: { page: 'editorial-overview' } },
    { destination: { model: 'articles' } },
    { destination: { model: 'categories' } },
    { destination: { model: 'products' } },
    { destination: { model: 'pages' } },
    { destination: { model: 'site-settings' } },
    { destination: { model: 'example-records' } },
    { destination: { extension: 'example', route: 'reference' } },
    { destination: { page: 'workspace-guide' } },
    { destination: { system: 'health' } },
    { destination: { system: 'trash' } },
  ],
} satisfies DashboardNavigation

const sectionSidebar = {
  sections: [
    { id: 'editorial', label: 'Editorial', icon: Newspaper, landing: { page: 'editorial-overview' }, items: [
      { destination: { page: 'editorial-overview' } },
      { id: 'editorial-articles', destination: { model: 'articles' } },
      { destination: { model: 'categories' } },
      { destination: { model: 'products' } },
      { destination: { model: 'pages' } },
      { destination: { model: 'site-settings' } },
      { destination: { model: 'example-records' } },
      { destination: { extension: 'example', route: 'reference' } },
      { destination: { system: 'health' } },
      { destination: { system: 'trash' } },
    ] },
    { id: 'guide', label: 'Workspace guide', icon: BookOpen, landing: { page: 'workspace-guide' } },
  ],
} satisfies DashboardNavigation

const layout = env.PUBLIC_DASHBOARD_NAVIGATION
const custom = layout !== 'automatic'
const navigation = layout === 'sections' ? sectionSidebar : custom ? singleSidebar : undefined
const home = env.PUBLIC_DASHBOARD_HOME === 'example' ? ExampleHome : undefined

const config: DashboardConfig = {
  uiPlayground: true,
  modelIcons,
  pages,
  extensions,
  ...(navigation ? { navigation } : {}),
  ...(home ? { home } : {}),
  richTextFeatureLoader: () => import('@aonida/example-module/rich-text').then(module => [module.CalloutFeature]),
}

export default config

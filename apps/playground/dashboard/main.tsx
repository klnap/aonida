/// <reference types="vite/client" />

import { lazy, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { isNotFound } from '@tanstack/react-router'
import { ArrowDownTray, BookOpen, CogSixTooth, DocumentText, Images, Newspaper, SquaresPlus, Tag } from '@medusajs/icons'
import { Dashboard } from '@klnap/dashboard'
import type { DashboardExtension, DashboardNavigation, DashboardPage } from '@klnap/dashboard'
import '@klnap/dashboard/styles.css'

type DevelopmentWindow = Window & {
  __visulima_overlay__?: {
    sendError(error: Error): Promise<void>
    getInstance(): HTMLElement | null
  }
}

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

const layout = import.meta.env.VITE_DASHBOARD_NAVIGATION
const custom = layout !== 'automatic'
const navigation = layout === 'sections' ? sectionSidebar : custom ? singleSidebar : undefined
const home = import.meta.env.VITE_DASHBOARD_HOME === 'example' ? ExampleHome : undefined

const root = document.getElementById('root')
if (!root) throw new Error('Dashboard root element was not found.')
if (import.meta.env.DEV && import.meta.hot) {
  import.meta.hot.on('vite:beforeUpdate', () => {
    // Visulima hides its element. Removing it also avoids Vite's first-update reload
    // once the Dashboard entry has mounted and can recover through Fast Refresh.
    const { __visulima_overlay__: overlay } = window as DevelopmentWindow
    overlay?.getInstance()?.remove()
  })
}
createRoot(root, {
  onCaughtError(error) {
    if (import.meta.env.DEV && !isNotFound(error)) {
      const { __visulima_overlay__: overlay } = window as DevelopmentWindow
      void overlay?.sendError(error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown runtime error'))
    }
  },
}).render(<StrictMode><Dashboard documentLanguage uiPlayground modelIcons={modelIcons} pages={pages} extensions={extensions}
  {...(navigation ? { navigation } : {})} {...(home ? { home } : {})}
  richTextFeatureLoader={() => import('../../../modules/example/rich-text.js').then(module => [module.CalloutFeature])} /></StrictMode>)

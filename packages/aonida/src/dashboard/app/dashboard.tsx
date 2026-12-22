import { visibleExtensions } from '../extensions/slots.js'
import { TagNavigation } from '../components/native-tags.js'
import { parseTagFilter } from '../api/media-state.js'
import { CollectionView } from '../models/views/collection-view.js'
import { DocumentView } from '../models/views/document-view.js'
import { SingletonView } from '../models/views/singleton-view.js'
import { CreateView } from '../models/views/create-view.js'
import { InjectionZone, SlotAccess } from '../extensions/injection-zone.js'
import { DashboardExtensionProviders, DashboardPresentation, DashboardView, useDashboardView } from '../extensions/dashboard-views.js'
import type { DashboardQuerySession } from '../extensions/dashboard-views.js'
import { getDocumentTitle, translationFilter } from 'aonida/contracts/dashboard'
import { Icon } from '../components/ui/icon.js'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '../components/ui/radio-group.js'
import { Shortcut } from '../components/shortcut.js'
import { DashboardPrompts } from '../components/dashboard-prompt.js'
import { isUnavailableResource, modelInPerspective } from '../workspace/workspace-access.js'
import { I18nextProvider, useTranslation } from 'react-i18next'
import { createDashboardI18n, dashboardLanguageLabel, registerDashboardResources, saveDashboardLanguage } from '../i18n/runtime.js'
import type { i18n } from 'i18next'
import type { DashboardI18nResources } from '../i18n/types.js'
import { allLocaleOption, isContentLocale, readLocaleSearch, resolveLocaleScope, saveLocalePreference } from '../workspace/locale-scope.js'
import { creationTitle, isRecord } from '../components/dashboard-format.js'
import { ErrorPanel, NotFound } from '../components/dashboard-states.js'
import { DashboardClientContext, bootstrapKey, bootstrapOptions, createDashboardQueryClient, dashboardAccessScope, retireDashboardQueries, collectionTranslation, documentKey, documentOptions, prefetchCollection, prefetchDocument, prefetchMedia, useBootstrap, useDashboardClient } from '../api/dashboard-queries.js'
import type { CollectionNavigation, DashboardRouteContext, SearchState } from '../api/dashboard-queries.js'
import { createContext, Fragment, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, ReactNode, RefObject } from 'react'
import { QueryClientProvider, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useFormatForAria } from '@tanstack/react-hotkeys'
import { Link, Outlet, RouterProvider, createRootRouteWithContext, createRoute, createRouter, redirect, retainSearchParams, useNavigate, useParams, useRouter, useRouterState } from '@tanstack/react-router'
import { icons as dashboardIcons } from '../components/icons.js'
import { Toaster } from '../components/ui/sonner.js'
import { TeamActivity } from './team-activity.js'
import { Avatar, AvatarImage } from '../components/ui/avatar.js'
import { ScrollArea } from '../components/ui/scroll-area.js'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.js'
import { DropdownMenu } from '../components/ui/dropdown-menu.js'
import { Select } from "../components/ui/select.js"
import { Tooltip, TooltipProvider } from '../components/ui/tooltip.js'
import { Heading } from '../components/ui/typography.js'
import { Text } from '../components/ui/typography.js'
import { Skeleton } from '../components/ui/skeleton.js'
import { DashboardClient } from '../api/client.js'
import { DashboardErrorBoundary, DashboardRouteError } from '../components/dashboard-error.js'
import type { DashboardBootstrap, DashboardDocumentResult, DashboardModel } from 'aonida/contracts/dashboard'
import { DashboardAuthRequiredError } from 'aonida/contracts/dashboard'
import type { RichTextFeatureDefinition } from 'aonida/models/types'
import { groupedLocales, localeName } from '../components/locale-label.js'
import { PendingPage } from '../layouts/navigation-progress.js'
import { Shell, Topbar } from '../layouts/shell.js'
import { DashboardBrandingProvider, useDashboardBranding } from '../layouts/branding.js'
import type { DashboardBranding } from '../layouts/branding.js'
import { parseFilterExpression, supportsTrash } from 'aonida/contracts/dashboard'

const unavailableBootstrap: DashboardBootstrap = {
  project: { initialized: false, locales: [], modelLocaleSelections: [] },
  projectInitialized: false,
  setupAvailable: false,
  locales: [],
  models: [],
}
import { normalizeMediaView } from '../api/media-state.js'
import { DashboardExtensionsContext, DashboardModelIconsContext, registerDashboardExtensions } from '../extensions/dashboard-actions.js'
import type { DashboardActionIcon, DashboardExtension } from '../extensions/dashboard-actions.js'
import { InspectorExtensionsContext } from '../extensions/inspector-extensions.js'
import { CommandPalette } from '../navigation/command-palette.js'
import type { CommandEntry } from '../extensions/dashboard-actions.js'
import type { DashboardHomePreferences as HomePreferences } from '../extensions/dashboard-views.js'
import { WorkspaceMenuActions } from '../components/workspace-menu-actions.js'
import { useDashboardProductivity } from '../workspace/dashboard-productivity.js'
import type { WorkspaceDestination, WorkspaceNavigationEntry } from '../workspace/dashboard-productivity.js'
import { workspacePreferenceScope } from '../workspace/workspace-preferences.js'

import { dashboardBasePath, dashboardMediaId, dashboardRoutes, parseDashboardMediaId } from '../navigation/dashboard-routes.js'
import { compileDashboardNavigation, dashboardDestinationKey, filterDashboardNavigationModels } from '../navigation/dashboard-navigation.js'
import type { DashboardDestinationRef, DashboardNavigation, DashboardPage } from '../navigation/dashboard-navigation.js'
import { NavigationRail, NavigationTree, navigateOnPlainClick } from '../layouts/navigation-tree.js'
import { Sidebar as DashboardSidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarSeparator } from '../components/ui/sidebar.js'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '../components/ui/breadcrumb.js'
import type { NavigationRow } from '../layouts/navigation-tree.js'
import { useDashboardLayout } from '../layouts/use-dashboard-layout.js'
import type { LayoutDefinition } from '../layouts/types.js'
import { resolveWorkspaceNavigation } from '../navigation/dashboard-workspace-navigation.js'
import type { WorkspaceNavigationItem } from '../navigation/dashboard-workspace-navigation.js'
import { isDocumentId } from 'aonida/models/identity'
import { useDashboardNavigationState } from '../navigation/dashboard-navigation-state.js'



const UIPlaygroundContext = createContext(false)
const DashboardDocumentContext = createContext(false)
const InterfaceLanguages = createContext<DashboardI18nResources['languages']>({ en: {} })
type UI = ReactNode
type ThemePreference = 'light' | 'dark' | 'system'
const rootRoute = createRootRouteWithContext<DashboardRouteContext>()({
  validateSearch: (search: Record<string, unknown>): Pick<SearchState, 'locale' | 'stage'> & { queryPlayground?: true } => ({
    locale: readLocaleSearch(search),
    ...(search.queryPlayground === true ? { queryPlayground: true as const } : {}),
    ...(search.stage === 'published' ? { stage: 'published' as const } : {}),
  }),
  search: { middlewares: [retainSearchParams(['locale', 'stage'])] },
  beforeLoad: ({ context, location, preload }) => {
    if (preload) return
    const selection = context.consumeHistoryLocale(location.state.__TSR_key)
    if (!selection || readLocaleSearch(location.search) === selection) return
    const url = new URL(location.publicHref, window.location.origin)
    url.searchParams.delete('localeMode')
    url.searchParams.set('locale', selection)
    // Keep the destination and its history position, using the current workspace locale.
    throw redirect({ href: url.pathname + url.search + url.hash, state: true, replace: true, resetScroll: false })
  },
  component: RootRoute,
  notFoundComponent: DashboardNotFound,
})
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: dashboardRoutes.home, component: HomeView })
const collectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.model,
  validateSearch: (search: Record<string, unknown>): SearchState => ({
    stage: search.stage === 'published' ? 'published' : 'draft',
    view: search.view === 'tree' ? 'tree' : undefined,
    parent: typeof search.parent === 'string' ? search.parent : undefined,
    page: positive(search.page),
    publication: search.publication === 'draft' || search.publication === 'published' || search.publication === 'modified' ? search.publication : undefined,
    savedView: typeof search.savedView === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(search.savedView) ? search.savedView : undefined,
    translation: translationFilter(search.translation),
    q: typeof search.q === 'string' ? search.q : undefined,
    sort: typeof search.sort === 'string' ? search.sort : undefined,
    filters: isStringRecord(search.filters) ? search.filters : undefined,
    tags: parseTagFilter(search.tags),
    filterExpression: parseFilterExpression(search.filterExpression),
  }),
  component: ModelRoute,
})
const collectionIndexRoute = createRoute({
  getParentRoute: () => collectionRoute,
  path: '/',
  loaderDeps: ({ search: { queryPlayground: _overlay, view: _view, ...search } }) => search,
  loader: ({ context, params, deps, cause, preload, location }) => {
    const model = context.queryClient.getQueryData<DashboardBootstrap>(bootstrapOptions(context.client).queryKey)?.models.find(item => item.id === params.model)
    const pending = model?.singleton ? prefetchDocument(context, params.model, undefined, deps)
      : prefetchCollection(context, params.model, deps, cause === 'stay')
    if (!preload && context.changingPage(location.pathname)) return pending
  },
})
const collectionCreateRoute = createRoute({ getParentRoute: () => collectionRoute, path: 'create', component: CreateModelRoute })
const collectionOrganizeRoute = createRoute({ getParentRoute: () => collectionRoute, path: 'organize', component: () => <DashboardView name="OrganizeRoute" model={useParams({ strict: false }).model} /> })
const documentRoute = createRoute({
  getParentRoute: () => collectionRoute,
  path: '$id',
  loaderDeps: ({ search: { queryPlayground: _overlay, ...search } }) => search,
  loader: ({ context, params, deps, preload, location }) => {
    if (!isDocumentId(params.id)) return
    const pending = prefetchDocument(context, params.model, params.id, deps)
    if (!preload && context.changingPage(location.pathname)) return pending
  },
  component: ExistingModelRoute,
})
const mediaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.media,
  validateSearch: normalizeMediaView,
  loaderDeps: ({ search }) => ({ ...normalizeMediaView(search), stage: search.stage }),
  loader: ({ context, deps, preload, location }) => {
    if (deps.stage === 'published') return
    const pending = prefetchMedia(context, deps)
    if (!preload && context.changingPage(location.pathname)) return pending
  },
  component: () => <DashboardView name="MediaLibraryRoute" />,
})
const mediaDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.mediaDetail,
  validateSearch: normalizeMediaView,
  component: () => <DashboardView name="MediaDetailRoute" />,
})
const contentHealthRoute = createRoute({
  getParentRoute: () => rootRoute, path: dashboardRoutes.health,
  validateSearch: (search: Record<string, unknown>) => ({
    stage: search.stage === 'published' ? 'published' as const : 'draft' as const,
    model: typeof search.model === 'string' ? search.model : undefined,
    page: positive(search.page),
    q: typeof search.q === 'string' ? search.q.slice(0, 200) : undefined,
    category: typeof search.category === "string" && ["validation", "relationships", "localization", "publication"].includes(search.category) ? search.category : undefined,
    severity: search.severity === 'blocking' || search.severity === 'warning' || search.severity === 'info' ? search.severity : undefined,
  }),
  component: () => <DashboardView name="ContentHealthRoute" />,
})
const trashRoute = createRoute({
  getParentRoute: () => rootRoute, path: dashboardRoutes.trash,
  validateSearch: (search: Record<string, unknown>) => ({
    stage: search.stage === 'published' ? 'published' as const : 'draft' as const,
    model: typeof search.model === 'string' ? search.model : undefined,
    page: positive(search.page),
    q: typeof search.q === 'string' ? search.q.slice(0, 120) : undefined,
  }),
  component: () => <DashboardView name="TrashRoute" />,
})
const uiPlaygroundRoute = createRoute({ getParentRoute: () => rootRoute, path: dashboardRoutes.playground, component: UIPlaygroundRoute })
const extensionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.extension,
  validateSearch: (search: Record<string, unknown>) => ({ stage: search.stage === 'published' ? 'published' as const : 'draft' as const }),
  component: ExtensionRoute,
})
const extensionRecordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.extensionRecord,
  validateSearch: (search: Record<string, unknown>) => ({ stage: search.stage === 'published' ? 'published' as const : 'draft' as const }),
  component: ExtensionRecordRoute,
})
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.settings,
  validateSearch: (search: Record<string, unknown>) => ({
    tab: search.tab === 'model-policies' ? 'model-policies' as const : undefined,
  }),
})
const localizationSettingsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/',
  component: () => <DashboardView name="LocalesSettings" />,
})
const settingsSubpageRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '$',
  component: SettingsSubpage,
})
const routeTree = rootRoute.addChildren([
  extensionRoute, extensionRecordRoute, settingsRoute.addChildren([localizationSettingsRoute, settingsSubpageRoute]),
  homeRoute, mediaRoute, mediaDetailRoute, contentHealthRoute, trashRoute, uiPlaygroundRoute,
  collectionRoute.addChildren([collectionIndexRoute, collectionCreateRoute, collectionOrganizeRoute, documentRoute]),
])
function createDashboardRouter() { return createRouter({
  routeTree,
  context: undefined!, // Provided by DashboardRouter.
  basepath: dashboardBasePath,
  scrollRestoration: true,
  scrollToTopSelectors: ['[data-scroll-restoration-id="dashboard-main"]'],
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  defaultPendingMinMs: 0,
  defaultErrorComponent: DashboardRouteError,
  disableGlobalCatchBoundary: true,
}) }
export type DashboardRouterInstance = ReturnType<typeof createDashboardRouter>

const noExtensions: readonly DashboardExtension[] = []
const noModelIcons: Readonly<Record<string, DashboardActionIcon>> = {}
const settingsPath = '/settings'
const noPages: readonly DashboardPage[] = []
const DashboardConfigurationContext = createContext<{
  home?: ComponentType | undefined
  navigation?: DashboardNavigation | undefined
  pages: readonly DashboardPage[]
}>({ pages: noPages })
const DashboardNavigationContext = createContext<ReturnType<typeof compileDashboardNavigation> | null>(null)
const DashboardHomeContext = createContext<{
  bootstrap: DashboardBootstrap
  preferences: HomePreferences
  destinations: ReadonlyMap<string, WorkspaceNavigationEntry>
} | null>(null)

export function DashboardApp({ apiBaseUrl, richTextFeatures = [], richTextFeatureLoader, uiPlayground = false, documentLanguage = false, extensions = noExtensions, overrides, modelIcons, pages = noPages, home, navigation, branding }: {
  readonly apiBaseUrl?: string | undefined
  readonly richTextFeatures?: readonly RichTextFeatureDefinition[]
  readonly richTextFeatureLoader?: (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined
  readonly uiPlayground?: boolean
  readonly documentLanguage?: boolean
  readonly overrides?: import('../extensions/slots.js').SlotOverrides
  readonly extensions?: readonly DashboardExtension[]
  readonly modelIcons?: Readonly<Record<string, DashboardActionIcon>>
  readonly pages?: readonly DashboardPage[]
  readonly home?: ComponentType
  readonly navigation?: DashboardNavigation
  readonly branding?: DashboardBranding
}): UI {
  const [generation, setGeneration] = useState(0)
  const queryClient = useMemo(createDashboardQueryClient, [apiBaseUrl, generation])
  useEffect(() => {
    const retire = () => {
      retireDashboardQueries(queryClient)
      setGeneration(value => value + 1)
    }
    window.addEventListener('aonida-auth-required', retire)
    return () => {
      window.removeEventListener('aonida-auth-required', retire)
      retireDashboardQueries(queryClient)
    }
  }, [queryClient])
  const [instance] = useState(createDashboardI18n)
  const configuration = useMemo(() => ({ home, navigation, pages }), [home, navigation, pages])
  return <DashboardBrandingProvider branding={branding}><I18nextProvider i18n={instance}>
    <DashboardErrorBoundary>
      <QueryClientProvider key={JSON.stringify([apiBaseUrl, generation])} client={queryClient}>
        <DashboardProvider apiBaseUrl={apiBaseUrl} richTextFeatures={richTextFeatures} richTextFeatureLoader={richTextFeatureLoader} uiPlayground={uiPlayground} extensions={extensions} overrides={overrides}>
          <DashboardModelIconsContext.Provider value={modelIcons ?? noModelIcons}>
            <DashboardConfigurationContext.Provider value={configuration}>
              <DashboardBootstrapView instance={instance} documentLanguage={documentLanguage} />
            </DashboardConfigurationContext.Provider>
          </DashboardModelIconsContext.Provider>
        </DashboardProvider>
      </QueryClientProvider>
    </DashboardErrorBoundary>
  </I18nextProvider></DashboardBrandingProvider>
}

function DashboardBootstrapView({ instance, documentLanguage }: { instance: i18n; documentLanguage: boolean }) {
  const client = useDashboardClient()
  const extensions = useContext(DashboardExtensionsContext)
  const uiPlayground = useContext(UIPlaygroundContext)
  const AuthenticationView = useDashboardView('AuthenticationFlow')
  const queryClient = useQueryClient()
  const bootstrap = useQuery({ ...bootstrapOptions(client), retry: (count, error) => !(error instanceof DashboardAuthRequiredError) && count < 3 })
  const scope = bootstrap.data && dashboardAccessScope(bootstrap.data)
  const previous = useRef<string | undefined>(undefined)
  const changed = previous.current !== undefined && (scope !== previous.current || bootstrap.error instanceof DashboardAuthRequiredError)
  useEffect(() => {
    if (changed) window.dispatchEvent(new Event('aonida-auth-required'))
    else previous.current = scope
  }, [scope, changed])
  const signedIn = Boolean(bootstrap.data && !bootstrap.error && !changed)
  useEffect(() => {
    if (!signedIn) return
    const endpoint = client.recoveryEndpoint.replace(/\/admin$/, '/auth/get-session')
    const controller = new AbortController()
    let lastActivity = -Infinity
    let sessionId = bootstrap.data?.sessionRow
    let checking = false
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: bootstrapKey }) }
    window.addEventListener('focus', refresh, { signal: controller.signal })
    const check = async (activity: boolean) => {
      if (checking) return
      checking = true
      try {
        const response = await fetch(endpoint, {
          cache: 'no-store', signal: controller.signal,
          headers: activity ? { 'x-aonida-activity': '1' } : {},
        })
        if (!response.ok) return
        const current = await response.json()
        if (controller.signal.aborted) return
        const id = current?.session?.id
        if (current === null || (sessionId !== undefined && id !== sessionId) ||
            (bootstrap.data?.workspaceIdentity && current?.user?.id && bootstrap.data.workspaceIdentity !== 'user:' + current.user.id)) {
          window.dispatchEvent(new Event('aonida-auth-required'))
        } else if (typeof id === 'string') sessionId = id
      } catch {
        // Loss of connectivity is not evidence of logout. Never replay a mutation.
      } finally { checking = false }
    }
    const activity = (event: Event) => {
      if (!event.isTrusted || document.visibilityState !== 'visible') return
      const now = performance.now()
      if (now - lastActivity < 10_000) return
      lastActivity = now
      void check(true)
    }
    for (const type of ['pointerdown', 'keydown', 'input', 'wheel']) {
      document.addEventListener(type, activity, { capture: true, passive: true, signal: controller.signal })
    }
    // Passive reads detect expiry in an open editor without extending it.
    const timer = window.setInterval(() => { void check(false) }, 60_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [client, signedIn, queryClient, bootstrap.data?.workspaceIdentity, bootstrap.data?.sessionRow])
  const unavailable = !bootstrap.data || isUnavailableResource(bootstrap.error)
  useDashboardTitle(undefined, documentLanguage && (unavailable || bootstrap.error instanceof DashboardAuthRequiredError))
  const configuration = useContext(DashboardConfigurationContext)
  const models = bootstrap.data?.models
  const moduleIds = bootstrap.data?.dashboardModules
  const allowed = useMemo(() => visibleExtensions(extensions, moduleIds), [extensions, moduleIds])
  const pages = useMemo(() => [...configuration.pages, ...allowed.flatMap(extension =>
    (extension.pages ?? []).filter(page => !page.administratorOnly || bootstrap.data?.administrator !== false))],
  [configuration.pages, allowed, bootstrap.data?.administrator])
  const navigation = useMemo(() => bootstrap.data?.administrator === false
    ? filterDashboardNavigationModels(configuration.navigation, models ?? [])
    : configuration.navigation, [bootstrap.data?.administrator, configuration.navigation, models])
  const registry = useMemo(() => models ? compileDashboardNavigation({
    models, extensions, pages, home: configuration.home, navigation,
  }) : null, [models, extensions, pages, configuration.home, navigation])
  const inspectors = useMemo(() => ({
    uiPlayground: uiPlayground && Boolean(bootstrap.data?.workspaceIdentity),
    extensions: allowed.flatMap(item => item.inspector ? [item.inspector] : []),
  }), [allowed, bootstrap.data?.workspaceIdentity, uiPlayground])
  if (changed) return null
  if (bootstrap.error instanceof DashboardAuthRequiredError) return AuthenticationView
    ? <AuthenticationView required={bootstrap.error} />
    : <BootstrapState error={bootstrap.error} />
  if (!bootstrap.data || unavailable) return <BootstrapState error={bootstrap.error} retrying={bootstrap.isFetching} />
  return <DashboardExtensionsContext.Provider value={allowed}>
    <SlotAccess.Provider value={bootstrap.data}>
    <DashboardExtensionProviders>
    <InspectorExtensionsContext.Provider value={inspectors}>
      <DashboardNavigationContext.Provider value={registry}>
        <LocalizedDashboard instance={instance} resources={bootstrap.data.dashboardI18n} documentLanguage={documentLanguage} />
      </DashboardNavigationContext.Provider>
    </InspectorExtensionsContext.Provider>
    </DashboardExtensionProviders>
    </SlotAccess.Provider>
  </DashboardExtensionsContext.Provider>
}

function LocalizedDashboard({ instance, resources, documentLanguage }: {
  instance: i18n; resources?: DashboardI18nResources | undefined; documentLanguage: boolean
}) {
  const client = useDashboardClient()
  const [initialResources] = useState(resources)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<Error>()
  const consent = ready && window.location.pathname.replace(/\/+$/, '').endsWith('/oauth/consent')
  useDashboardTitle(undefined, documentLanguage && (!ready || consent))
  useEffect(() => {
    let active = true
    void registerDashboardResources(instance, client.recoveryEndpoint, initialResources).then(
      () => { if (active) setReady(true) },
      cause => { if (active) setError(cause instanceof Error ? cause : new Error(String(cause))) },
    )
    return () => { active = false }
  }, [client, instance, initialResources, registerDashboardResources])
  if (error) throw error
  if (!ready) return <BootstrapState error={null} />
  // A Remote MCP connection request opens the consent screen instead of the application shell.
  if (consent) return <DashboardView name="OAuthConsent" />
  return <InterfaceLanguages.Provider value={initialResources?.languages ?? { en: {} }}>
    <DashboardLanguageRegion documentLanguage={documentLanguage} />
  </InterfaceLanguages.Provider>
}

function DashboardLanguageRegion({ documentLanguage }: { documentLanguage: boolean }) {
  const { i18n } = useTranslation('dashboard')
  const language = i18n.language
  const direction = i18n.dir(language)
  useEffect(() => {
    if (!documentLanguage) return
    const root = document.documentElement
    const previousLanguage = root.lang
    const previousDirection = root.dir
    root.lang = language
    root.dir = direction
    return () => { root.lang = previousLanguage; root.dir = previousDirection }
  }, [documentLanguage, language, direction])
  return <div className="contents rhea" lang={language} dir={direction}>
    <DashboardDocumentContext.Provider value={documentLanguage}>
      <DirectionProvider direction={direction}><DashboardPrompts><DashboardRouter /></DashboardPrompts></DirectionProvider>
    </DashboardDocumentContext.Provider>
  </div>
}

function useDashboardTitle(view: string | undefined, enabled: boolean) {
  const { t } = useTranslation('dashboard')
  const branding = useDashboardBranding()
  const title = `${view ?? t('navigation.dashboard')} | ${branding.name}`
  useEffect(() => {
    if (!enabled) return
    const previous = document.title
    document.title = title
    return () => { document.title = previous }
  }, [enabled, title])
}

function CreateModelRoute() {
  const { model } = collectionCreateRoute.useParams()
  const Override = useDashboardView('CreateRoute', model)
  return Override ? <Override /> : <CreateView model={model} />
}

function ExistingModelRoute() {
  const { model, id } = documentRoute.useParams()
  const Override = useDashboardView('DocumentRoute', model)
  return Override ? <Override /> : <DocumentView model={model} id={id} />
}

function ModelRoute(): UI {
  const router = useRouter<DashboardRouterInstance>()
  const { model: segment } = collectionRoute.useParams()
  const routeId = useRouterState<DashboardRouterInstance, string | undefined>({ router, select: state => state.matches.at(-1)?.routeId })
  const { data, error } = useBootstrap()
  const registry = useContext(DashboardNavigationContext)
  const { stage = 'draft', locale } = collectionRoute.useSearch()
  const documentId = useRouterState<DashboardRouterInstance, string | undefined>({ router, select: state => state.matches.at(-1)?.params.id })
  const collectionOverride = useDashboardView('CollectionRoute', segment)
  const singletonOverride = useDashboardView('SingletonRoute', segment)
  const model = data?.models.find(candidate => candidate.id === segment)
  if (!data || isUnavailableResource(error)) return <DashboardNotFound />
  if (routeId === documentRoute.id) return model && !model.singleton && isDocumentId(documentId) ? <Outlet /> : <DashboardNotFound />
  if (routeId === collectionOrganizeRoute.id && (!model || model.lifecycle?.actions?.update === false || (!model.hierarchy && !model.orderable) || (!data.administrator && model.access?.organize !== true) || stage !== 'draft' || data.mutationsAllowed !== true)) return <DashboardNotFound />
  if (model) {
    if (model.singleton && routeId !== collectionIndexRoute.id) return <DashboardNotFound />
    const Override = model.singleton ? singletonOverride : collectionOverride
    if (Override) return <><Override />{!model.singleton && <Outlet />}</>
    return model.singleton ? <SingletonView model={model.id} /> : <CollectionView model={model.id} />
  }
  if (routeId !== collectionIndexRoute.id) return <DashboardNotFound />
  const page = registry?.pages.find(candidate => candidate.path === '/' + segment)
  if (!page || page.available?.(pageContext(data, stage, locale)) === false) return <DashboardNotFound />
  return <Suspense fallback={<PendingPage />}><page.component key={page.id} /></Suspense>
}

function pageContext(bootstrap: DashboardBootstrap | undefined, stage: 'draft' | 'published', locale?: string) {
  const scope = resolveLocaleScope(bootstrap, undefined, locale)
  return { surface: 'dashboard' as const, stage, locale: scope.activeLocale,
    permissions: bootstrap?.permissions ?? [], administrator: bootstrap?.administrator === true,
    allLocales: scope.selection === allLocaleOption, canWrite: stage === 'draft' && bootstrap?.mutationsAllowed === true }
}

function DashboardNotFound(): UI {
  const { t } = useTranslation('dashboard')
  return <NotFound title={t('errors.pageNotFound')} detail={t('errors.unknownPage')} />
}

function DashboardProvider({ apiBaseUrl, richTextFeatures, richTextFeatureLoader, uiPlayground, extensions, overrides, children }: {
  apiBaseUrl?: string | undefined
  richTextFeatures: readonly RichTextFeatureDefinition[]
  richTextFeatureLoader?: (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined
  uiPlayground: boolean
  overrides: import('../extensions/slots.js').SlotOverrides | undefined
  extensions: readonly DashboardExtension[]
  children: UI
}): UI {
  const [instance] = useState(() => new DashboardClient(apiBaseUrl))
  const registered = useMemo(() => registerDashboardExtensions(extensions, overrides), [extensions, overrides])
  return <DashboardClientContext.Provider value={instance}>
    <UIPlaygroundContext.Provider value={uiPlayground}>
      <DashboardExtensionsContext.Provider value={registered}>
        <DashboardPresentation.Provider value={{ richTextFeatures, richTextFeatureLoader }}>
          {children}
        </DashboardPresentation.Provider>
      </DashboardExtensionsContext.Provider>
    </UIPlaygroundContext.Provider>
  </DashboardClientContext.Provider>
}
function DashboardRouter() {
  const [router] = useState(createDashboardRouter)
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const historyDestination = useRef<{ key: string; locale: string } | undefined>(undefined)
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const state: unknown = event.state
      const current = router.state.resolvedLocation ?? router.state.location
      const locale = readLocaleSearch(current.search)
      historyDestination.current = locale && isRecord(state) && typeof state.__TSR_key === 'string'
        ? { key: state.__TSR_key, locale } : undefined
    }
    window.addEventListener('popstate', onPopState, true)
    return () => window.removeEventListener('popstate', onPopState, true)
  }, [router])
  const consumeHistoryLocale = (key: string | undefined) => {
    const destination = historyDestination.current
    historyDestination.current = undefined
    return destination?.key === key ? destination?.locale : undefined
  }
  const changingPage = (path: string) => !!router.state.resolvedLocation && router.state.resolvedLocation.pathname !== path
  return <RouterProvider router={router} context={{ client, queryClient, consumeHistoryLocale, changingPage }} />
}

function playgroundOriginHref(href: string): string {
  const url = new URL(href, window.location.origin)
  url.searchParams.delete('queryPlayground')
  if (url.searchParams.get('stage') === 'draft') url.searchParams.delete('stage')
  url.searchParams.sort()
  return url.pathname + url.search + url.hash
}

function RootRoute(): UI {
  const { t } = useTranslation('dashboard')
  const documentLanguage = useContext(DashboardDocumentContext)
  const router = useRouter<DashboardRouterInstance>()
  const navigate = useNavigate()
  const extensions = useContext(DashboardExtensionsContext)
  const uiPlaygroundEnabled = useContext(UIPlaygroundContext)
  const bootstrap = useBootstrap()
  const client = useDashboardClient()
  const sessionHolder = useRef<DashboardQuerySession | undefined>(undefined)
  const QueryPlayground = useDashboardView('QueryPlayground')
  const playgroundOpener = useRef<HTMLElement | null>(null)
  const playgroundScope = !isUnavailableResource(bootstrap.error) && bootstrap.data?.queryPlayground && bootstrap.data.workspaceIdentity && bootstrap.data.queryPlaygroundScope && new URL(client.recoveryEndpoint).origin === window.location.origin
    ? JSON.stringify([client.recoveryEndpoint, bootstrap.data.workspaceIdentity, bootstrap.data.queryPlaygroundScope]) : undefined
  useEffect(() => {
    if (sessionHolder.current && sessionHolder.current.scope !== playgroundScope) {
      sessionHolder.current.dispose()
      sessionHolder.current = undefined
    }
  }, [playgroundScope])
  useEffect(() => () => sessionHolder.current?.dispose(), [])
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => { root.classList.toggle('dark', theme === 'dark' || theme === 'system' && media.matches); root.dataset.mode = theme }
    apply()
    media.addEventListener('change', apply)
    try { localStorage.setItem('tbd-studio-theme', theme) } catch { /* The in-memory theme still applies. */ }
    return () => media.removeEventListener('change', apply)
  }, [theme])
  const currentMatch = useRouterState<DashboardRouterInstance, DashboardRouterInstance['state']['matches'][number] | undefined>({
    router, select: state => state.matches.at(-1),
  })
  const pathname = useRouterState({ router, select: state => state.location.pathname })
  const historyState = useRouterState({ router, select: state => state.location.state })
  const rawSearch = useRouterState({ router, select: state => state.location.search as Record<string, unknown> })
  const playgroundOpen = rawSearch.queryPlayground === true
  const changePlayground = (open: boolean) => {
    if (open && (!playgroundScope || playgroundOpen)) return
    const href = playgroundOriginHref(router.state.location.publicHref)
    if (open) playgroundOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const origin = historyState.queryPlaygroundOrigin
    const missingRoute = !currentMatch || currentMatch.status === 'notFound' || currentMatch._notFound
    if (!open && !missingRoute && origin?.href === href && historyState.__TSR_index === origin.index + 1 && router.history.canGoBack()) {
      router.history.back()
      return
    }
    const destination = new URL(router.state.location.publicHref, window.location.origin)
    destination.searchParams.delete('queryPlayground')
    if (open) destination.searchParams.set('queryPlayground', 'true')
    if (!open && missingRoute) destination.pathname = `${dashboardBasePath}/`
    void router.navigate({
      href: destination.pathname + destination.search + destination.hash,
      state: { ...historyState, queryPlaygroundOrigin: open ? { href, index: historyState.__TSR_index } : undefined },
      replace: !open, resetScroll: false,
    })
  }

  const scope = getLocaleScope(bootstrap.data, currentMatch, readLocaleSearch(rawSearch))
  // The locale switcher observes editor data without replacing the shared refetch function.
  const observedDocument = useQuery({
    ...(scope.model && (scope.documentId || scope.singleton)
      ? documentOptions(client, scope.model.id, scope.documentId, scope.activeLocale, scope.stage,
          scope.model.localization !== 'none' && scope.selection === allLocaleOption)
      : { queryKey: documentKey(undefined, undefined, undefined, 'draft', false, false), queryFn: skipToken }),
    enabled: false,
  })
  const currentDocument = isUnavailableResource(observedDocument.error) ? undefined : observedDocument.data
  const { selection, lastLocale } = scope
  const hasLegacyLocale = Object.hasOwn(rawSearch, 'localeMode')
  const creating = currentMatch?.routeId === collectionCreateRoute.id
  useEffect(() => {
    if (!bootstrap.data || !selection) return
    const legacyAnchor = hasLegacyLocale && isContentLocale(bootstrap.data, rawSearch.locale) ? rawSearch.locale : undefined
    saveLocalePreference(selection, legacyAnchor ?? lastLocale)
    if (hasLegacyLocale || !creating && rawSearch.locale !== selection) {
      const url = new URL(router.state.location.publicHref, window.location.origin)
      url.searchParams.delete('localeMode')
      url.searchParams.set('locale', selection)
      void router.navigate({ href: url.pathname + url.search + url.hash, state: true, replace: true, resetScroll: false })
    }
  }, [bootstrap.data, selection, lastLocale, creating, hasLegacyLocale, rawSearch.locale, router])
  const pickLocale = (locale: string) => {
    if (locale === selection) return
    const url = new URL(router.state.location.publicHref, window.location.origin)
    url.searchParams.delete('localeMode')
    url.searchParams.set('locale', locale)
    if (currentMatch?.routeId === collectionIndexRoute.id || currentMatch?.routeId === contentHealthRoute.id || currentMatch?.routeId === trashRoute.id) {
      url.searchParams.delete('page')
    }
    void router.navigate({ href: url.pathname + url.search + url.hash, state: true, replace: true, resetScroll: false })
  }
  const openedId = currentDocument?.document?.id ?? (selection === allLocaleOption ? currentDocument?.workspace?.id : undefined)
  const sourceSearch = currentMatch?.search as SearchState | undefined
  const registry = useContext(DashboardNavigationContext)!
  const icons = useContext(DashboardModelIconsContext)
  const data = isUnavailableResource(bootstrap.error) ? undefined : bootstrap.data
  const developerUI = uiPlaygroundEnabled && Boolean(data?.workspaceIdentity)
  const workspace = useMemo(() => resolveWorkspaceNavigation(registry, data ?? unavailableBootstrap, extensions,
    pageContext(data, scope.stage, selection), developerUI, icons, t),
  [registry, data, extensions, scope.stage, selection, developerUI, icons, t])
  const routeId = currentMatch?.routeId
  const params = currentMatch?.params as { model?: string; id?: string; extension?: string; contribution?: string; _splat?: string } | undefined
  const page = routeId === localizationSettingsRoute.id ? registry.pages.find(candidate => candidate.path === settingsPath)
    : routeId === settingsSubpageRoute.id ? findSettingsSubpage(registry, params?._splat)
      : routeId === collectionIndexRoute.id && !scope.model ? registry.pages.find(candidate => candidate.path === '/' + params?.model) : undefined
  const currentRef: DashboardDestinationRef | undefined = routeId === mediaDetailRoute.id ? { system: 'media' } : scope.model ? { model: scope.model.id }
    : page ? { page: page.id }
      : (routeId === extensionRoute.id || routeId === extensionRecordRoute.id) && params?.extension && params.contribution ? { extension: params.extension, route: params.contribution }
        : routeId === homeRoute.id ? { system: 'home' }
          : routeId === mediaRoute.id ? { system: 'media' }
            : routeId === contentHealthRoute.id ? { system: 'health' }
              : routeId === trashRoute.id ? { system: 'trash' }
                : routeId === uiPlaygroundRoute.id ? { system: 'playground' } : undefined
  const currentKey = currentRef && dashboardDestinationKey(currentRef)
  const current = currentKey ? workspace.entries.get(currentKey) : undefined
  const inSettings = routeId === settingsSubpageRoute.id || (currentKey !== undefined && workspace.settings.has(currentKey))
  const nav = useDashboardNavigationState(workspacePreferenceScope(client.recoveryEndpoint, data?.workspaceIdentity), workspace.sections, inSettings ? undefined : current?.id)
  const settingsOrigin = inSettings ? historyState.settingsOrigin : undefined
  const originHref = settingsOrigin?.href
  const settingsBackHref = originHref === dashboardBasePath || originHref?.startsWith(`${dashboardBasePath}/`) ? originHref : undefined
  const editorialUrl = new URL(settingsBackHref ?? router.buildLocation({ to: dashboardRoutes.home }).publicHref, window.location.origin)
  const canRestoreSettingsOrigin = readLocaleSearch(Object.fromEntries(editorialUrl.searchParams)) === selection
  if (selection) {
    editorialUrl.searchParams.delete('localeMode')
    editorialUrl.searchParams.set('locale', selection)
  }
  const editorialHref = editorialUrl.pathname + editorialUrl.search + editorialUrl.hash

  function returnToEditorial() {
    const distance = historyState.__TSR_index - (settingsOrigin?.index ?? historyState.__TSR_index)
    if (settingsBackHref && canRestoreSettingsOrigin && distance > 0 && router.history.canGoBack()) {
      router.history.go(-distance)
    } else {
      void router.navigate({ href: editorialHref, replace: true })
    }
  }

  function targetFor(destination: WorkspaceDestination) {
    const collectionNavigation = destination.kind === 'model' && routeId === collectionIndexRoute.id &&
      scope.model && scope.model.id === destination.model && sourceSearch
      ? {
        model: destination.model,
        search: { ...sourceSearch, locale: selection, stage: scope.stage, translation: collectionTranslation(scope.model, sourceSearch.translation) },
        originPage: sourceSearch.page ?? 1, originIndex: historyState.__TSR_index, anchor: scope.activeLocale,
      } satisfies CollectionNavigation : undefined
    const target = destinationTarget(destination, { stage: scope.stage, locale: selection }, collectionNavigation)
    if ((destination.kind === 'page' || destination.kind === 'extension') && destination.settings) {
      return {
        ...target,
        state: { settingsOrigin: inSettings ? settingsOrigin : {
          href: router.state.location.publicHref,
          index: historyState.__TSR_index,
        } },
      }
    }
    return target
  }

  const navAttempt = useRef(0)
  function visit(entry: WorkspaceNavigationEntry, section?: string, occurrence?: string) {
    const target = targetFor(entry.value)
    const expected = router.buildLocation(target).pathname
    const attempt = ++navAttempt.current
    void router.navigate(target).then(() => {
      if ((entry.value.kind === 'page' || entry.value.kind === 'extension') && entry.value.settings) return
      if (attempt === navAttempt.current && router.state.location.pathname.replace(/\/$/, '') === expected.replace(/\/$/, '')) nav.select(section, occurrence)
    }, () => { /* Router owns navigation errors. */ })
  }
  const activeSection = workspace.sections.find(section => section.id === nav.activeId)
  const currentItems = activeSection?.items ?? workspace.items
  const occurrences = (items: readonly WorkspaceNavigationItem[]): string[] =>
    items.flatMap(item => [...(current && item.destination?.id === current.id ? [item.id] : []), ...occurrences(item.children)])
  const matches = occurrences(currentItems)
  const activeOccurrence = matches.find(id => id === nav.occurrence) ?? matches[0] ?? current?.id
  const onDocumentSubroute = routeId === documentRoute.id || routeId === collectionCreateRoute.id
  function navigationRows(items: readonly WorkspaceNavigationItem[], launch?: (open: () => void) => void): NavigationRow[] {
    return items.map(item => {
      const children = navigationRows(item.children, launch)
      const entry = item.destination
      const matches = item.id === activeOccurrence
      return {
        id: item.id, label: item.label, icon: item.icon, children, collapsible: item.collapsible,
        expandLabel: t('navigation.expandGroup', { label: item.label }),
        collapseLabel: t('navigation.collapseGroup', { label: item.label }),
        current: matches && !onDocumentSubroute,
        activeDescendant: matches && onDocumentSubroute || children.some(child => child.current || child.activeDescendant),
        ...(entry ? {
          href: router.buildLocation(targetFor(entry.value)).publicHref,
          onNavigate: () => {
            const open = () => visit(entry, activeSection?.id, item.id)
            if (launch) launch(open)
            else open()
          },
        } : {}),
      }
    })
  }
  useEffect(() => {
    function reveal(items: readonly WorkspaceNavigationItem[]): string[] | undefined {
      for (const item of items) {
        if (item.id === activeOccurrence) return []
        const descendants = reveal(item.children)
        if (descendants) return [item.id, ...descendants]
      }
    }
    const ancestors = reveal(currentItems)
    if (ancestors?.length) nav.reveal(ancestors)
  }, [pathname, activeOccurrence, activeSection?.id])

  const railItems = workspace.sections.flatMap(section => {
    const sameDestination = current && section.destinations.includes(current.id)
    const fallback = nav.sectionDestination(section)
    const entry = sameDestination ? current : fallback ? workspace.entries.get(fallback) : undefined
    if (!entry) return []
    return [{ id: section.id, label: section.label, icon: section.icon, current: section.id === nav.activeId,
      href: sameDestination ? router.state.location.publicHref : router.buildLocation(targetFor(entry.value)).publicHref,
      onNavigate: () => {
        if (sameDestination) { navAttempt.current++; nav.select(section.id) }
        else visit(entry, section.id)
      },
    }]
  })
  const rail = railItems.length ? <NavigationRail label={t('navigation.sections')} items={railItems} /> : undefined
  const mobileRail = railItems.length ? <NavigationRail label={t('navigation.sections')} items={railItems} horizontal /> : undefined

  const productivity = useDashboardProductivity({
    bootstrap: data, pathname, stage: scope.stage,
    surface: scope.documentId || scope.singleton ? 'document' : scope.model ? 'collection' : 'dashboard',
    model: scope.model, documentId: scope.documentId, openedId, locale: scope.activeLocale,
    allLocales: selection === allLocaleOption, navigationLocale: selection === allLocaleOption ? lastLocale : selection,
    destinations: workspace.searchDestinations,
    canFavorite: !creating && (!scope.singleton || Boolean(openedId)),
    navigate: destination => { void navigate(targetFor(destination)) },
  })
  const model = scope.model
  const trashCollection = routeId === trashRoute.id && scope.stage === 'draft'
    ? data?.models.find(item => item.id === rawSearch.model && supportsTrash(item))
    : undefined
  const breadcrumbCollection = routeId === documentRoute.id || creating ? model : trashCollection
  const locationName = routeId === mediaRoute.id || routeId === mediaDetailRoute.id ? t('media.title')
    : routeId === homeRoute.id ? undefined : current?.label
  let detail: string | undefined = trashCollection ? t('navigation.trash') : creating && model ? t('common.actions.create') : undefined
  if ((routeId === documentRoute.id || routeId === mediaDetailRoute.id) && scope.documentId && model) {
    const selectedValues = currentDocument?.workspace?.locales.find(item => item.locale === scope.activeLocale)?.values
    const documentTitle = currentDocument && getDocumentTitle(model, {
      ...currentDocument.workspace?.shared, ...selectedValues, ...currentDocument.document,
    })
    detail = documentTitle ?? t('editor.document.entity')
  }
  if (routeId === extensionRecordRoute.id && current) detail = t('editor.document.entity')
  useDashboardTitle(creating && model ? creationTitle(model, t) : detail ?? locationName, documentLanguage)
  if (!data) return <BootstrapState error={bootstrap.error} retrying={bootstrap.isFetching} />
  const origin = historyState.collectionNavigation
  const listContext = origin && breadcrumbCollection && origin.model === breadcrumbCollection.id
    ? origin : undefined
  const settingsTarget = targetFor({ kind: 'page', path: settingsPath.slice(1), settings: true })
  const settingsParents = page && routeId === settingsSubpageRoute.id ? registry.pages
    .filter(parent => parent.settings && parent.path !== settingsPath && page.path.startsWith(parent.path + '/'))
    .sort((left, right) => left.path.length - right.path.length)
    .flatMap(parent => {
      const entry = workspace.entries.get(dashboardDestinationKey({ page: parent.id }))
      return entry ? [entry] : []
    }) : []
  return <TooltipProvider>
    <div className="contents" ref={productivity.targetRef}>
    <WorkspaceMenuActions.Provider value={productivity.workspace}>
    <DashboardHomeContext.Provider value={{ bootstrap: data, preferences: productivity, destinations: workspace.entries }}>
    <Shell rail={Boolean(rail)} sidebarOpen={nav.sidebarOpen} onSidebarOpenChange={nav.setSidebarOpen} sidebar={(launch, onMobileOpenChangeComplete, mobileTriggerRef) => <Sidebar
      rail={rail} onMobileOpenChangeComplete={onMobileOpenChangeComplete} mobileTriggerRef={mobileTriggerRef}
      developerUI={developerUI} openQueries={playgroundScope ? () => changePlayground(true) : undefined}
      workspaceIdentity={data.workspaceIdentity}
      actorIdentity={data.authentication?.account?.email}
      theme={theme} onThemeChange={setTheme} favorites={productivity.favorites} recents={productivity.recents}
      rows={navigationRows(currentItems, launch)} expanded={nav.expanded} onToggle={nav.setExpanded}
      utilities={navigationRows(workspace.utilities, launch)}
      settings={inSettings ? {
        href: editorialHref,
        back: () => launch(returnToEditorial),
        groups: workspace.settingsGroups.map(({ group, items }) => ({
          id: group, label: t(`settings.groups.${group}`), rows: navigationRows(items, launch),
        })),
      } : undefined}
      mobileRail={mobileRail} search={productivity.palette} shortcuts={productivity.shortcuts} launch={launch} />}
      published={!inSettings && scope.stage === 'published'}
      breadcrumbs={<Breadcrumb aria-label={t('navigation.breadcrumb')} className="min-w-0 overflow-hidden max-[479px]:sr-only"><BreadcrumbList className="min-w-0 flex-nowrap gap-1.5 overflow-hidden">
        <BreadcrumbItem className={locationName || inSettings ? 'max-[479px]:sr-only' : 'min-w-0'}><BreadcrumbLink className="min-w-0 truncate" render={<Link to={dashboardRoutes.home} activeOptions={{ exact: true }} />}>{t('navigation.dashboard')}</BreadcrumbLink></BreadcrumbItem>
        {inSettings && <>
          <BreadcrumbSeparator className="max-[479px]:hidden" />
          <BreadcrumbItem className="max-[479px]:sr-only"><BreadcrumbLink render={<a href={router.buildLocation(settingsTarget).publicHref}
            onClick={event => navigateOnPlainClick(event, () => { void router.navigate(settingsTarget) })} />}>{t('navigation.settings')}</BreadcrumbLink></BreadcrumbItem>
          {settingsParents.map(entry => <Fragment key={entry.id}>
            <BreadcrumbSeparator className="max-[479px]:hidden" />
            <BreadcrumbItem className="max-[479px]:sr-only"><BreadcrumbLink render={<Link {...targetFor(entry.value)} activeOptions={{ exact: true }} />}>{entry.label}</BreadcrumbLink></BreadcrumbItem>
          </Fragment>)}
        </>}
        {(locationName || inSettings) && <>
          <BreadcrumbSeparator className="max-[479px]:hidden" />
          <BreadcrumbItem className="min-w-0 truncate">{routeId === mediaDetailRoute.id
            ? <BreadcrumbLink className="min-w-0 truncate" render={<Link to={dashboardRoutes.media} search={normalizeMediaView(rawSearch)} />}>{locationName}</BreadcrumbLink>
            : routeId === extensionRecordRoute.id && current
              ? <BreadcrumbLink render={<Link {...targetFor(current.value)} />}>{locationName}</BreadcrumbLink>
            : breadcrumbCollection ? <BreadcrumbLink className="min-w-0 truncate" render={<Link to={dashboardRoutes.model} params={{ model: breadcrumbCollection.id }}
              search={listContext ? { ...listContext.search, page: listContext.originPage, locale: selection } : { locale: selection, stage: scope.stage }}
              onClick={event => {
                if (listContext?.originIndex === undefined || listContext.search.locale !== selection || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
                const distance = historyState.__TSR_index - listContext.originIndex
                if (distance > 0 && router.history.canGoBack()) {
                  event.preventDefault()
                  router.history.go(-distance)
                }
            }} />}>{trashCollection?.labels?.plural ?? breadcrumbCollection.label}</BreadcrumbLink> : <BreadcrumbPage className="min-w-0 truncate">{locationName ?? t('errors.pageNotFound')}</BreadcrumbPage>}</BreadcrumbItem>
        </>}
        {detail && <><BreadcrumbSeparator className="max-[479px]:hidden" /><BreadcrumbItem className="min-w-0 truncate"><BreadcrumbPage className="min-w-0 truncate">{detail}</BreadcrumbPage></BreadcrumbItem></>}
      </BreadcrumbList></Breadcrumb>}>
      <InjectionZone name="application.header" context={{ stage: scope.stage, model: scope.model?.id, locale: selection }} />
      <TeamActivity />
      <DashboardView name="NotificationBell" />
      <InjectionZone name="application.utilities" context={{ stage: scope.stage, model: scope.model?.id, locale: selection }} />
      {!inSettings && <div hidden data-dashboard-perspective><PerspectiveSwitcher scope={scope} onPick={!scope.model && (routeId === contentHealthRoute.id || routeId === homeRoute.id) ? stage => {
          if (routeId === contentHealthRoute.id) void navigate({ to: dashboardRoutes.health, search: { ...rawSearch, stage, page: 1 } })
          else void navigate({ to: dashboardRoutes.home, search: { stage, locale: selection } })
        } : undefined} /></div>}
      <LocaleSwitcher bootstrap={data} selection={selection} document={currentDocument} onPick={pickLocale} />
    </Shell>
    </DashboardHomeContext.Provider>
    </WorkspaceMenuActions.Provider>
    </div>
    {QueryPlayground && playgroundOpen && playgroundScope && <Suspense fallback={<div role="status" className="sr-only">{t('developer.queryPlayground.loading')}</div>}>
      <QueryPlayground key={playgroundScope} scope={playgroundScope} holder={sessionHolder} client={client} onClose={() => changePlayground(false)}
        restoreFocus={event => {
          if (playgroundOpener.current?.isConnected) {
            event.preventDefault()
            playgroundOpener.current.focus({ preventScroll: true })
          }
        }} />
    </Suspense>}
    {playgroundOpen && !playgroundScope && <div role="status" className="sr-only">{t('developer.queryPlayground.unavailable')}</div>}
    <InjectionZone name="application.overlays" />
    <CommandPalette {...productivity.overlay} />
    <Toaster theme={theme} />
  </TooltipProvider>
}

function destinationTarget(destination: WorkspaceDestination, search: Pick<SearchState, 'stage' | 'locale'>, collectionNavigation?: CollectionNavigation) {
  switch (destination.kind) {
    case 'home': return { to: dashboardRoutes.home, search }
    case 'media': return { to: dashboardRoutes.media, search: { ...search, stage: 'draft' as const } }
    case 'asset': return { to: dashboardRoutes.mediaDetail, params: { id: dashboardMediaId(destination.model, destination.id) }, search: { ...search, stage: 'draft' as const } }
    case 'health': return { to: dashboardRoutes.health, search }
    case 'trash': return { to: dashboardRoutes.trash, search: { ...search, stage: 'draft' as const } }
    case 'playground': return { to: dashboardRoutes.playground, search }
    case 'page':
      if (destination.settings && '/' + destination.path === dashboardRoutes.settings) return { to: dashboardRoutes.settings, search }
      if (destination.settings && destination.path.startsWith('settings/')) {
        return { to: dashboardRoutes.settingsSubpage, params: { _splat: destination.path.slice('settings/'.length) }, search }
      }
      return { to: dashboardRoutes.model, params: { model: destination.path }, search }
    case 'extension': {
      const [extension, contribution] = destination.path.split('/')
      return { to: dashboardRoutes.extension, params: { extension: extension!, contribution: contribution! }, search }
    }
    case 'model':
      return !destination.id || destination.singleton
        ? { to: dashboardRoutes.model, params: { model: destination.model }, search }
        : { to: dashboardRoutes.document, params: { model: destination.model, id: destination.id }, search, state: { collectionNavigation } }
  }
}

type SidebarSettings = {
  href: string
  back: () => void
  groups: readonly { id: string; label: string; rows: readonly NavigationRow[] }[]
}

const dottedDivider = 'bg-transparent bg-[linear-gradient(to_right,var(--border-base)_2px,transparent_2px)] bg-[length:4px_1px] bg-repeat-x bg-bottom'

function Sidebar({ developerUI, openQueries, theme, onThemeChange, favorites, recents, rows, utilities, settings, expanded, onToggle, rail, mobileRail, search, shortcuts, launch, onMobileOpenChangeComplete, mobileTriggerRef, workspaceIdentity, actorIdentity }: {
  favorites: readonly CommandEntry[]
  recents: readonly CommandEntry[]
  rows: readonly NavigationRow[]
  utilities: readonly NavigationRow[]
  settings?: SidebarSettings | undefined
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, value: boolean): void
  rail?: ReactNode
  mobileRail?: ReactNode
  search: CommandEntry
  shortcuts: CommandEntry
  launch?: ((open: () => void) => void) | undefined
  onMobileOpenChangeComplete(open: boolean): void
  mobileTriggerRef: RefObject<HTMLButtonElement | null>
  developerUI: boolean
  openQueries?: (() => void) | undefined
  theme: ThemePreference
  onThemeChange(theme: ThemePreference): void
  workspaceIdentity?: string | undefined
  actorIdentity?: string | undefined
}) {
  const { t, i18n } = useTranslation('dashboard')
  const branding = useDashboardBranding()
  const [layoutOpen, setLayoutOpen] = useState(false)
  const layoutOpener = useRef<HTMLButtonElement | null>(null)
  const dividerClass = `mx-0 h-px data-horizontal:w-auto ${dottedDivider}`
  const navLayoutId = (id: string) => `nav.x${Array.from(id, char => char.codePointAt(0)!.toString(16)).join('-')}`
  const customizableRows = rows.slice(0,198)
  const layoutDefinition: LayoutDefinition = {
    id: 'dashboard.sidebar', zones: [{ id: 'main' }],
    entries: [
      ...customizableRows.map(row => ({ id: navLayoutId(row.id), zone: 'main', required: true })),
      { id: 'favorites', zone: 'main', hideable: true },
      { id: 'recents', zone: 'main', hideable: true },
    ],
  }
  const layout = useDashboardLayout(layoutDefinition, workspaceIdentity, actorIdentity, entry => {
    if (entry.id === 'favorites') return t('productivity.favorites')
    if (entry.id === 'recents') return t('productivity.recents')
    return customizableRows.find(row => navLayoutId(row.id) === entry.id)?.label ?? entry.id
  }, t('navigation.layout.customizeSidebar'), { close: () => setLayoutOpen(false) })
  const openLayout = layout.available ? (opener: HTMLButtonElement | null) => {
    layoutOpener.current = opener
    layout.startEditing()
    setLayoutOpen(true)
  } : undefined
  const orderedNavigation = (layout.resolved.zones.main ?? []).map(entry => {
    if (entry.id.startsWith('nav.x')) {
      const row = rows.find(candidate => navLayoutId(candidate.id) === entry.id)
      return row ? <NavigationTree key={entry.id} rows={[row]} expanded={expanded} onToggle={onToggle} /> : null
    }
    if (entry.id === 'favorites') return favorites.length > 0 ? <SidebarMenu key={entry.id} className="mt-2">
      <SidebarMenuItem><div className="px-3 py-1.5 text-xs text-ui-fg-subtle">{t('productivity.favorites')}</div></SidebarMenuItem>
      {favorites.map(item => <SidebarMenuItem key={item.id}><SidebarMenuButton onClick={item.run}><Icon icon={dashboardIcons.action.favorite} /><span>{item.label}</span></SidebarMenuButton></SidebarMenuItem>)}
    </SidebarMenu> : null
    if (entry.id === 'recents') return recents.length > 0 ? <SidebarMenu key={entry.id} className="mt-2">
      <SidebarMenuItem><div className="px-3 py-1.5 text-xs text-ui-fg-subtle">{t('productivity.recents')}</div></SidebarMenuItem>
      {recents.map(item => <SidebarMenuItem key={item.id}><SidebarMenuButton onClick={item.run}><Icon icon={dashboardIcons.navigation.recent} /><span>{item.label}</span></SidebarMenuButton></SidebarMenuItem>)}
    </SidebarMenu> : null
    return null
  })
  return <><DashboardSidebar variant="inset" collapsible="offcanvas" rail={Boolean(rail)} mobileTriggerRef={mobileTriggerRef} side={i18n.dir() === 'rtl' ? 'right' : 'left'} dir={i18n.dir()}
    mobileLabel={settings ? t('settings.navigation') : t('navigation.primary')} mobileDescription={settings ? t('settings.navigationDescription') : t('navigation.navigationDescription')}
    onMobileOpenChangeComplete={onMobileOpenChangeComplete}>
    {settings ? <>
      <SidebarHeader role="region" aria-label={t('settings.returnToWorkspace')} className="shrink-0 gap-3 p-3 pb-0">
        <SidebarMenuButton className="cursor-pointer gap-2.5 text-base leading-6"
          render={<a href={settings.href} aria-label={t('settings.returnToWorkspace')}
            onClick={event => navigateOnPlainClick(event, settings.back)} />}>
          <Icon icon={dashboardIcons.navigation.back} size={18} className="text-ui-fg-subtle rtl:-scale-x-100" />
          <span>{t('navigation.settings')}</span>
        </SidebarMenuButton>
        <SidebarSeparator className={dividerClass} />
      </SidebarHeader>
      <SidebarContent>
        <ScrollArea className="flex-1" viewportProps={{ render: <nav aria-label={t('settings.navigation')} /> }}
          contentClassName="flex min-w-0 flex-col gap-3 p-3">
          <InjectionZone name="navigation.before" context={{ view: 'settings' }} />
          {settings.groups.map(group => <NavigationTree key={group.id} label={group.label}
            className="[&_[data-slot=sidebar-menu-button]_svg]:size-[18px]"
            rows={group.rows} expanded={expanded} onToggle={onToggle} />)}
        </ScrollArea>
      </SidebarContent>
    </> : <>
      <SidebarHeader role="region" aria-label={branding.name} className="shrink-0 gap-3 p-3 pb-0 group-data-[collapsible=icon]:gap-2 group-data-[collapsible=icon]:px-2">
        <Link to={dashboardRoutes.home} aria-label={branding.name}
          className="flex min-h-12 w-full min-w-0 items-center rounded-md text-ui-fg-base outline-hidden focus-visible:ring-3 focus-visible:ring-ui-border-interactive group-data-[collapsible=icon]:min-h-8 group-data-[collapsible=icon]:justify-center">
          <span className="flex w-full min-w-0 items-center overflow-hidden group-data-[collapsible=icon]:hidden [&>[data-slot=dashboard-wordmark]]:block [&>[data-slot=dashboard-wordmark]]:h-auto [&>[data-slot=dashboard-wordmark]]:w-full [&>[data-slot=dashboard-wordmark]]:max-w-40 [&_svg:not([data-slot=dashboard-wordmark])]:h-6 [&_svg:not([data-slot=dashboard-wordmark])]:w-auto [&_img]:h-6 [&_img]:w-auto">{branding.logo}</span>
          <span className="hidden group-data-[collapsible=icon]:inline-flex" aria-hidden="true"><Icon icon={dashboardIcons.navigation.dashboard} /></span>
        </Link>
        <div className="flex flex-col gap-1.5">
          <SidebarSeparator className={dividerClass} />
          <SidebarSearch search={search} launch={launch} />
          <SidebarSeparator className={dividerClass} />
        </div>
        {mobileRail && <div className="md:hidden">{mobileRail}</div>}
      </SidebarHeader>
      <SidebarContent>
        <div className="flex min-h-0 min-w-0 flex-1">
          {rail && <div className="hidden h-full shrink-0 md:flex group-data-[collapsible=icon]:hidden">{rail}</div>}
          <ScrollArea className="flex-1" viewportProps={{ render: <nav aria-label={t('navigation.primary')} /> }}
            contentClassName="flex min-w-0 flex-col gap-1.5 p-3 group-data-[collapsible=icon]:px-2">
            <TagNavigation expanded={expanded} onToggle={onToggle}>
              <InjectionZone name="navigation.before" />
              {orderedNavigation}
              {rows.length > customizableRows.length && <NavigationTree rows={rows.slice(customizableRows.length)} expanded={expanded} onToggle={onToggle} />}
            </TagNavigation>
          </ScrollArea>
        </div>
      </SidebarContent>
    </>}
    <InjectionZone name="navigation.after" />
    <SidebarFooter className="shrink-0 gap-1.5 px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-0">
      {!settings && <InjectionZone name="navigation.utilities" />}
      {!settings && utilities.length > 0 && <nav aria-label={t('navigation.utilities')} className="grid gap-1.5">
        {utilities.map(row => <div key={row.id} className="grid gap-1.5">
          <SidebarSeparator className={dividerClass} />
          <NavigationTree rows={[row]} expanded={expanded} onToggle={onToggle} />
        </div>)}
      </nav>}
      <SidebarSeparator className={dividerClass} />
      <UserMenu developerUI={developerUI} openQueries={openQueries} openLayout={openLayout} theme={theme} onThemeChange={onThemeChange} shortcuts={shortcuts} launch={launch} />
      <InjectionZone name="navigation.footer" />
    </SidebarFooter>
  </DashboardSidebar>
  <Dialog open={layoutOpen} onOpenChange={open => {
    if (open || layout.saving) return
    layout.cancelEditing()
  }}>
    <DialogContent className="max-w-xl" finalFocus={() => {
      const opener = layoutOpener.current
      return opener?.isConnected && !opener.closest('[inert]') ? opener : mobileTriggerRef.current
    }}>
      <DialogHeader><DialogTitle>{t('navigation.layout.customizeSidebar')}</DialogTitle></DialogHeader>
      <DialogBody>{layout.editor}</DialogBody>
      {layout.actions && <DialogFooter>{layout.actions}</DialogFooter>}
    </DialogContent>
  </Dialog></>
}

// Adapted from Medusa v2.23.1 main-layout.tsx Searchbar.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
function SidebarSearch({ search, launch }: {
  search: CommandEntry
  launch?: ((open: () => void) => void) | undefined
}) {
  const formatAriaShortcut = useFormatForAria()
  const binding = search.shortcut
  const ariaShortcut = binding ? formatAriaShortcut(binding) : undefined
  const Glyph = search.icon
  return <SidebarMenu>
    <SidebarMenuItem>
      <SidebarMenuButton size="default" tooltip={search.label}
        aria-haspopup="dialog" aria-keyshortcuts={ariaShortcut} data-dashboard-search=""
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true })
          if (launch) launch(search.run)
          else search.run()
        }}>
        {Glyph && <Icon icon={Glyph} />}
        <span className="min-w-0 flex-1 truncate">{search.label}</span>
        {binding && <Shortcut shortcut={binding} className="flex shrink-0 items-center gap-1 group-data-[collapsible=icon]:hidden" />}
      </SidebarMenuButton>
    </SidebarMenuItem>
  </SidebarMenu>
}

// Adapted from Medusa v2.23.1 UserBadge, UserItem and ThemeToggle.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
function UserMenu({ theme, onThemeChange, shortcuts, launch, developerUI, openQueries, openLayout }: {
  developerUI: boolean
  openQueries?: (() => void) | undefined
  openLayout?: ((opener: HTMLButtonElement | null) => void) | undefined
  shortcuts: CommandEntry
  launch?: ((open: () => void) => void) | undefined
  theme: ThemePreference
  onThemeChange(theme: ThemePreference): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const languages = useContext(InterfaceLanguages)
  const client = useDashboardClient()
  const accountData = useBootstrap().data
  const avatar = accountData?.teamActivity?.find(person => person.id === accountData.workspaceIdentity)?.avatar
  const accountName = accountData?.authentication?.account?.name ?? t('preferences.localEditor')
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef<'shortcuts' | 'query' | 'layout' | undefined>(undefined)
  const accountMenuClass = 'p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5 [&_[role^=menuitem]]:text-[13px]'
  return <DropdownMenu>
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton className="h-11 gap-2.5 py-0 ps-1 rtl:has-[>svg:last-child]:pr-1"
          tooltip={accountName} render={<DropdownMenu.Trigger ref={trigger} />}>
          <Avatar className="size-7" fallback={accountName.slice(0, 2)}>{avatar && <AvatarImage alt="" src={client.avatarURL(avatar)} />}</Avatar>
          <Text as="span" size="xsmall" leading="compact" className="min-w-0 flex-1 truncate text-start">{accountName}</Text>
          <Icon icon={dashboardIcons.control.selector} className="pointer-events-none ms-auto text-ui-fg-subtle group-data-[collapsible=icon]:hidden" />
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
    <DropdownMenu.Content side="top" align="end" className={accountMenuClass + " w-(--anchor-width) min-w-32"}
      onCloseAutoFocus={event => {
        const action = pending.current
        pending.current = undefined
        const opener = trigger.current
        const open = action === 'layout' && openLayout ? () => openLayout(opener)
          : action === 'query' ? openQueries : action === 'shortcuts' ? () => shortcuts.run() : undefined
        if (!open) return
        event.preventDefault()
        opener?.focus({ preventScroll: true })
        if (launch) launch(open)
        else open()
      }}>
      <div className="flex items-center gap-x-3 overflow-hidden px-2 py-1">
        <Avatar size="small" fallback={accountName.slice(0, 2)} aria-hidden={true}>{avatar && <AvatarImage alt="" src={client.avatarURL(avatar)} />}</Avatar>
        <div className="min-w-0">
          <Text size="small" leading="compact" className="truncate text-[13px]">{accountName}</Text>
        </div>
      </div>
      <DropdownMenu.Separator />
      <DropdownMenu.Item asChild><Link to={dashboardRoutes.model} params={{ model: 'account' }}><Icon icon={dashboardIcons.navigation.account} />{t('account.title')}</Link></DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => { void client.signOut().catch(() => undefined).then(() => window.dispatchEvent(new Event('aonida-auth-required'))) }}><Icon icon={dashboardIcons.action.logout} />{t('auth.signOut')}</DropdownMenu.Item>
      <DropdownMenu.Separator />
      {openLayout && <DropdownMenu.Item onSelect={() => { pending.current = 'layout' }}>
        <Icon icon={dashboardIcons.control.sidebar} />
        {t('navigation.layout.customizeSidebar')}
      </DropdownMenu.Item>}
      <DropdownMenu.Item onSelect={() => { pending.current = 'shortcuts' }}>
        {shortcuts.icon && <Icon icon={shortcuts.icon} />}{shortcuts.label}
      </DropdownMenu.Item>
      {(developerUI || openQueries) && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger><Icon icon={dashboardIcons.navigation.developer} />{t('developer.menu')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={accountMenuClass}>
          {developerUI && <DropdownMenu.Item asChild><Link to={dashboardRoutes.playground}><Icon icon={dashboardIcons.navigation.playground} />{t('navigation.playground')}</Link></DropdownMenu.Item>}
          {openQueries && <DropdownMenu.Item onSelect={() => { pending.current = 'query' }}><Icon icon={dashboardIcons.navigation.query} />{t('developer.queryPlayground.title')}</DropdownMenu.Item>}
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
      <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger>
          <Icon icon={dashboardIcons.navigation.theme} />{t('preferences.theme')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={accountMenuClass}>
          <DropdownMenu.RadioGroup value={theme}>
            {([['system', t('preferences.system')], ['light', t('preferences.light')], ['dark', t('preferences.dark')]] as const).map(([value, label]) => {
              const ThemeIcon = dashboardIcons.navigation[value]
              return <DropdownMenu.RadioItem key={value} value={value} onSelect={event => {
                event.preventDefault()
                onThemeChange(value)
              }}><Icon icon={ThemeIcon} />{label}</DropdownMenu.RadioItem>
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>
      {Object.keys(languages).length > 1 && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger><Icon icon={dashboardIcons.localization.language} />{t('preferences.language')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={accountMenuClass}>
          <DropdownMenu.RadioGroup value={i18n.language} onValueChange={language => {
            if (Object.hasOwn(languages, language)) saveDashboardLanguage(i18n, client.recoveryEndpoint, language)
          }}>
            {Object.entries(languages).map(([language, metadata]) =>
              <DropdownMenu.RadioItem key={language} value={language} lang={language}><Icon icon={dashboardIcons.localization.language} />{dashboardLanguageLabel(language, metadata)}</DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
    </DropdownMenu.Content>
  </DropdownMenu>
}

function HeaderPattern() {
  const { t, i18n } = useTranslation('dashboard')
  const [locale, setLocale] = useState<string>()
  const [stage, setStage] = useState<'draft' | 'published'>('draft')
  const model: DashboardModel = { id: 'fixture-story', label: t('developer.uiPlayground.storyModel'), singleton: false, publishing: true, localization: 'field', fields: [] }
  const fixtureLocales = [
    { code: 'en', flag: 'GB' }, { code: 'pl', flag: 'PL' }, { code: 'de' }, { code: 'pt-BR', flag: 'BR' },
  ].map(item => ({ ...item, label: localeName(item.code, undefined, i18n.language), direction: 'ltr' as const }))
  const data: DashboardBootstrap = {
    models: [model], locales: fixtureLocales.map(locale => locale.code), defaultLocale: 'en',
    localeMetadata: Object.fromEntries(fixtureLocales.map(({ code, ...metadata }) => [code, metadata])),
    project: { initialized: true, projectName: 'UI Playground', defaultLocale: 'en', initializedAt: '2000-01-01T00:00:00.000Z', locales: fixtureLocales, modelLocaleSelections: [] },
    projectInitialized: true, setupAvailable: false,
  }
  const scope = { model, singleton: false, selection: locale ?? data.defaultLocale, activeLocale: locale === allLocaleOption ? data.defaultLocale : locale ?? data.defaultLocale, stage }
  return <section className="col-span-full min-w-0">
    <Heading level="h2">{t('developer.uiPlayground.header')}</Heading>
    <Topbar published={stage === 'published'} navigation={<Text size="small">{t('navigation.dashboard')}</Text>}>
      <PerspectiveSwitcher scope={scope} onPick={setStage} />
      <LocaleSwitcher bootstrap={data} selection={scope.selection} onPick={setLocale} />
    </Topbar>
    <DashboardView name="LocalePreview" />
  </section>
}

function UIPlaygroundRoute(): UI {
  const { t } = useTranslation('dashboard')
  const enabled = useContext(UIPlaygroundContext)
  const client = useDashboardClient()
  const bootstrap = useBootstrap()
  if (!enabled || !bootstrap.data?.workspaceIdentity || isUnavailableResource(bootstrap.error)) return <NotFound title={t('errors.pageNotFound')} detail={t('developer.uiPlayground.disabled')} />
  return <Suspense fallback={<PendingPage />}><DashboardView name="UIPlayground" key={bootstrap.data.workspaceIdentity} client={client} workspaceIdentity={bootstrap.data.workspaceIdentity} headerPattern={<HeaderPattern />} /></Suspense>
}

function BootstrapState({ error, retrying = false }: { error: Error | null; retrying?: boolean }): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  return <div className="w-full">{error ? <ErrorPanel title={t('errors.unavailable')} error={error} retrying={retrying} retry={() => void queryClient.invalidateQueries({ queryKey: ['dashboard', 'bootstrap'] })} /> : <div role="status" aria-label={t('common.status.loading')} className="mx-auto grid max-w-[1600px] gap-4">
    <Skeleton className="h-8 w-40 max-w-full" /><Skeleton className="h-5 w-72 max-w-full" />
  </div>}</div>
}

function findSettingsSubpage(registry: ReturnType<typeof compileDashboardNavigation> | null, path: string | undefined) {
  const subpath = path?.replace(/\/$/, '')
  return subpath ? registry?.pages.find(page => page.settings && page.path === `${settingsPath}/${subpath}`) : undefined
}

function SettingsSubpage(): UI {
  const { _splat } = settingsSubpageRoute.useParams()
  const { stage = 'draft', locale } = settingsSubpageRoute.useSearch()
  const registry = useContext(DashboardNavigationContext)
  const { data, error } = useBootstrap()
  const page = findSettingsSubpage(registry, _splat)
  if (!data || isUnavailableResource(error) || !page || page.available?.(pageContext(data, stage, locale)) === false) return <DashboardNotFound />
  return <Suspense fallback={<PendingPage />}><page.component key={page.id} /></Suspense>
}

function ExtensionRoute(): UI {
  const { extension, contribution } = extensionRoute.useParams()
  const { stage, locale } = extensionRoute.useSearch()
  return <ExtensionView {...{ extension, contribution, stage, locale }} />
}

function ExtensionRecordRoute(): UI {
  const { extension, contribution, recordId } = extensionRecordRoute.useParams()
  const { stage, locale } = extensionRecordRoute.useSearch()
  if (!isDocumentId(recordId)) return <DashboardNotFound />
  return <ExtensionView {...{ extension, contribution, recordId, stage, locale }} />
}

function ExtensionView({ extension, contribution, recordId, stage, locale }: {
  extension: string; contribution: string; recordId?: string; stage: 'draft' | 'published'; locale: string | undefined
}): UI {
  const extensions = useContext(DashboardExtensionsContext)
  const { data, error } = useBootstrap()
  const route = extensions.find(item => item.id === extension)?.routes?.find(item => item.id === contribution)
  if (!data || isUnavailableResource(error) || !route || route.available?.(pageContext(data, stage, locale)) === false) return <DashboardNotFound />
  const key = JSON.stringify([extension, contribution, recordId, data.sessionRow, data.accessScope])
  if (recordId && !route.record) return <DashboardNotFound />
  return <Suspense fallback={<PendingPage />}>{recordId && route.record
    ? <route.record key={key} documentId={recordId} />
    : <route.component key={key} />}</Suspense>
}

function HomeView(): UI {
  const { home: Home } = useContext(DashboardConfigurationContext)
  const workspace = useContext(DashboardHomeContext)
  const { stage = 'draft', locale } = homeRoute.useSearch()
  const navigate = homeRoute.useNavigate()
  const router = useRouter<DashboardRouterInstance>()
  if (Home) return <Suspense fallback={<PendingPage />}><Home /></Suspense>
  if (!workspace) return null
  const { selection } = resolveLocaleScope(workspace.bootstrap, undefined, locale)
  const context = { stage, locale: selection, view: 'home' }
  return <><InjectionZone name="home.before" context={context} />
    <InjectionZone name="home.main" context={context} />
    <DashboardView name="EditorialHome" {...workspace} stage={stage} locale={selection}
    onCreate={model => {
      if (!workspace.bootstrap.models.some(item => item.id === model && item.lifecycle?.actions?.create !== false && item.access?.create !== false)) return
      if (router.history.location.href !== router.state.location.publicHref ||
        router.state.matches.at(-1)?.routeId !== homeRoute.id) return
      void navigate({ to: dashboardRoutes.create, params: { model }, search: { locale: selection, stage: 'draft' },
        state: { collectionCreateFrom: router.state.location.pathname } })
    }}
    onEditorialEntry={(entry, singleton, mode) => void navigate(destinationTarget({
      kind: 'model', model: entry.model, id: entry.id, singleton,
    }, { locale: selection, stage: mode === 'published' ? 'published' : 'draft' }))}
    onSavedView={(model, search) => void navigate({ to: dashboardRoutes.model, params: { model },
      search: { ...search, locale: selection, stage, page: 1 } })} />
    <InjectionZone name="home.after" context={context} /></>
}

const localeOption = (code: string) => `locale:${code}`

type LocaleScope = {
  model?: DashboardModel | undefined
  documentId?: string | undefined
  singleton: boolean
  activeLocale?: string | undefined
  selection?: string | undefined
  lastLocale?: string | undefined
  stage: 'draft' | 'published'
}

function LocaleSwitcher({ bootstrap, selection, document, onPick }: { bootstrap: DashboardBootstrap; onPick(locale: string): void; selection?: string | undefined; document?: DashboardDocumentResult | undefined }): UI {
  const { t, i18n } = useTranslation('dashboard')
  const locales = bootstrap.locales
  if (!locales.length) return null
  const current = isContentLocale(bootstrap, selection) ? selection : undefined
  const selected = selection === allLocaleOption ? allLocaleOption : current ? localeOption(current) : null
  const metadata = bootstrap.localeMetadata
  const pick = (value: string): void => {
    const all = value === allLocaleOption
    const option = value.slice('locale:'.length)
    if (!all && (!value.startsWith('locale:') || !locales.includes(option))) return
    onPick(all ? allLocaleOption : option)
  }
  const allLanguages = t('localization.allLocales')
  const chooseLocale = t('localization.chooseModelLocale')
  const label = (name: string, flagUrl?: string, wrap = false) => <span className="flex min-w-0 items-center gap-2">
    {flagUrl
      ? <img src={flagUrl} alt="" width={15} height={10} className="h-2.5 w-[15px] shrink-0 rounded-[1px] outline outline-ui-fg-base/20" />
      : <Icon icon={dashboardIcons.localization.language} size={14} />}
    <span className={wrap ? 'min-w-0 wrap-anywhere whitespace-normal' : 'min-w-0 truncate'}>{name}</span>
  </span>
  const selectedLabel = selected === allLocaleOption ? allLanguages : current ? localeName(current, metadata, i18n.language) : chooseLocale
  const itemClass = 'min-h-9 py-1.5 ps-3 focus:bg-ui-fg-base/5 data-highlighted:bg-ui-fg-base/5 data-selected:bg-ui-fg-base/5 data-selected:text-ui-fg-base [&>span:first-child]:min-w-0 [&>span:first-child]:shrink'
  return <Select value={selected} onValueChange={pick}>
    <Tooltip content={<span className="wrap-anywhere">{selectedLabel}</span>}>
      <Select.Trigger className="w-22 min-w-20 gap-1.5 px-2 text-xs data-[size=default]:h-9 min-[360px]:w-28 min-[400px]:w-32 sm:w-52 sm:gap-2 sm:px-3 sm:text-sm"
        aria-label={t('localization.contentLocale', { locale: selectedLabel })}>
        <Select.Value className="min-w-0 overflow-hidden text-start">
          {label(selectedLabel, selected !== allLocaleOption && current ? metadata?.[current]?.flagUrl : undefined)}
        </Select.Value>
      </Select.Trigger>
    </Tooltip>
    <Select.Content align="end"
      className="min-w-0 max-w-(--available-width) border border-ui-border-base p-1 ring-0">
      <Select.Item value={allLocaleOption} textValue={allLanguages} className={itemClass}>
        {label(allLanguages, undefined, true)}
      </Select.Item>
      <Select.Separator className={`mx-1 ${dottedDivider}`} />
      {groupedLocales(locales, metadata).map(code => {
        const name = localeName(code, metadata, i18n.language)
        const variant = document?.workspace?.locales.find(item => item.locale === code)
        const status = variant?.status
        return <Select.Item key={code} value={localeOption(code)} textValue={name} className={itemClass}>
          <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {label(name, metadata?.[code]?.flagUrl, true)}
            {variant?.coverage && <span className="text-xs">{t('editor.document.coverageShort', { ...variant.coverage })}</span>}
            {status && <span className="shrink-0 text-xs text-ui-fg-subtle">{t(`common.status.${status}`)}</span>}
          </span>
        </Select.Item>
      })}
    </Select.Content>
  </Select>
}

function PerspectiveSwitcher({ scope, onPick }: { onPick?: ((stage: 'draft' | 'published') => void) | undefined; scope: LocaleScope }): UI {
  const { t } = useTranslation('dashboard')
  const navigate = useNavigate()
  const router = useRouter<DashboardRouterInstance>()
  const model = scope.model
  if (!model?.publishing && !onPick) return null
  const change = (stage: 'draft' | 'published'): void => {
    const context = { locale: scope.selection, stage }
    if (stage === scope.stage) return
    if (onPick) { onPick(stage); return }
    if (!model) return
    if (scope.documentId) void navigate({ to: dashboardRoutes.document, params: { model: model.id, id: scope.documentId }, search: context,
      state: { collectionNavigation: router.state.location.state.collectionNavigation } })
    else void navigate({ to: dashboardRoutes.model, params: { model: model.id },
      search: (old: SearchState) => scope.singleton ? context : { ...old, ...context, page: 1 } })
  }
  const segmentClass = 'inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-2.5 max-[360px]:px-1.5 text-xs text-ui-fg-subtle transition-colors hover:text-ui-fg-base focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-border-interactive data-checked:bg-ui-button-neutral-pressed data-checked:text-ui-fg-base motion-reduce:transition-none sm:px-3 sm:text-sm dark:data-checked:bg-ui-bg-base'
  return <RadioGroup className="inline-flex h-8 w-fit shrink-0 items-stretch rounded-full border border-ui-border-base bg-ui-bg-base dark:bg-ui-bg-subtle"
    aria-label={t('publishing.perspective')} value={scope.stage} onValueChange={change}>
    <Radio.Root value="draft" className={segmentClass}>{t('publishing.allContent')}</Radio.Root>
    <Radio.Root value="published" className={segmentClass}>{t('common.status.published')}</Radio.Root>
  </RadioGroup>
}

function getLocaleScope(bootstrap: DashboardBootstrap | undefined, route: DashboardRouterInstance['state']['matches'][number] | undefined, locale?: string): LocaleScope {
  const params = route?.params as { model?: string; id?: string } | undefined
  const search = route?.search as SearchState | undefined
  const stage = search?.stage ?? 'draft'
  const asset = route?.routeId === mediaDetailRoute.id ? parseDashboardMediaId(params?.id) : undefined
  const model = bootstrap?.models.find(item => item.id === (asset?.model ?? params?.model) && modelInPerspective(item, stage) && (!asset || item.upload))
  const rawId = asset?.id ?? params?.id
  const documentId = isDocumentId(rawId) ? rawId : undefined
  const singleton = Boolean(model?.singleton && route?.routeId === collectionIndexRoute.id)
  return { model, ...(documentId ? { documentId } : {}), singleton, ...resolveLocaleScope(bootstrap, model, locale), stage }
}

function readTheme(): ThemePreference { try { const value = localStorage.getItem('tbd-studio-theme'); return value === 'light' || value === 'dark' ? value : 'system' } catch { return 'system' } }
function positive(value: unknown): number | undefined { const parsed = Number(value); return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined }
function isStringRecord(value: unknown): value is Readonly<Record<string, string>> { return isRecord(value) && Object.values(value).every(item => typeof item === 'string') }

import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Separator } from '../components/ui/separator.js'
import { MediaEditorContext } from '../modules/media/media-editor-slot.js'
import { Shortcut } from '../components/shortcut.js'
import { DashboardPrompts } from '../components/dashboard-prompt.js'
import { isUnavailableResource, modelInPerspective } from '../core/workspace/workspace-access.js'
import { I18nextProvider, useTranslation } from 'react-i18next'
import { createDashboardI18n, dashboardLanguageLabel, registerDashboardResources, saveDashboardLanguage } from '../i18n/runtime.js'
import type { i18n } from 'i18next'
import type { DashboardI18nResources } from '../i18n/types.js'
import { ContentHealthRoute, TrashRoute } from '../modules/content/content-integrity-routes.js'
import { allLocaleOption, isContentLocale, readLocaleSearch, resolveLocaleScope, saveLocalePreference } from '../core/workspace/locale-scope.js'
import { humanize, isRecord } from '../components/dashboard-format.js'
import { ErrorPanel, NotFound } from '../components/dashboard-states.js'
import { DashboardClientContext, bootstrapKey, bootstrapOptions, createDashboardQueryClient, collectionTranslation, documentKey, prefetchCollection, prefetchDocument, prefetchMedia, useBootstrap, useDashboardClient } from '../core/api/dashboard-queries.js'
import type { CollectionNavigation, DashboardRouteContext, SearchState } from '../core/api/dashboard-queries.js'
import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, MouseEvent, ReactNode } from 'react'
import { QueryClientProvider, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useFormatForAria } from '@tanstack/react-hotkeys'
import { Link, Outlet, RouterProvider, createRootRouteWithContext, createRoute, createRouter, retainSearchParams, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { IconCircleHalf2 as CircleHalfSolid, IconCode as Code, IconDots as EllipsisHorizontal, IconWorld as GlobeEurope, IconChevronRight as ChevronRight, IconClock as Clock, IconStar as Star } from '@tabler/icons-react'
import { Toaster } from 'sonner'
import { cn as clx } from 'cn'
import { Avatar } from '../components/ui/avatar.js'
import { Button } from '../components/ui/button.js'
import { Button as IconButton } from '../components/ui/button.js'
import { DropdownMenu } from "../components/ui/dropdown-menu.js"
import { Select } from "../components/ui/select.js"
import { Tooltip, TooltipProvider } from "../components/ui/tooltip.js"
import { Heading } from '../components/ui/typography.js'
import { Text } from '../components/ui/typography.js'
import { Skeleton } from '../components/ui/skeleton.js'
import { DashboardClient } from '../core/api/client.js'
import { DashboardErrorBoundary, DashboardRouteError } from '../components/dashboard-error.js'
import type { DashboardBootstrap, DashboardDocumentResult, DashboardModel } from '@aonida/backend/dashboard-contract'
import { DashboardAuthRequiredError } from '@aonida/backend/dashboard-contract'
import type { RichTextFeatureDefinition } from '@aonida/backend/browser'
import { RichTextFeatureLoaderContext, RichTextFeaturesContext } from '../modules/content/rich-text-context.js'
import { LocaleLabel, localeName } from '../components/locale-label.js'
import { Shell, Topbar } from '../layouts/shell.js'
import { DashboardBrandingProvider, useDashboardBranding } from '../layouts/branding.js'
import type { DashboardBranding } from '../layouts/branding.js'
import { getDocumentTitle } from '../modules/content/editorial-components.js'
import { CollectionRoute, translationFilter } from '../modules/content/collection-route.js'
import { supportsTrash } from '@aonida/backend/dashboard-contract'

const unavailableBootstrap: DashboardBootstrap = {
  project: { initialized: false, locales: [], modelLocaleSelections: [] },
  projectInitialized: false,
  setupAvailable: false,
  locales: [],
  models: [],
}
import { CreateRoute } from '../modules/content/create-route.js'
import { DocumentRoute, SingletonRoute } from '../modules/content/document-route.js'
import { MediaDetailRoute, MediaLibraryRoute } from '../modules/media/media-route.js'
import { normalizeMediaView } from '../core/api/media-state.js'
import { DashboardExtensionsContext, DashboardModelIconsContext, registerDashboardExtensions } from '../core/extensions/dashboard-actions.js'
import type { DashboardActionIcon, DashboardExtension } from '../core/extensions/dashboard-actions.js'
import { InspectorExtensionsContext } from '../core/extensions/inspector-extensions.js'
import { CommandPalette } from '../modules/search/command-palette.js'
import type { CommandEntry } from '../core/extensions/dashboard-actions.js'
import { EditorialHome } from '../modules/home/dashboard-home.js'
import type { HomePreferences } from '../modules/home/dashboard-home.js'
import { WorkspaceMenuActions } from '../components/workspace-menu-actions.js'
import { useDashboardProductivity } from '../core/workspace/dashboard-productivity.js'
import type { WorkspaceDestination, WorkspaceNavigationEntry } from '../core/workspace/dashboard-productivity.js'
import { workspacePreferenceScope } from '../core/workspace/workspace-preferences.js'
import { AccountSettings } from '../modules/account/account-settings.js'
import { AuthenticationFlow } from '../modules/authentication/authentication-screens.js'
import { OAuthConsent } from '../modules/authentication/oauth-consent.js'
import { LocalesSettings } from '../modules/localization/locales-settings.js'

import { dashboardBasePath, dashboardMediaId, dashboardRoutes, parseDashboardMediaId } from '../core/navigation/dashboard-routes.js'
import { compileDashboardNavigation, dashboardDestinationKey } from '../core/navigation/dashboard-navigation.js'
import type { DashboardDestinationRef, DashboardNavigation, DashboardPage } from '../core/navigation/dashboard-navigation.js'
import { NavigationRail, NavigationTree } from '../layouts/navigation-tree.js'
import type { NavigationRow } from '../layouts/navigation-tree.js'
import { useDashboardLayout } from '../core/layout/use-dashboard-layout.js'
import type { LayoutDefinition } from '../core/layout/types.js'
import { resolveWorkspaceNavigation } from '../core/navigation/dashboard-workspace-navigation.js'
import type { WorkspaceNavigationItem } from '../core/navigation/dashboard-workspace-navigation.js'
import { isDocumentId } from '@aonida/backend/browser'
import { useDashboardNavigationState } from '../core/navigation/dashboard-navigation-state.js'
import type { WorkspaceSession } from '../modules/query-playground/session.js'

const MediaEditor = lazy(() => import('../modules/media/media-editor.js').then(module => ({ default: module.MediaEditor })))
const QueryPlayground = lazy(() => import('../modules/query-playground/workspace.js'))

const UIPlayground = lazy(() => import('../modules/ui-playground/ui-playground.js').then(module => ({ default: module.UIPlayground })))

const UIPlaygroundContext = createContext(false)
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
  component: RootRoute,
  notFoundComponent: DashboardNotFound,
})
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: dashboardRoutes.home, component: HomeView })
const collectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.model,
  validateSearch: (search: Record<string, unknown>): SearchState => ({
    stage: search.stage === 'published' ? 'published' : 'draft',
    page: positive(search.page),
    publication: search.publication === 'draft' || search.publication === 'published' || search.publication === 'modified' ? search.publication : undefined,
    savedView: typeof search.savedView === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(search.savedView) ? search.savedView : undefined,
    translation: translationFilter(search.translation),
    q: typeof search.q === 'string' ? search.q : undefined,
    sort: typeof search.sort === 'string' ? search.sort : undefined,
    filters: isStringRecord(search.filters) ? search.filters : undefined,
  }),
  component: ModelRoute,
})
const collectionIndexRoute = createRoute({
  getParentRoute: () => collectionRoute,
  path: '/',
  loaderDeps: ({ search: { queryPlayground: _overlay, ...search } }) => search,
  loader: ({ context, params, deps, cause }) => {
    const model = context.queryClient.getQueryData<DashboardBootstrap>(bootstrapOptions(context.client).queryKey)?.models.find(item => item.id === params.model)
    if (model?.singleton) return prefetchDocument(context, params.model, undefined, deps)
    return prefetchCollection(context, params.model, deps, cause === 'stay')
  },
})
const collectionCreateRoute = createRoute({ getParentRoute: () => collectionRoute, path: 'create', component: CreateRoute })
const documentRoute = createRoute({
  getParentRoute: () => collectionRoute,
  path: '$id',
  loaderDeps: ({ search: { queryPlayground: _overlay, ...search } }) => search,
  loader: ({ context, params, deps }) => {
    if (isDocumentId(params.id)) return prefetchDocument(context, params.model, params.id, deps)
  },
  component: DocumentRoute,
})
const mediaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.media,
  validateSearch: normalizeMediaView,
  loaderDeps: ({ search }) => ({ ...normalizeMediaView(search), stage: search.stage }),
  loader: ({ context, deps }) => { if (deps.stage !== 'published') prefetchMedia(context, deps) },
  component: MediaLibraryRoute,
})
const mediaDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.mediaDetail,
  validateSearch: normalizeMediaView,
  component: MediaDetailRoute,
})
const contentHealthRoute = createRoute({
  getParentRoute: () => rootRoute, path: dashboardRoutes.health,
  validateSearch: (search: Record<string, unknown>) => ({
    stage: search.stage === 'published' ? 'published' as const : 'draft' as const,
    model: typeof search.model === 'string' ? search.model : undefined,
    page: positive(search.page),
    q: typeof search.q === 'string' ? search.q.slice(0, 200) : undefined,
    severity: search.severity === 'blocking' || search.severity === 'warning' ? search.severity : undefined,
  }),
  component: ContentHealthRoute,
})
const trashRoute = createRoute({
  getParentRoute: () => rootRoute, path: dashboardRoutes.trash,
  validateSearch: (search: Record<string, unknown>) => ({
    stage: search.stage === 'published' ? 'published' as const : 'draft' as const,
    model: typeof search.model === 'string' ? search.model : undefined,
    page: positive(search.page),
    q: typeof search.q === 'string' ? search.q.slice(0, 120) : undefined,
  }),
  component: TrashRoute,
})
const uiPlaygroundRoute = createRoute({ getParentRoute: () => rootRoute, path: dashboardRoutes.playground, component: UIPlaygroundRoute })
const extensionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: dashboardRoutes.extension,
  validateSearch: (search: Record<string, unknown>) => ({ stage: search.stage === 'published' ? 'published' as const : 'draft' as const }),
  component: ExtensionRoute,
})
const routeTree = rootRoute.addChildren([extensionRoute, homeRoute, mediaRoute, mediaDetailRoute, contentHealthRoute, trashRoute, uiPlaygroundRoute, collectionRoute.addChildren([collectionIndexRoute, collectionCreateRoute, documentRoute])])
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

declare module '@tanstack/react-router' {
  interface HistoryState {
    queryPlaygroundOrigin?: { href: string; index: number } | undefined
    mediaOrigin?: true | undefined
    collectionCreateFrom?: string | undefined
    collectionNavigation?: CollectionNavigation | undefined
  }
}

const noExtensions: readonly DashboardExtension[] = []
const noModelIcons: Readonly<Record<string, DashboardActionIcon>> = {}
const noPages: readonly DashboardPage[] = []
const accountPage: DashboardPage = { id: 'account-settings', path: '/account', label: 'Account', labelKey: 'account.title', component: AccountSettings }
const localeSettingsPage: DashboardPage = { id: 'settings-locales', path: '/settings', label: 'Settings', labelKey: 'settings.title', component: LocalesSettings }
const topbarLayout: LayoutDefinition = {
  id: 'dashboard.topbar', zones: [{ id: 'main' }], entries: [
    { id: 'perspective', zone: 'main', required: true },
    { id: 'locale', zone: 'main', required: true },
  ],
}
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

export function Dashboard({ apiBaseUrl, richTextFeatures = [], richTextFeatureLoader, uiPlayground = false, documentLanguage = false, extensions = noExtensions, modelIcons, pages = noPages, home, navigation, branding }: {
  readonly apiBaseUrl?: string | undefined
  readonly richTextFeatures?: readonly RichTextFeatureDefinition[]
  readonly richTextFeatureLoader?: (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined
  readonly uiPlayground?: boolean
  readonly documentLanguage?: boolean
  readonly extensions?: readonly DashboardExtension[]
  readonly modelIcons?: Readonly<Record<string, DashboardActionIcon>>
  readonly pages?: readonly DashboardPage[]
  readonly home?: ComponentType
  readonly navigation?: DashboardNavigation
  readonly branding?: DashboardBranding
}): UI {
  const [queryClient] = useState(createDashboardQueryClient)
  const [instance] = useState(createDashboardI18n)
  const configuration = useMemo(() => ({ home, navigation, pages }), [home, navigation, pages])
  return <DashboardBrandingProvider branding={branding}><I18nextProvider i18n={instance}>
    <DashboardErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <DashboardProvider apiBaseUrl={apiBaseUrl} richTextFeatures={richTextFeatures} richTextFeatureLoader={richTextFeatureLoader} uiPlayground={uiPlayground} extensions={extensions}>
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
  const branding = useDashboardBranding()
  const extensions = useContext(DashboardExtensionsContext)
  const uiPlayground = useContext(UIPlaygroundContext)
  const queryClient = useQueryClient()
  // A session that ends while the Dashboard is open brings the sign-in screen back instead of failing request by request.
  useEffect(() => {
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: bootstrapKey }) }
    window.addEventListener('aonida-auth-required', refresh)
    return () => window.removeEventListener('aonida-auth-required', refresh)
  }, [queryClient])
  useEffect(() => {
    if (!documentLanguage) return
    const previousTitle = document.title
    document.title = branding.name
    return () => { document.title = previousTitle }
  }, [branding.name, documentLanguage])
  const bootstrap = useQuery({ ...bootstrapOptions(client), retry: (count, error) => !(error instanceof DashboardAuthRequiredError) && count < 3 })
  const configuration = useContext(DashboardConfigurationContext)
  const models = bootstrap.data?.models
  const pages = useMemo(() => [...configuration.pages, localeSettingsPage, accountPage], [configuration.pages])
  const registry = useMemo(() => models ? compileDashboardNavigation({
    models, extensions, pages, home: configuration.home, navigation: configuration.navigation,
  }) : null, [models, extensions, pages, configuration.home, configuration.navigation])
  const moduleIds = bootstrap.data?.dashboardModules
  const allowed = useMemo(() => (moduleIds ?? []).flatMap(id => {
    const extension = extensions.find(item => item.id === id)
    return extension ? [extension] : []
  }), [extensions, moduleIds])
  const inspectors = useMemo(() => ({
    uiPlayground: uiPlayground && Boolean(bootstrap.data?.workspaceIdentity),
    extensions: allowed.flatMap(item => item.inspector ? [item.inspector] : []),
  }), [allowed, bootstrap.data?.workspaceIdentity, uiPlayground])
  if (bootstrap.error instanceof DashboardAuthRequiredError) return <AuthenticationFlow required={bootstrap.error} />
  if (!bootstrap.data || isUnavailableResource(bootstrap.error)) return <BootstrapState error={bootstrap.error} retrying={bootstrap.isFetching} />
  return <DashboardExtensionsContext.Provider value={allowed}>
    <InspectorExtensionsContext.Provider value={inspectors}>
      <DashboardNavigationContext.Provider value={registry}>
        <LocalizedDashboard instance={instance} resources={bootstrap.data.dashboardI18n} documentLanguage={documentLanguage} />
      </DashboardNavigationContext.Provider>
    </InspectorExtensionsContext.Provider>
  </DashboardExtensionsContext.Provider>
}

function LocalizedDashboard({ instance, resources, documentLanguage }: {
  instance: i18n; resources?: DashboardI18nResources | undefined; documentLanguage: boolean
}) {
  const client = useDashboardClient()
  const [initialResources] = useState(resources)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<Error>()
  useEffect(() => {
    let active = true
    void registerDashboardResources(instance, client.recoveryEndpoint, initialResources).then(
      () => { if (active) setReady(true) },
      cause => { if (active) setError(cause instanceof Error ? cause : new Error(String(cause))) },
    )
    return () => { active = false }
  }, [client, instance, initialResources])
  if (error) throw error
  if (!ready) return <BootstrapState error={null} />
  // A Remote MCP connection request opens the consent screen instead of the application shell.
  if (window.location.pathname.replace(/\/+$/, '').endsWith('/oauth/consent')) return <OAuthConsent />
  return <InterfaceLanguages.Provider value={initialResources?.languages ?? { en: {} }}>
    <DashboardLanguageRegion documentLanguage={documentLanguage} />
  </InterfaceLanguages.Provider>
}

function DashboardLanguageRegion({ documentLanguage }: { documentLanguage: boolean }) {
  const { t, i18n } = useTranslation('dashboard')
  const branding = useDashboardBranding()
  const language = i18n.language
  const direction = i18n.dir(language)
  const title = `${branding.name} · ${t('navigation.dashboard')}`
  useEffect(() => {
    if (!documentLanguage) return
    const root = document.documentElement
    const previousLanguage = root.lang
    const previousDirection = root.dir
    const previousTitle = document.title
    root.lang = language
    root.dir = direction
    document.title = title
    return () => { root.lang = previousLanguage; root.dir = previousDirection; document.title = previousTitle }
  }, [documentLanguage, language, direction, title])
  return <div className="contents rhea" lang={language} dir={direction}>
    <DirectionProvider direction={direction}><DashboardPrompts><DashboardRouter /></DashboardPrompts></DirectionProvider>
  </div>
}

function ModelRoute(): UI {
  const router = useRouter<DashboardRouterInstance>()
  const { model: segment } = collectionRoute.useParams()
  const routeId = useRouterState<DashboardRouterInstance, string | undefined>({ router, select: state => state.matches.at(-1)?.routeId })
  const { data, error } = useBootstrap()
  const registry = useContext(DashboardNavigationContext)
  const { stage = 'draft', locale } = collectionRoute.useSearch()
  const documentId = useRouterState<DashboardRouterInstance, string | undefined>({ router, select: state => state.matches.at(-1)?.params.id })
  const model = data?.models.find(candidate => candidate.id === segment)
  if (!data || isUnavailableResource(error)) return <DashboardNotFound />
  if (routeId === documentRoute.id) return model && !model.singleton && isDocumentId(documentId) ? <Outlet /> : <DashboardNotFound />
  if (model) {
    if (model.singleton && routeId !== collectionIndexRoute.id) return <DashboardNotFound />
    return model.singleton ? <SingletonRoute /> : <CollectionRoute />
  }
  if (routeId !== collectionIndexRoute.id) return <DashboardNotFound />
  const page = registry?.pages.find(candidate => candidate.path === '/' + segment)
  if (!page || page.available?.(pageContext(data, stage, locale)) === false) return <DashboardNotFound />
  return <Suspense fallback={<Skeleton className="h-72 w-full" />}><page.component key={page.id} /></Suspense>
}

function pageContext(bootstrap: DashboardBootstrap | undefined, stage: 'draft' | 'published', locale?: string) {
  const scope = resolveLocaleScope(bootstrap, undefined, locale)
  return { surface: 'dashboard' as const, stage, locale: scope.activeLocale,
    allLocales: scope.selection === allLocaleOption, canWrite: stage === 'draft' && bootstrap?.mutationsAllowed === true }
}

function DashboardNotFound(): UI {
  const { t } = useTranslation('dashboard')
  return <NotFound title={t('errors.pageNotFound')} detail={t('errors.unknownPage')} />
}

function DashboardProvider({ apiBaseUrl, richTextFeatures, richTextFeatureLoader, uiPlayground, extensions, children }: {
  apiBaseUrl?: string | undefined
  richTextFeatures: readonly RichTextFeatureDefinition[]
  richTextFeatureLoader?: (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined
  uiPlayground: boolean
  extensions: readonly DashboardExtension[]
  children: UI
}): UI {
  const [instance] = useState(() => new DashboardClient(apiBaseUrl))
  const registered = useMemo(() => registerDashboardExtensions(extensions), [extensions])
  return <DashboardClientContext.Provider value={instance}>
    <UIPlaygroundContext.Provider value={uiPlayground}>
      <DashboardExtensionsContext.Provider value={registered}>
        <RichTextFeatureLoaderContext.Provider value={richTextFeatureLoader}>
          <RichTextFeaturesContext.Provider value={richTextFeatures}>
            <MediaEditorContext.Provider value={MediaEditor}>{children}</MediaEditorContext.Provider>
          </RichTextFeaturesContext.Provider>
        </RichTextFeatureLoaderContext.Provider>
      </DashboardExtensionsContext.Provider>
    </UIPlaygroundContext.Provider>
  </DashboardClientContext.Provider>
}
function DashboardRouter() {
  const [router] = useState(createDashboardRouter)
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  return <RouterProvider router={router} context={{ client, queryClient }} />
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
  const router = useRouter<DashboardRouterInstance>()
  const navigate = useNavigate()
  const extensions = useContext(DashboardExtensionsContext)
  const uiPlaygroundEnabled = useContext(UIPlaygroundContext)
  const bootstrap = useBootstrap()
  const client = useDashboardClient()
  const topbar = useDashboardLayout(topbarLayout, bootstrap.data?.workspaceIdentity, bootstrap.data?.authentication?.account?.email, entry =>
    t(entry.id === 'perspective' ? 'publishing.perspective' : 'localization.locale'), t('navigation.layout.customizeTopbar'))
  const sessionHolder = useRef<WorkspaceSession | undefined>(undefined)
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
  const observedDocument = useQuery<DashboardDocumentResult>({
    queryKey: documentKey(scope.model?.id, scope.documentId, scope.activeLocale, scope.stage, scope.model?.localization !== 'none' && scope.selection === allLocaleOption, scope.singleton),
    queryFn: skipToken,
    enabled: false,
  })
  const currentDocument = isUnavailableResource(observedDocument.error) ? undefined : observedDocument.data
  const { selection, lastLocale } = scope
  const hasLegacyLocale = Object.hasOwn(rawSearch, 'localeMode')
  const localizedRoute = scope.model !== undefined && scope.model.localization !== 'none'
  const creating = currentMatch?.routeId === collectionCreateRoute.id
  useEffect(() => {
    if (!bootstrap.data || !selection) return
    const explicit = rawSearch.locale === allLocaleOption || isContentLocale(bootstrap.data, rawSearch.locale)
    if (localizedRoute || explicit) {
      const legacyAnchor = hasLegacyLocale && isContentLocale(bootstrap.data, rawSearch.locale) ? rawSearch.locale : undefined
      saveLocalePreference(selection, legacyAnchor ?? lastLocale)
    }
    if (hasLegacyLocale || !creating && localizedRoute && !explicit) {
      const url = new URL(router.state.location.publicHref, window.location.origin)
      url.searchParams.delete('localeMode')
      url.searchParams.set('locale', selection)
      void router.navigate({ href: url.pathname + url.search + url.hash, state: true, replace: true, resetScroll: false })
    }
  }, [bootstrap.data, selection, lastLocale, creating, hasLegacyLocale, localizedRoute, rawSearch.locale])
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
  const params = currentMatch?.params as { model?: string; id?: string; extension?: string; contribution?: string } | undefined
  const page = routeId === collectionIndexRoute.id && !scope.model ? registry.pages.find(candidate => candidate.path === '/' + params?.model) : undefined
  const currentRef: DashboardDestinationRef | undefined = routeId === mediaDetailRoute.id ? { system: 'media' } : scope.model ? { model: scope.model.id }
    : page ? { page: page.id }
      : routeId === extensionRoute.id && params?.extension && params.contribution ? { extension: params.extension, route: params.contribution }
        : routeId === homeRoute.id ? { system: 'home' }
          : routeId === mediaRoute.id ? { system: 'media' }
            : routeId === contentHealthRoute.id ? { system: 'health' }
              : routeId === trashRoute.id ? { system: 'trash' }
                : routeId === uiPlaygroundRoute.id ? { system: 'playground' } : undefined
  const current = currentRef ? workspace.entries.get(dashboardDestinationKey(currentRef)) : undefined
  const nav = useDashboardNavigationState(workspacePreferenceScope(client.recoveryEndpoint, data?.workspaceIdentity), workspace.sections, current?.id)

  function targetFor(destination: WorkspaceDestination) {
    const collectionNavigation = destination.kind === 'model' && routeId === collectionIndexRoute.id &&
      scope.model && scope.model.id === destination.model && sourceSearch
      ? {
        model: destination.model,
        search: { ...sourceSearch, locale: selection, stage: scope.stage, translation: collectionTranslation(scope.model, sourceSearch.translation) },
        originPage: sourceSearch.page ?? 1, originIndex: historyState.__TSR_index, anchor: scope.activeLocale,
      } satisfies CollectionNavigation : undefined
    const locale = destination.kind === 'model' && (selection !== allLocaleOption || destination.openMatchedLocale)
      ? destination.locale ?? selection : selection
    return destinationTarget(destination, { stage: scope.stage, locale }, collectionNavigation)
  }

  const navAttempt = useRef(0)
  function visit(entry: WorkspaceNavigationEntry, section?: string, occurrence?: string) {
    const target = targetFor(entry.value)
    const expected = router.buildLocation(target).pathname
    const attempt = ++navAttempt.current
    void router.navigate(target).then(() => {
      if (attempt === navAttempt.current && router.state.location.pathname.replace(/\/$/, '') === expected.replace(/\/$/, '')) nav.select(section, occurrence)
    }, () => { /* Router owns navigation errors. */ })
  }
  const activeSection = workspace.sections.find(section => section.id === nav.activeId)
  const currentItems = activeSection?.items ?? workspace.items
  const occurrences = (items: readonly WorkspaceNavigationItem[]): string[] =>
    items.flatMap(item => [...(current && item.destination?.id === current.id ? [item.id] : []), ...occurrences(item.children)])
  const matches = occurrences(currentItems)
  const activeOccurrence = matches.find(id => id === nav.occurrence) ?? matches[0]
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
    destinations: [...workspace.entries.values()],
    canFavorite: !creating && (!scope.singleton || Boolean(openedId)),
    navigate: destination => { void navigate(targetFor(destination)) },
  })
  if (!data) return <BootstrapState error={bootstrap.error} retrying={bootstrap.isFetching} />
  const model = scope.model
  const trashCollection = routeId === trashRoute.id && scope.stage === 'draft'
    ? data.models.find(item => item.id === rawSearch.model && supportsTrash(item))
    : undefined
  const breadcrumbCollection = routeId === documentRoute.id || creating ? model : trashCollection
  const locationName = currentRef && 'system' in currentRef && currentRef.system === 'home' ? undefined : current?.label
  let detail: string | undefined = trashCollection ? t('navigation.trash') : creating && model ? t('common.actions.create') : undefined
  if ((routeId === documentRoute.id || routeId === mediaDetailRoute.id) && scope.documentId && model) {
    const selectedValues = currentDocument?.workspace?.locales.find(item => item.locale === scope.activeLocale)?.values
    const documentTitle = currentDocument && getDocumentTitle(model, {
      ...currentDocument.workspace?.shared, ...selectedValues, ...currentDocument.document,
    })
    detail = documentTitle ?? t('editor.document.entity')
  }
  const origin = historyState.collectionNavigation
  const listContext = origin && breadcrumbCollection && origin.model === breadcrumbCollection.id
    ? origin : undefined
  return <TooltipProvider>
    <div className="contents" ref={productivity.targetRef}>
    <WorkspaceMenuActions.Provider value={productivity.workspace}>
    <DashboardHomeContext.Provider value={{ bootstrap: data, preferences: productivity, destinations: workspace.entries }}>
    <Shell rail={rail} sidebarOpen={nav.sidebarOpen} onSidebarOpenChange={nav.setSidebarOpen} sidebar={launch => <Sidebar
      developerUI={developerUI} openQueries={playgroundScope ? () => changePlayground(true) : undefined}
      workspaceIdentity={data.workspaceIdentity}
      actorIdentity={data.authentication?.account?.email}
      layoutSettings={topbar.editor}
      theme={theme} onThemeChange={setTheme} favorites={productivity.favorites} recents={productivity.recents}
      rows={navigationRows(currentItems, launch)} expanded={nav.expanded} onToggle={nav.setExpanded}
      mobileRail={mobileRail} search={productivity.palette} shortcuts={productivity.shortcuts} launch={launch} />}
      collapsedSidebar={<SidebarSearch search={productivity.palette} collapsed />}
      published={scope.stage === 'published'}
      breadcrumbs={<nav aria-label={t('navigation.breadcrumb')} className="text-sm flex min-w-0 items-center gap-1.5 text-muted-foreground [&>svg]:shrink-0">
        <Link to={dashboardRoutes.home} aria-current={routeId === homeRoute.id ? 'page' : undefined}
          className="min-w-0 max-w-32 truncate hover:text-foreground">{t('navigation.dashboard')}</Link>
        {locationName && <><ChevronRight aria-hidden="true" />{routeId === mediaDetailRoute.id
          ? <Link to={dashboardRoutes.media} search={normalizeMediaView(rawSearch)} className="min-w-0 truncate hover:text-foreground">{locationName}</Link>
          : breadcrumbCollection ? <Link to={dashboardRoutes.model} params={{ model: breadcrumbCollection.id }}
          search={listContext ? { ...listContext.search, page: listContext.originPage } : { locale: scope.selection, stage: scope.stage }}
          className="min-w-0 truncate hover:text-foreground" onClick={event => {
            if (listContext?.originIndex === undefined || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
            const distance = historyState.__TSR_index - listContext.originIndex
            if (distance > 0 && router.history.canGoBack()) {
              event.preventDefault()
              router.history.go(-distance)
            }
          }}>{trashCollection?.labels?.plural ?? breadcrumbCollection.label}</Link> : <span className="truncate" aria-current={detail ? undefined : 'page'}>{locationName}</span>}</>}
        {detail && <><ChevronRight aria-hidden="true" /><span className="min-w-0 truncate" aria-current="page">{detail}</span></>}
      </nav>}>
      {topbar.resolved.zones.main?.map(entry => <div key={entry.id} className="min-w-0">{entry.id === 'perspective' ? <PerspectiveSwitcher scope={scope} onPick={!scope.model && (routeId === contentHealthRoute.id || routeId === homeRoute.id) ? stage => {
        if (routeId === contentHealthRoute.id) void navigate({ to: dashboardRoutes.health, search: { ...rawSearch, stage, page: 1 } })
        else void navigate({ to: dashboardRoutes.home, search: { stage, locale: selection } })
      } : undefined} /> : <LocaleSwitcher bootstrap={data} scope={scope} document={currentDocument} />}</div>)}
    </Shell>
    </DashboardHomeContext.Provider>
    </WorkspaceMenuActions.Provider>
    </div>
    {playgroundOpen && playgroundScope && <Suspense fallback={<div role="status" className="sr-only">{t('developer.queryPlayground.loading')}</div>}>
      <QueryPlayground key={playgroundScope} scope={playgroundScope} holder={sessionHolder} client={client} onClose={() => changePlayground(false)}
        restoreFocus={event => {
          if (playgroundOpener.current?.isConnected) {
            event.preventDefault()
            playgroundOpener.current.focus({ preventScroll: true })
          }
        }} />
    </Suspense>}
    {playgroundOpen && !playgroundScope && <div role="status" className="sr-only">{t('developer.queryPlayground.unavailable')}</div>}
    <CommandPalette {...productivity.overlay} />
    <Toaster position="bottom-right" theme={theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'system'} containerAriaLabel={t('common.status.notifications')} />
  </TooltipProvider>
}

function destinationTarget(destination: WorkspaceDestination, search: Pick<SearchState, 'stage' | 'locale'>, collectionNavigation?: CollectionNavigation) {
  switch (destination.kind) {
    case 'home': return { to: dashboardRoutes.home, search }
    case 'media': return { to: dashboardRoutes.media, search }
    case 'asset': return { to: dashboardRoutes.mediaDetail, params: { id: dashboardMediaId(destination.model, destination.id) }, search: { stage: 'draft' as const } }
    case 'health': return { to: dashboardRoutes.health, search }
    case 'trash': return { to: dashboardRoutes.trash, search: { ...search, stage: 'draft' as const } }
    case 'playground': return { to: dashboardRoutes.playground, search }
    case 'page': return { to: dashboardRoutes.model, params: { model: destination.path }, search }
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

const navigationClass = 'text-sm flex min-h-7 w-full min-w-0 items-center gap-x-2 rounded-md py-0.5 ps-0.5 pe-2 text-start text-muted-foreground outline-hidden transition-colors hover:bg-accent focus-visible:focus-outline [&>svg]:mx-1 [&>svg]:size-4 [&>svg]:shrink-0'

function Sidebar({ developerUI, openQueries, theme, onThemeChange, favorites, recents, rows, expanded, onToggle, mobileRail, search, shortcuts, launch, workspaceIdentity, actorIdentity, layoutSettings }: {
  favorites: readonly CommandEntry[]
  recents: readonly CommandEntry[]
  rows: readonly NavigationRow[]
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, value: boolean): void
  mobileRail?: ReactNode
  search: CommandEntry
  shortcuts: CommandEntry
  launch?: ((open: () => void) => void) | undefined
  developerUI: boolean
  openQueries?: (() => void) | undefined
  theme: ThemePreference
  onThemeChange(theme: ThemePreference): void
  workspaceIdentity?: string | undefined
  actorIdentity?: string | undefined
  layoutSettings?: ReactNode | undefined
}) {
  const { t } = useTranslation('dashboard')
  const branding = useDashboardBranding()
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
  }, t('navigation.layout.customizeSidebar'))
  const orderedNavigation = (layout.resolved.zones.main ?? []).map(entry => {
    if (entry.id.startsWith('nav.x')) {
      const row = rows.find(candidate => navLayoutId(candidate.id) === entry.id)
      return row ? <NavigationTree key={entry.id} rows={[row]} expanded={expanded} onToggle={onToggle} /> : null
    }
    if (entry.id === 'favorites') return favorites.length > 0 ? <div key={entry.id} className="flex flex-col gap-y-1">
      <Text size="xsmall" weight="plus" className="px-1.5 text-muted-foreground">{t('productivity.favorites')}</Text>
      {favorites.map(item => <button key={item.id} type="button" className={navigationClass} onClick={item.run}><Star aria-hidden="true" /><span className="truncate">{item.label}</span></button>)}
    </div> : null
    if (entry.id === 'recents') return recents.length > 0 ? <details key={entry.id}>
      <summary className="text-xs min-h-7 cursor-pointer rounded-md px-1.5 py-1.5 text-muted-foreground outline-hidden hover:bg-accent focus-visible:focus-outline">{t('productivity.recents')}</summary>
      <div className="mt-1 flex flex-col gap-y-1">{recents.map(item => <button key={item.id} type="button" className={navigationClass} onClick={item.run}><Clock aria-hidden="true" /><span className="truncate">{item.label}</span></button>)}</div>
    </details> : null
    return null
  })
  return <aside className="flex min-h-0 w-full flex-1 flex-col">
    <div className="shrink-0 px-3 pt-3 lg:pt-0">
      <div className="lg:grid lg:h-[var(--dashboard-topbar-height,calc(3.25rem_+_1px))] lg:grid-rows-[minmax(0,1fr)_1px]">
        <div className="lg:flex lg:items-center">
          <Link to={dashboardRoutes.home} className="flex w-full min-w-0 items-center gap-x-2.5 rounded-md px-2 py-1 text-foreground outline-hidden focus-visible:focus-outline">
            <span className="flex min-w-0 items-center" role="img" aria-label={branding.name}>{branding.logo}</span>
          </Link>
        </div>
        <div className="my-2.5 lg:m-0"><Separator className="border-t border-dashed border-border bg-transparent" /></div>
      </div>
      <div className="lg:grid lg:h-[var(--dashboard-document-toolbar-height,calc(3rem_+_1px))] lg:grid-rows-[minmax(0,1fr)_1px]">
        <div className="lg:flex lg:items-center"><SidebarSearch search={search} launch={launch} /></div>
        <div className="mt-2.5 lg:m-0"><Separator className="border-t border-dashed border-border bg-transparent" /></div>
      </div>
    </div>
    {mobileRail && <div className="shrink-0 px-3 pt-2 lg:hidden">{mobileRail}</div>}
    <nav aria-label={t('navigation.primary')} className="flex min-h-0 flex-1 flex-col gap-y-1 overflow-y-auto px-3 py-2 [scrollbar-width:thin]">
      {orderedNavigation}
      {rows.length > customizableRows.length && <NavigationTree rows={rows.slice(customizableRows.length)} expanded={expanded} onToggle={onToggle} />}
      <details className="mt-2 border-t border-border pt-1.5">
        <summary className="cursor-pointer rounded-control px-2 py-1 text-xs text-muted-foreground focus-visible:focus-outline">{t('navigation.layout.customize')}</summary>
        <div className="grid gap-1">{layout.editor}{layoutSettings}</div>
      </details>
    </nav>
    <div className="shrink-0 bg-muted">
      <div className="px-3"><Separator className="border-t border-dashed border-border bg-transparent" /></div>
      <UserMenu developerUI={developerUI} openQueries={openQueries} theme={theme} onThemeChange={onThemeChange} shortcuts={shortcuts} launch={launch} />
    </div>
  </aside>
}

// Adapted from Medusa v2.23.1 main-layout.tsx Searchbar.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
function SidebarSearch({ search, collapsed, launch }: {
  search: CommandEntry
  collapsed?: boolean
  launch?: ((open: () => void) => void) | undefined
}) {
  const formatAriaShortcut = useFormatForAria()
  const binding = search.shortcut
  const ariaShortcut = binding ? formatAriaShortcut(binding) : undefined
  const Icon = search.icon
  const trigger = {
    'aria-haspopup': 'dialog' as const,
    'aria-keyshortcuts': ariaShortcut,
    'data-dashboard-search': '',
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.focus({ preventScroll: true })
      if (launch) launch(search.run)
      else search.run()
    },
  }
  if (collapsed) return <Tooltip content={search.label}>
    <IconButton type="button" size="icon-sm" variant="ghost" aria-label={search.label} {...trigger}>
      {Icon && <Icon aria-hidden={true} />}
    </IconButton>
  </Tooltip>
  return <button type="button" className="flex w-full min-w-0 cursor-pointer items-center gap-x-2.5 rounded-md bg-muted px-2 py-1 text-start text-muted-foreground outline-hidden transition-colors hover:bg-accent focus-visible:focus-outline" {...trigger}>
    {Icon && <Icon aria-hidden={true} className="shrink-0" />}
    <Text as="span" size="small" leading="compact" weight="plus" className="min-w-0 flex-1 truncate">{search.label}</Text>
    {binding && <Shortcut shortcut={binding} />}
  </button>
}

// Adapted from Medusa v2.23.1 UserBadge, UserItem and ThemeToggle.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
function UserMenu({ theme, onThemeChange, shortcuts, launch, developerUI, openQueries }: {
  developerUI: boolean
  openQueries?: (() => void) | undefined
  shortcuts: CommandEntry
  launch?: ((open: () => void) => void) | undefined
  theme: ThemePreference
  onThemeChange(theme: ThemePreference): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const languages = useContext(InterfaceLanguages)
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const accountName = useBootstrap().data?.authentication?.account?.name ?? t('preferences.localEditor')
  const trigger = useRef<HTMLButtonElement>(null)
  const openShortcuts = useRef(false)
  const queryPending = useRef(false)
  return <DropdownMenu>
    <div className="p-3">
      <DropdownMenu.Trigger ref={trigger} className={clx(
        'grid w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)_15px] items-center gap-2 rounded-md bg-muted py-1 ps-0.5 pe-2 text-start outline-hidden',
        'hover:bg-accent data-[state=open]:bg-accent focus-visible:focus-outline',
      )}>
        <span className="flex size-6 items-center justify-center" aria-hidden="true">
          <Avatar size="xsmall" fallback={accountName.slice(0, 2)} />
        </span>
        <span className="grid min-w-0">
          <Text size="xsmall" weight="plus" leading="compact" className="truncate">{accountName}</Text>
        </span>
        <EllipsisHorizontal className="text-muted-foreground" aria-hidden="true" />
      </DropdownMenu.Trigger>
    </div>
    <DropdownMenu.Content side="top" align="start" className={`p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5 min-w-(--radix-dropdown-menu-trigger-width) max-w-(--radix-dropdown-menu-trigger-width)`}
      onCloseAutoFocus={event => {
        if (queryPending.current) {
          queryPending.current = false
          event.preventDefault()
          trigger.current?.focus({ preventScroll: true })
          if (openQueries) { if (launch) launch(openQueries); else openQueries() }
          return
        }
        if (!openShortcuts.current) return
        openShortcuts.current = false
        event.preventDefault()
        trigger.current?.focus({ preventScroll: true })
        if (launch) launch(shortcuts.run)
        else shortcuts.run()
      }}>
      <div className="flex items-center gap-x-3 overflow-hidden px-2 py-1">
        <Avatar size="small" fallback={accountName.slice(0, 2)} aria-hidden="true" />
        <div className="min-w-0">
          <Text size="small" weight="plus" leading="compact" className="truncate">{accountName}</Text>
        </div>
      </div>
      <DropdownMenu.Separator />
      <DropdownMenu.Item asChild><Link to={dashboardRoutes.model} params={{ model: 'account' }}>{t('account.title')}</Link></DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => { void client.signOut().catch(() => undefined).then(() => queryClient.invalidateQueries({ queryKey: bootstrapKey })) }}>{t('auth.signOut')}</DropdownMenu.Item>
      <DropdownMenu.Separator />
      <DropdownMenu.Item onSelect={() => { openShortcuts.current = true }}>
        {shortcuts.icon && <shortcuts.icon className="me-2 shrink-0 text-muted-foreground" aria-hidden={true} />}{shortcuts.label}
      </DropdownMenu.Item>
      {(developerUI || openQueries) && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger><Code className="me-2 shrink-0" aria-hidden="true" />{t('developer.menu')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
          {developerUI && <DropdownMenu.Item asChild><Link to={dashboardRoutes.playground}>{t('navigation.playground')}</Link></DropdownMenu.Item>}
          {openQueries && <DropdownMenu.Item onSelect={() => { queryPending.current = true }}>{t('developer.queryPlayground.title')}</DropdownMenu.Item>}
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
      <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger>
          <CircleHalfSolid className="me-2 shrink-0 text-muted-foreground" aria-hidden="true" />{t('preferences.theme')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
          <DropdownMenu.RadioGroup value={theme}>
            {([['system', t('preferences.system')], ['light', t('preferences.light')], ['dark', t('preferences.dark')]] as const).map(([value, label]) => (
              <DropdownMenu.RadioItem key={value} value={value} onSelect={event => {
                event.preventDefault()
                onThemeChange(value)
              }}>{label}</DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>
      {Object.keys(languages).length > 1 && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger>{t('preferences.language')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
          <DropdownMenu.RadioGroup value={i18n.language} onValueChange={language => {
            if (Object.hasOwn(languages, language)) saveDashboardLanguage(i18n, client.recoveryEndpoint, language)
          }}>
            {Object.entries(languages).map(([language, metadata]) =>
              <DropdownMenu.RadioItem key={language} value={language} lang={language}>{dashboardLanguageLabel(language, metadata)}</DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
    </DropdownMenu.Content>
  </DropdownMenu>
}

function HeaderPattern() {
  const { t } = useTranslation('dashboard')
  const [locale, setLocale] = useState<string>()
  const [stage, setStage] = useState<'draft' | 'published'>('draft')
  const model: DashboardModel = { id: 'fixture-story', label: t('developer.uiPlayground.storyModel'), singleton: false, publishing: true, localization: 'field', fields: [] }
  const fixtureLocales = [
    { code: 'en', label: 'English', direction: 'ltr' as const },
    { code: 'pl', label: 'Polish', direction: 'ltr' as const },
    { code: 'de', label: 'German', direction: 'ltr' as const },
  ]
  const data: DashboardBootstrap = {
    models: [model], locales: fixtureLocales.map(locale => locale.code), defaultLocale: 'en',
    localeMetadata: Object.fromEntries(fixtureLocales.map(({ code, label, direction }) => [code, { label, direction }])),
    project: { initialized: true, projectName: 'UI Playground', defaultLocale: 'en', initializedAt: '2000-01-01T00:00:00.000Z', locales: fixtureLocales, modelLocaleSelections: [] },
    projectInitialized: true, setupAvailable: false,
  }
  const scope = { model, singleton: false, selection: locale ?? data.defaultLocale, activeLocale: locale === allLocaleOption ? data.defaultLocale : locale ?? data.defaultLocale, stage }
  return <section className="col-span-full min-w-0">
    <Heading level="h2">{t('developer.uiPlayground.header')}</Heading>
    <Topbar published={stage === 'published'} navigation={<Text size="small">{t('navigation.dashboard')}</Text>}>
      <PerspectiveSwitcher scope={scope} onPick={setStage} />
      <LocaleSwitcher bootstrap={data} scope={scope} onPick={setLocale} />
    </Topbar>
  </section>
}

function UIPlaygroundRoute(): UI {
  const { t } = useTranslation('dashboard')
  const enabled = useContext(UIPlaygroundContext)
  const client = useDashboardClient()
  const bootstrap = useBootstrap()
  if (!enabled || !bootstrap.data?.workspaceIdentity || isUnavailableResource(bootstrap.error)) return <NotFound title={t('errors.pageNotFound')} detail={t('developer.uiPlayground.disabled')} />
  return <Suspense fallback={<Skeleton className="h-72 w-full" />}><UIPlayground key={bootstrap.data.workspaceIdentity} client={client} workspaceIdentity={bootstrap.data.workspaceIdentity} headerPattern={<HeaderPattern />} /></Suspense>
}

function BootstrapState({ error, retrying = false }: { error: Error | null; retrying?: boolean }): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  return <div className="w-full">{error ? <ErrorPanel title={t('errors.unavailable')} error={error} retrying={retrying} retry={() => void queryClient.invalidateQueries({ queryKey: ['dashboard', 'bootstrap'] })} /> : <div role="status" aria-label={t('common.status.loading')} className="mx-auto grid max-w-[1600px] gap-4">
    <Skeleton className="h-8 w-40 max-w-full" /><Skeleton className="h-5 w-72 max-w-full" />
  </div>}</div>
}

function ExtensionRoute(): UI {
  const { extension, contribution } = extensionRoute.useParams()
  const { stage, locale } = extensionRoute.useSearch()
  const extensions = useContext(DashboardExtensionsContext)
  const { data, error } = useBootstrap()
  const route = extensions.find(item => item.id === extension)?.routes?.find(item => item.id === contribution)
  if (!data || isUnavailableResource(error) || !route || route.available?.(pageContext(data, stage, locale)) === false) return <DashboardNotFound />
  return <Suspense fallback={<Skeleton className="h-72 w-full" />}><route.component key={`${extension}/${contribution}`} /></Suspense>
}

function HomeView(): UI {
  const { home: Home } = useContext(DashboardConfigurationContext)
  const workspace = useContext(DashboardHomeContext)
  const { stage = 'draft', locale } = homeRoute.useSearch()
  const navigate = homeRoute.useNavigate()
  const router = useRouter<DashboardRouterInstance>()
  if (Home) return <Suspense fallback={<Skeleton className="h-72 w-full" />}><Home /></Suspense>
  if (!workspace) return null
  const { selection } = resolveLocaleScope(workspace.bootstrap, undefined, locale)
  return <EditorialHome {...workspace} stage={stage} locale={selection}
    onCreate={model => {
      if (router.history.location.href !== router.state.location.publicHref ||
        router.state.matches.at(-1)?.routeId !== homeRoute.id) return
      void navigate({ to: dashboardRoutes.create, params: { model }, search: { locale: selection, stage: 'draft' },
        state: { collectionCreateFrom: router.state.location.pathname } })
    }}
    onEditorialEntry={(entry, singleton, mode) => void navigate(destinationTarget({
      kind: 'model', model: entry.model, id: entry.id, singleton,
    }, { locale: entry.locale, stage: mode === 'published' ? 'published' : 'draft' }))}
    onSavedView={(model, search) => void navigate({ to: dashboardRoutes.model, params: { model },
      search: { ...search, locale: selection, stage, page: 1 } })} />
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

function LocaleSwitcher({ bootstrap, scope, document, onPick }: { bootstrap: DashboardBootstrap; onPick?(locale: string): void; scope: LocaleScope; document?: DashboardDocumentResult | undefined }): UI {
  const { t } = useTranslation('dashboard')
  const router = useRouter<DashboardRouterInstance>()
  const navigate = useNavigate()
  const model = scope.model
  if (!model || model.localization === 'none' || !bootstrap.locales.length) return null

  const locales = model.effectiveLocales ?? bootstrap.locales
  const current = scope.activeLocale
  const selected = scope.selection === allLocaleOption ? allLocaleOption : current ? localeOption(current) : 'choose-locale'
  const metadata = bootstrap.localeMetadata
  const pick = (value: string): void => {
    const all = value === allLocaleOption
    const option = value.slice('locale:'.length)
    if (!all && (!value.startsWith('locale:') || !locales.includes(option))) return
    const locale = all ? allLocaleOption : option
    if (onPick) { onPick(locale); return }
    const { localeMode: _legacy, ...previous } = router.state.location.search as SearchState & { localeMode?: unknown }
    const search: SearchState = { ...previous, locale, stage: scope.stage, ...(!scope.documentId && !scope.singleton ? { page: 1 } : {}) }
    const options = scope.documentId
      ? { to: dashboardRoutes.document, params: { model: model.id, id: scope.documentId }, search,
          state: { collectionNavigation: router.state.location.state.collectionNavigation } }
      : { to: dashboardRoutes.model, params: { model: model.id }, search }
    void navigate(options)
  }
  const allLabel = <span className="flex min-w-0 items-center gap-2"><GlobeEurope className="shrink-0" aria-hidden="true" />
    <span className="truncate">{t('localization.allLocales')}</span></span>
  const selectedLabel = selected === allLocaleOption ? t('localization.allLocales') : current ? localeName(current, metadata) : t('localization.chooseModelLocale')
  const options = [{ value: allLocaleOption, code: undefined }, ...locales.map(code => ({ value: localeOption(code), code }))]
  return <Select size="small" value={selected} onValueChange={pick}>
    <Tooltip content={<span className="wrap-anywhere">{selectedLabel}</span>}>
      <Select.Trigger className="ms-auto w-28 max-w-full min-w-0 shrink-0 gap-2 sm:ms-0 sm:w-40 [&>span:first-child]:block [&>span:first-child]:min-w-0 [&>span:first-child]:flex-1 [&>span:first-child]:overflow-hidden [&>span:first-child]:text-start [&>svg]:shrink-0"
        aria-label={t('localization.contentLocale', { locale: selectedLabel })}>
        <Select.Value>{selected === allLocaleOption ? allLabel : current ? <LocaleLabel locale={current} metadata={metadata} /> : t('localization.chooseModelLocale')}</Select.Value>
      </Select.Trigger>
    </Tooltip>
    <Select.Content align="end" className="max-w-[calc(100vw-48px)]">
      {selected === 'choose-locale' && <Select.Item value="choose-locale" disabled>{t('localization.chooseModelLocale')}</Select.Item>}
      {options.map(({ value, code }) => {
        const status = document?.workspace?.locales.find(item => item.locale === code)?.status
        return <Select.Item key={value} value={value} textValue={code ? localeName(code, metadata) : t('localization.allLocales')}
          className="[&>span:last-child]:min-w-0">
          <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {code ? <LocaleLabel locale={code} metadata={metadata} wrap /> : allLabel}
            {status && <span className="shrink-0 text-xs text-muted-foreground">{t(`common.status.${status}`)}</span>}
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
  return <div className="flex min-w-0 max-w-full items-center gap-0.5 [&>button]:min-w-0" role="group" aria-label={t('publishing.perspective')}>
    <Button type="button" size="sm" variant="ghost" aria-pressed={scope.stage === 'draft'} onClick={() => change('draft')}
      className="text-muted-foreground aria-pressed:bg-secondary aria-pressed:text-foreground">
      <span className="truncate">{t('publishing.draftPerspective')}</span>
    </Button>
    <Button type="button" size="sm" variant="ghost" aria-pressed={scope.stage === 'published'} onClick={() => change('published')}
      className="text-muted-foreground aria-pressed:bg-secondary aria-pressed:text-success">
      <span className="truncate">{t('common.status.published')}</span>
    </Button>
  </div>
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

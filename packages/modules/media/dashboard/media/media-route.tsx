import { InjectionZone } from 'aonida/dashboard/extensions/injection-zone.js'
import { Icon, Button, Skeleton } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { dashboardMediaId, dashboardRoutes, parseDashboardMediaId } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { getRouteApi, Link, useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { MediaInspector } from './media-inspector.js'
import { MediaWorkspace } from './media-workspace.js'
import type { MediaSelection } from './media-workspace.js'
import type { MediaViewState } from 'aonida/dashboard/api/media-state.js'
import { Page } from 'aonida/dashboard/layouts/page.js'
import { getDocumentTitle } from 'aonida/dashboard/models/components/editorial-components.js'
import { ErrorPanel, NotFound } from 'aonida/dashboard/components/dashboard-states.js'
import { documentOptions, useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { mediaCatalogOptions, mediaKey } from 'aonida/dashboard/api/media-state.js'
import { isUnavailableResource } from 'aonida/dashboard/workspace/workspace-access.js'
import type { MediaIdentity } from '@aonida/modules/browser'
type UI = ReactNode
const detailRoute = getRouteApi(dashboardRoutes.mediaDetail)

export function MediaLibraryRoute(): UI {
  const { t } = useTranslation('dashboard')
  const bootstrap = useBootstrap()
  const dashboardClient = useDashboardClient()
  const state = useSearch({ from: dashboardRoutes.media })
  const published = useRouterState({ select: router => router.location.search.stage === 'published' })
  const navigate = useNavigate({ from: dashboardRoutes.media })
  const [selection, setSelection] = useState<MediaSelection>(() => new Map())
  const updateView = useCallback((search: MediaViewState, replace?: boolean) => {
    void navigate({ search, ...(replace === undefined ? {} : { replace }) })
  }, [navigate])
  const openAsset = useCallback((asset: MediaIdentity) => {
    void navigate({ to: dashboardRoutes.mediaDetail, params: { id: dashboardMediaId(asset.model, asset.id) },
      search: state, state: { mediaOrigin: true } })
  }, [navigate, state])
  if (!bootstrap.data) return <Skeleton className="h-72 w-full" />
  if (published || !bootstrap.data.models.some(model => model.upload)) return <NotFound title={t('media.unavailable')} detail={t(published ? 'errors.methodUnavailable' : 'media.noUploadCollections')} />
  return <Page><InjectionZone name="media.before" context={{ view: 'media' }} /><MediaWorkspace client={dashboardClient} bootstrap={bootstrap.data}
    mode="library" state={state} onStateChange={updateView} onOpenAsset={openAsset} selection={selection} onSelectionChange={setSelection} />
  <InjectionZone name="media.after" context={{ view: 'media' }} /></Page>
}

export function MediaDetailRoute() {
  const { t } = useTranslation('dashboard')
  const { id } = detailRoute.useParams()
  const search = detailRoute.useSearch()
  const origin = useRouterState({ select: state => state.location.state.mediaOrigin })
  const bootstrap = useBootstrap().data
  const client = useDashboardClient()
  const asset = parseDashboardMediaId(id)
  const model = bootstrap?.models.find(candidate => candidate.id === asset?.model && candidate.upload)
  const allowed = Boolean(asset && model && search.stage !== 'published')
  const record = useQuery({ ...documentOptions(client, model?.id ?? '', asset?.id, undefined, 'draft', false), enabled: allowed })
  const catalog = mediaCatalogOptions(client, search, bootstrap?.models.filter(candidate => candidate.upload).map(candidate => candidate.id) ?? [])
  const neighbors = useQuery({ ...catalog.options, enabled: allowed && Boolean(origin) && catalog.options.enabled !== false })
  if (!allowed || !asset || !model || !bootstrap || isUnavailableResource(record.error)) return <NotFound title={t('media.unavailable')} detail={t('media.selectUnavailable')} />
  if (record.isPending) return <Skeleton className="h-72 w-full" />
  if (record.isError) return <ErrorPanel title={t('media.loadFailed')} error={record.error} retrying={record.isFetching} retry={() => void record.refetch()} />
  const document = record.data.document
  if (!document?.createdAt || !document.updatedAt) return <NotFound title={t('media.unavailable')} detail={t('media.selectUnavailable')} />
  const rows = origin && neighbors.isSuccess ? neighbors.data.results : []
  const index = rows.findIndex(row => mediaKey(row) === mediaKey(asset))
  const entry = index >= 0 ? rows[index] : undefined
  const previous = index > 0 ? rows[index - 1] : undefined
  const next = index >= 0 ? rows[index + 1] : undefined
  const filename = getDocumentTitle(model, document) ?? entry?.filename ?? (typeof document.name === 'string' && document.name ? document.name : asset.id)
  return <Page><InjectionZone name="media.before" context={{ view: 'media' }} />
    <Page.Header><Page.Title>{filename}</Page.Title><Page.Controls><>
      {previous && <Button nativeButton={false} render={<Link to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(previous.model, previous.id) }} search={search} state={{ mediaOrigin: true }}>
        <Icon icon={icons.control.left} />{t('collections.navigator.previous')}
      </Link>} size="sm" variant="secondary" />}
      {next && <Button nativeButton={false} render={<Link to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(next.model, next.id) }} search={search} state={{ mediaOrigin: true }}>
        <Icon icon={icons.control.right} />{t('collections.navigator.next')}
      </Link>} size="sm" variant="secondary" />}
    </></Page.Controls></Page.Header>
    <Page.Main>
      <MediaInspector key={mediaKey(asset)} asset={entry ?? { ...asset, filename, createdAt: document.createdAt, kind: null, file: null }}
        document={document} client={client} bootstrap={bootstrap} placement="page" showRecord registerModal={() => undefined} onClose={() => undefined} />
    </Page.Main>
  <InjectionZone name="media.after" context={{ view: 'media' }} /></Page>
}

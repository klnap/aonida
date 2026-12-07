import { dashboardMediaId, dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Badge, Button, Drawer, Heading, Skeleton, Text } from '@medusajs/ui'
import type { MediaCatalogEntry } from '@klnap/cms-backend/browser'
import type { AssetUsage } from '@klnap/cms-backend/browser'
import type { DashboardClient } from '../../core/api/client.js'
import type { DashboardBootstrap, DashboardDocument, DashboardMediaMetadata } from '@klnap/cms-backend/dashboard-contract'
import { mediaQueryKey, mediaUsageKey, posterTarget } from '../../core/api/media-state.js'
import { formatDuration, formatFileSize } from '../../components/dashboard-format.js'
import { assetMetadataOptions, AssetUsagePreview, MediaThumbnail, asUsage } from './media-preview.js'
import { MediaPlayer } from '@klnap/cms-backend/media/react'

const MediaEditor = lazy(() => import('./media-editor.js').then(module => ({ default: module.MediaEditor })))

export function MediaInspector({ asset, client, bootstrap, onClose, onDelete, showRecord, registerModal, placement = 'panel', previewUsage, document: knownDocument, metadata: knownMetadata }: {
  asset: MediaCatalogEntry
  client: DashboardClient
  bootstrap: DashboardBootstrap
  onClose(): void
  onDelete?: (() => void) | undefined
  showRecord?: boolean
  registerModal(open: boolean): void
  placement?: 'panel' | 'drawer' | 'page'
  previewUsage?: AssetUsage | undefined
  document?: DashboardDocument | null | undefined
  metadata?: DashboardMediaMetadata | undefined
}) {
  const { t, i18n } = useTranslation('dashboard')
  const playerLabels = {
    playPause: t('media.player.playPause'), play: t('media.player.play'), pause: t('media.player.pause'), seek: t('media.player.seek'),
    muteUnmute: t('media.player.muteUnmute'), mute: t('media.player.mute'), unmute: t('media.player.unmute'), volume: t('media.player.volume'),
    playbackSpeed: t('media.player.playbackSpeed'), fullscreen: t('media.player.fullscreen'),
    enterFullscreen: t('media.player.enterFullscreen'), exitFullscreen: t('media.player.exitFullscreen'),
  }
  const [opener] = useState(() => globalThis.document?.activeElement)
  const [editing, setEditing] = useState(false)
  const [duration, setDuration] = useState<number>()
  const queryClient = useQueryClient()
  const { model, id } = asset
  const modelSchema = bootstrap.models.find(item => item.id === model)
  const posterModel = posterTarget(modelSchema?.fields)
  const catalogMetadata: DashboardMediaMetadata | undefined = asset.file && asset.kind ? { ...asset.file, kind: asset.kind, createdAt: asset.createdAt } : undefined
  const suppliedMetadata = knownMetadata ?? catalogMetadata
  const details = useQuery({ queryKey: ['dashboard', 'document', model, id, undefined, 'draft'],
    queryFn: ({ signal }) => client.getDocument(model, id, undefined, signal), enabled: knownDocument === undefined, staleTime: 0 })
  const metadata = useQuery({ ...assetMetadataOptions(client, model, id), enabled: !suppliedMetadata, retry: false })
  const file = suppliedMetadata ?? metadata.data
  const kind = file?.kind ?? asset.kind
  const size = file?.size ?? asset.file?.size
  const seconds = file?.duration ?? duration
  const kindLabel = kind ? t(`media.kindNames.${kind}`) : undefined
  const document = knownDocument !== undefined ? knownDocument : details.data?.document
  const usage = file && (previewUsage ?? asUsage({
    model, assetId: id, framing: document?.framing ?? asset.framing ?? {},
    alt: document?.alt ?? asset.filename,
    ...(file.kind === 'video' && posterModel && typeof document?.poster === 'string' ? {
      poster: { model: posterModel, assetId: document.poster, framing: document.posterFraming ?? {} },
    } : {}),
  }))
  const url = client.assetDeliveryURL(model, id)
  const editable = bootstrap.mutationsAllowed === true && file && (file.kind === 'image' || file.kind === 'video') &&
    modelSchema?.fields.some(field => field.name === 'framing' && field.type === 'mediaFraming')
  const setEditor = (open: boolean) => { setEditing(open); registerModal(open) }
  const visibleFields = modelSchema?.fields.filter(field => field.trackChanges !== false && !field.admin?.condition &&
    !['framing', 'posterFraming', 'poster', 'name'].includes(field.name) && typeof document?.[field.name] !== 'object') ?? []
  const content = <>
    {!file && metadata.isPending ? <Skeleton className="h-36 w-full" /> : file ? (
      usage && (file.kind === 'image' || file.kind === 'video') ?
        <AssetUsagePreview usage={usage} client={client} metadata={file} onDuration={setDuration} /> :
        file.kind === 'audio' ? <MediaPlayer labels={playerLabels} media={<audio preload="metadata" src={url} onLoadedMetadata={event => {
          if (Number.isFinite(event.currentTarget.duration)) setDuration(event.currentTarget.duration)
        }} />} /> : <MediaThumbnail asset={{ ...asset, file, kind: file.kind }} client={client} />
    ) : <div className="grid justify-items-center gap-2 rounded-lg bg-ui-bg-subtle px-3 py-6 text-ui-fg-subtle" role="status">
      {metadata.error && 'status' in metadata.error && metadata.error.status === 404 ? t('media.unavailableStorage') : t('media.previewFailed')}
      <Button type="button" size="small" variant="transparent" onClick={() => void metadata.refetch()}>{t('media.retry')}</Button>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2 wrap-anywhere"><Heading level="h3">{file?.filename ?? asset.filename}</Heading>{kindLabel && <Badge>{kindLabel}</Badge>}</div>
    <dl className="grid grid-cols-[1fr_1.5fr] gap-x-2.5 gap-y-1 txt-small [&_dt]:text-ui-fg-subtle [&_dd]:wrap-anywhere">
      <dt>{t('media.collection')}</dt><dd>{modelSchema?.label ?? model}</dd>
      <dt>{t('media.mimeType')}</dt><dd>{file?.contentType ?? asset.file?.contentType ?? '—'}</dd>
      <dt>{t('media.size')}</dt><dd>{size === undefined ? t('common.actions.blank') : formatFileSize(size, i18n.language)}</dd>
      <dt>{t('media.dimensions')}</dt><dd>{file?.width && file.height ? t('media.pixelDimensions', { width: file.width, height: file.height }) : t('common.actions.blank')}</dd>
      {(kind === 'audio' || kind === 'video') && <><dt>{t('media.duration')}</dt><dd>{seconds === undefined ? t('common.actions.blank') : formatDuration(seconds, i18n.language)}</dd></>}
      {file?.format && <><dt>{t('media.container')}</dt><dd>{file.format}</dd></>}{file?.videoCodec && <><dt>{t('media.videoCodec')}</dt><dd>{file.videoCodec}</dd></>}{file?.audioCodec && <><dt>{t('media.audioCodec')}</dt><dd>{file.audioCodec}</dd></>}{file?.rotation !== undefined && file.rotation !== 0 && <><dt>{t('media.rotation')}</dt><dd>{file.rotation}°</dd></>}
      <dt>{t('media.created')}</dt><dd>{(document?.createdAt || asset.createdAt) ? new Intl.DateTimeFormat(i18n.language).format(new Date(document?.createdAt || asset.createdAt)) : '—'}</dd>
      {visibleFields.map(field => {
        const value = document?.[field.name]
        return value == null || value === '' ? null : <div className="contents" key={field.name}><dt>{field.label ?? field.name}</dt><dd>{String(value)}</dd></div>
      })}
    </dl>
    <div className="flex flex-wrap items-center justify-between gap-2 [&>a]:txt-small [&>a]:text-ui-fg-interactive [&>a]:underline">
      {editable && <Button type="button" size="small" variant="secondary" disabled={!document} onClick={() => setEditor(true)}>{t('media.edit', { kind: kindLabel })}</Button>}
      {showRecord && placement !== 'page' && <Link to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(model, id) }}>{t('media.openRecord')}</Link>}
      {file && <a href={`${url}?download=1`} download={file.filename}>{t('media.downloadOriginal')}</a>}
      {onDelete && <Button type="button" size="small" variant="transparent" onClick={onDelete}>{t('media.delete')}</Button>}
    </div>
    {showRecord && <MediaReferences client={client} asset={asset} bootstrap={bootstrap} />}
    {editable && editing && file && document && modelSchema && <Suspense fallback={<Skeleton className="h-8 w-full" />}>
      <MediaEditor model={modelSchema} document={document} metadata={file} client={client}
        onClose={() => setEditor(false)} onSaved={saved => {
          queryClient.setQueryData(['dashboard', 'document', model, id, undefined, 'draft'], { document: saved, translations: [] })
          void queryClient.invalidateQueries({ queryKey: mediaQueryKey })
          void queryClient.invalidateQueries({ queryKey: mediaUsageKey })
          void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] })
          setEditor(false)
        }} />
    </Suspense>}
  </>
  if (placement === 'page') return <section className="grid min-w-0 content-start gap-4" aria-label={t('media.previewInfo')}>{content}</section>
  if (placement === 'drawer') return <Drawer open onOpenChange={open => { if (!open && !editing) onClose() }}>
    <Drawer.Content aria-label={t('media.inspector')} onCloseAutoFocus={event => {
      if (opener instanceof HTMLElement && opener.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }) }
    }}>
      <Drawer.Header><Drawer.Title>{t('media.inspector')}</Drawer.Title><Drawer.Description className="sr-only">{t('media.previewInfo')}</Drawer.Description></Drawer.Header>
      <Drawer.Body className="min-h-0 overflow-y-auto"><div className="grid min-w-0 gap-3">{content}</div></Drawer.Body>
    </Drawer.Content>
  </Drawer>
  return <aside className="sticky top-3 grid max-h-[min(76vh,960px)] min-w-0 gap-3 overflow-y-auto rounded-lg border border-ui-border-base bg-ui-bg-base p-3.5" aria-label={t('media.inspector')}>
    <header className="flex items-center justify-between gap-2">
      <Heading level="h2">{t('media.inspector')}</Heading>
      <Button type="button" variant="transparent" size="small" onClick={onClose}>{t('media.close')}</Button>
    </header>
    {content}
  </aside>
}

function MediaReferences({ client, asset, bootstrap }: { client: DashboardClient; asset: MediaCatalogEntry; bootstrap: DashboardBootstrap }) {
  const { t } = useTranslation('dashboard')
  const [page, setPage] = useState(1)
  const query = useQuery({ queryKey: [...mediaUsageKey, asset.model, asset.id, page],
    queryFn: ({ signal }) => client.mediaUsage(asset, page, signal) })
  const data = query.data
  return <section className="grid gap-1.5 border-t border-ui-border-base pt-2.5 txt-small [&_li]:grid [&_li]:gap-0.5 [&_li]:border-b [&_li]:border-ui-border-base [&_li]:py-2 [&_li]:wrap-anywhere [&_a]:text-ui-fg-interactive [&_a]:underline" aria-label={t('media.usedInDocuments')}>
    <Heading level="h3">{t('media.usedInDocuments')}</Heading>
    {query.isPending && <Skeleton className="h-10 w-full" />}
    {query.isError && <div className="flex flex-wrap items-center gap-2">
      <Text size="small" role="alert" className="text-ui-fg-error">{t('media.usageUnavailable')}</Text>
      <Button type="button" size="small" variant="transparent" onClick={() => void query.refetch()}>{t('media.retry')}</Button>
    </div>}
    {data && <>
      {!data.ready ? <p role="status">{t('media.usageBlocked')}</p> : <>
      <div className="flex flex-wrap gap-x-3 gap-y-1"><span>{t('media.documentCount', { count: data.documents })}</span><span>{t('media.referenceCount', { count: data.total })}</span></div>
      <dl className="grid grid-cols-[1fr_1.5fr] gap-x-2.5 gap-y-1 txt-small [&_dt]:text-ui-fg-subtle [&_dd]:wrap-anywhere">
        <dt>{t('media.working')}</dt><dd>{data.working}</dd>
        <dt>{t('media.published')}</dt><dd>{data.published}</dd>
        <dt>{t('media.historical')}</dt><dd>{data.historical}</dd>
        <dt>{t('media.posters')}</dt><dd>{data.posters}</dd>
      </dl>
      <ul>{data.docs.map((ref, index) => {
        const model = bootstrap.models.find(item => item.id === ref.model)
        const label = ref.title ?? ref.id
        const locale = ref.locale ?? (model?.localization === 'none' ? undefined : bootstrap.defaultLocale)
        const search = { ...(locale ? { locale } : {}), stage: ref.scope === 'published' ? 'published' as const : 'draft' as const }
        return <li key={JSON.stringify([ref.model, ref.id, ref.recordId, ref.scope, ref.path, index])}>
          <div>{model && ref.scope !== 'revision' ? model.upload ?
            <Link to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(ref.model, ref.id) }}>{label}</Link> : model.singleton ?
            <Link to={dashboardRoutes.model} params={{ model: ref.model }} search={search}>{label}</Link> :
            <Link to={dashboardRoutes.document} params={{ model: ref.model, id: ref.id }} search={search}>{label}</Link> : <strong>{label}</strong>}</div>
          <small>{model?.label ?? ref.model} · {ref.locale?.toUpperCase() ?? t('media.shared')} · {ref.poster ? `${t('media.poster')} · ` : ''}{t(`media.scopes.${ref.scope}`)}</small>
          <code>{ref.path}</code>
          {ref.scope === 'revision' && <small>{t('media.revision', { id: ref.recordId })}</small>}
        </li>
      })}</ul>
      {data.total > 10 && <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 txt-small text-ui-fg-subtle [&>div]:flex [&>div]:items-center [&>div]:gap-2">
        <Button type="button" size="small" variant="transparent" disabled={page === 1} onClick={() => setPage(page - 1)}>{t('media.previous')}</Button>
        <Button type="button" size="small" variant="transparent" disabled={page * 10 >= data.total} onClick={() => setPage(page + 1)}>{t('media.next')}</Button>
      </div>}
      </>}
    </>}
  </section>
}

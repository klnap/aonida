import { ResourceTags } from 'aonida/dashboard/components/native-tags.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { Icon, Badge, Button, Heading, Text, Skeleton, Drawer } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { MediaEditorSlot } from './media-editor-slot.js'
import { dashboardMediaId, dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { MediaCatalogEntry, MediaRetirementReview } from '@aonida/modules/browser'
import type { AssetUsage } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { DashboardBootstrap, DashboardDocument, DashboardMediaMetadata } from 'aonida/contracts/dashboard'
import { mediaQueryKey, mediaRetirementKey, mediaUsageKey, posterTarget } from 'aonida/dashboard/api/media-state.js'
import { assessMediaRetirement } from './retirement-impact.js'
import { formatDuration, formatFileSize } from 'aonida/dashboard/components/dashboard-format.js'
import { assetMetadataOptions, AssetUsagePreview, MediaThumbnail, asUsage } from './media-preview.js'
import { MediaPlayer } from '@aonida/modules/media/ui'
import { useDashboardLayout } from 'aonida/dashboard/layouts/use-dashboard-layout.js'
import type { LayoutDefinition } from 'aonida/dashboard/layouts/types.js'
import type { ReactNode } from 'react'
import { mediaOccurrenceDestination } from './media-usage-path.js'

const mediaInspectorLayout: LayoutDefinition = {
  id: 'dashboard.media.inspector', zones: [{ id: 'main' }], entries: [
    { id: 'preview', zone: 'main', required: true },
    { id: 'metadata', zone: 'main', required: true },
    { id: 'usage', zone: 'main', hideable: true },
  ],
}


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
  const { model, id } = asset
  const modelSchema = bootstrap.models.find(item => item.id === model)
  const canReadUsage = bootstrap.administrator !== false || modelSchema?.access?.mediaUsage === true
  const activeLayout = showRecord && canReadUsage ? mediaInspectorLayout : {
    ...mediaInspectorLayout,
    entries: mediaInspectorLayout.entries.filter(entry => entry.id !== 'usage'),
  }
  const layout = useDashboardLayout(activeLayout, bootstrap.workspaceIdentity, bootstrap.authentication?.account?.email, entry =>
    t(entry.id === 'preview' ? 'media.previewInfo' : entry.id === 'metadata' ? 'media.metadata' : 'media.usedInDocuments'))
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
  const posterModel = posterTarget(modelSchema?.fields)
  const catalogMetadata: DashboardMediaMetadata | undefined = asset.file && asset.kind ? { ...asset.file, kind: asset.kind, createdAt: asset.createdAt } : undefined
  const suppliedMetadata = knownMetadata ?? catalogMetadata
  const details = useQuery({ queryKey: ['dashboard', 'document', model, id, undefined, 'draft'],
    queryFn: ({ signal }) => client.getDocument(model, id, undefined, signal), enabled: knownDocument === undefined, staleTime: 0 })
  const metadata = useQuery({ ...assetMetadataOptions(client, model, id), enabled: !suppliedMetadata, retry: false })
  const renditions = useQuery({ queryKey: ['dashboard', 'media-renditions', model, id], queryFn: ({ signal }) => client.listMediaRenditions(model, id, signal), enabled: !!(suppliedMetadata ?? metadata.data), staleTime: 30_000 })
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
  const editable = bootstrap.mutationsAllowed === true && modelSchema && dashboardActions(modelSchema).update && file && (file.kind === 'image' || file.kind === 'video' || file.kind === 'audio') &&
    modelSchema?.fields.some(field => field.name === 'framing' && field.type === 'mediaFraming')
  const setEditor = (open: boolean) => { setEditing(open); registerModal(open) }
  const visibleFields = modelSchema?.fields.filter(field => field.trackChanges !== false && !field.admin?.condition &&
    !['framing', 'posterFraming', 'poster', 'name'].includes(field.name) && typeof document?.[field.name] !== 'object') ?? []
  const preview: ReactNode = !file && metadata.isPending ? <Skeleton className="h-36 w-full" /> : file ? (
      usage && (file.kind === 'image' || file.kind === 'video') ?
        <AssetUsagePreview usage={usage} client={client} metadata={file} onDuration={setDuration} /> :
        file.kind === 'audio' ? <MediaPlayer labels={playerLabels} media={<audio preload="metadata" src={url} onLoadedMetadata={event => {
          if (Number.isFinite(event.currentTarget.duration)) setDuration(event.currentTarget.duration)
        }} />} /> : <MediaThumbnail asset={{ ...asset, file, kind: file.kind }} client={client} />
    ) : <div className="grid justify-items-center gap-2 rounded-lg bg-ui-bg-subtle px-3 py-6 text-ui-fg-subtle" role="status">
      {metadata.error && 'status' in metadata.error && metadata.error.status === 404 ? t('media.unavailableStorage') : t('media.previewFailed')}
      <Button type="button" size="sm" variant="ghost" loading={metadata.isFetching} onClick={() => void metadata.refetch()}><Icon icon={icons.action.refresh} />{t('media.retry')}</Button>
    </div>
  const metadataSection = <>
    <ResourceTags key={id} model={model} documentIds={[id]} />
    <div className="flex flex-wrap items-center justify-between gap-2 wrap-anywhere"><Heading level="h3">{file?.filename ?? asset.filename}</Heading>{kindLabel && <Badge>{kindLabel}</Badge>}</div>
    <dl className="grid grid-cols-[1fr_1.5fr] gap-x-2.5 gap-y-1 text-sm [&_dt]:text-ui-fg-subtle [&_dd]:wrap-anywhere">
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
    <div className="flex flex-wrap items-center justify-between gap-2 [&>a]:text-sm [&>a]:text-ui-fg-interactive [&>a]:underline">
      {editable && <Button type="button" size="sm" variant="secondary" disabled={!document} onClick={() => setEditor(true)}><Icon icon={icons.action.edit} />{t('media.edit', { kind: kindLabel })}</Button>}
      {showRecord && placement !== 'page' && <Link to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(model, id) }} className="inline-flex items-center gap-2"><Icon icon={icons.action.openExternal} />{t('media.openRecord')}</Link>}
      {file && <a href={`${url}?download=1`} download={file.filename} className="inline-flex items-center gap-2"><Icon icon={icons.action.download} />{t('media.downloadOriginal')}</a>}
      {onDelete && <Button type="button" size="sm" variant="destructive" onClick={onDelete}><Icon icon={icons.action.delete} />{t('media.delete')}</Button>}
    </div>
    {file && (file.kind === 'image' || file.kind === 'video' || file.kind === 'audio') && <section className="grid gap-2">
      <Heading level="h3">{t('media.renditions')}</Heading>
      {renditions.isPending ? <Skeleton className="h-8 w-full" /> : renditions.error ? <Text size="small" role="alert" className="text-ui-fg-error">{t('media.renditionsUnavailable')}</Text> : renditions.data?.length ? <ul className="grid gap-1">{renditions.data.map(rendition => <li key={rendition.renditionId} className="flex min-w-0 items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate">{rendition.file.filename} · {formatFileSize(rendition.file.size, i18n.language)}</span>
        <a className="shrink-0 text-ui-fg-interactive underline" href={client.assetDeliveryURL(model, id, rendition.renditionId)} download={rendition.file.filename}>{t('media.downloadRendition')}</a>
      </li>)}</ul> : <Text size="small" className="text-ui-fg-subtle">{t('media.noRenditions')}</Text>}
    </section>}
  </>
  const sectionContent: Record<string, ReactNode> = {
    preview,
    metadata: metadataSection,
  }
  const content = <div className="grid min-w-0 gap-3">
    {placement !== 'page' && layout.editor}
    {[...(layout.resolved.zones.main ?? []), ...layout.resolved.hidden].map(entry => {
      const hidden = layout.resolved.hidden.some(item => item.id === entry.id)
      const section = entry.id === 'usage' && showRecord && canReadUsage
        ? <MediaReferences client={client} asset={asset} bootstrap={bootstrap} suspended={hidden} />
        : sectionContent[entry.id]
      return <div key={entry.id} hidden={hidden}>{section}</div>
    })}
    {editable && editing && file && document && modelSchema && <Suspense fallback={<Skeleton className="h-8 w-full" />}>
      <MediaEditorSlot model={modelSchema} document={document} metadata={file} client={client}
        onClose={() => { setEditor(false); void queryClient.invalidateQueries({ queryKey: ['dashboard', 'media-renditions', model, id] }) }} onSaved={saved => {
          queryClient.setQueryData(['dashboard', 'document', model, id, undefined, 'draft'], { document: saved, translations: [] })
          void queryClient.invalidateQueries({ queryKey: mediaQueryKey })
          void queryClient.invalidateQueries({ queryKey: mediaUsageKey })
          void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] })
          setEditor(false)
        }} />
    </Suspense>}
  </div>
  if (placement === 'page') return <section className="grid min-w-0 content-start gap-4" aria-label={t('media.previewInfo')}>{content}</section>
  if (placement === 'drawer') return <Drawer open onOpenChange={open => { if (!open && !editing) onClose() }}>
    <Drawer.Content aria-label={t('media.inspector')} onCloseAutoFocus={event => {
      if (opener instanceof HTMLElement && opener.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }) }
    }}>
      <Drawer.Header><Drawer.Title>{t('media.inspector')}</Drawer.Title><Drawer.Description className="sr-only">{t('media.previewInfo')}</Drawer.Description></Drawer.Header>
      <Drawer.Body className="min-h-0"><div className="grid min-w-0 gap-3">{content}</div></Drawer.Body>
    </Drawer.Content>
  </Drawer>
  return <aside className="sticky top-[calc(var(--workspace-header-height,0px)+0.75rem)] grid max-h-[min(76vh,960px)] min-w-0 gap-3 overflow-y-auto rounded-lg border border-ui-border-base bg-ui-bg-base p-3.5" aria-label={t('media.inspector')}>
    <header className="flex items-center justify-between gap-2">
      <Heading level="h2">{t('media.inspector')}</Heading>
      <Button type="button" variant="ghost" size="sm" onClick={onClose}><Icon icon={icons.control.close} />{t('media.close')}</Button>
    </header>
    {content}
  </aside>
}


const MediaGraph = lazy(() => import('../../../content/dashboard/dependency-graph.js'))

// Resolve only the saved occurrence. Never substitute a live record or the
// current occupant of an array position for historical content.
function savedOccurrence(snapshot: Readonly<Record<string, unknown>>, path: string, asset: MediaCatalogEntry, positions?: number[]) {
  function object(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }
  let value: unknown = snapshot
  let offset = 0
  for (const match of path.matchAll(/([^.[\]{}]+)|\[([^\]]+)\]|\{([^}]+)\}/g)) {
    if (path.slice(offset, match.index) !== (offset && match[1] ? '.' : '')) return
    offset = match.index + match[0].length
    if (match[1]) {
      if (!object(value) || !Object.hasOwn(value, match[1])) return
      value = value[match[1]]
    } else if (match[2]) {
      if (!Array.isArray(value)) return
      const rows = value.filter(item => object(item) && item.id === match[2])
      if (rows.length !== 1) return
      positions?.push(value.indexOf(rows[0]) + 1)
      value = rows[0]
    } else {
      const nodes = [value]
      const matches: unknown[] = []
      let position = 0
      while (nodes.length) {
        const node = nodes.pop()
        if (!object(node)) continue
        if (object(node.attrs) && node.attrs.usage) {
          position++
          if (node.attrs.id === match[3]) {
            positions?.push(position)
            matches.push(node.attrs.usage)
          }
        }
        if (Array.isArray(node.content)) for (let index = node.content.length - 1; index >= 0; index--) nodes.push(node.content[index])
      }
      if (matches.length !== 1) return
      value = matches[0]
    }
  }
  if (offset !== path.length) return
  if (value === asset.id || Array.isArray(value) && value.includes(asset.id)) return { model:asset.model, assetId:asset.id }
  const usage = asUsage(value)
  return usage?.model === asset.model && usage.assetId === asset.id ? usage : undefined
}

function CurrentPosition({ client, asset, model, documentId, locale, stage, path, singleton, scope }: {
  client: DashboardClient; asset: MediaCatalogEntry; model: string; documentId: string; path: string
  locale: string | undefined; stage: 'draft' | 'published'; singleton: boolean; scope: string | undefined
}) {
  const { t } = useTranslation('dashboard')
  // Only visible, nested occurrences need a position. Share the authorized read
  // across all occurrences of the same document, locale and stage on this page.
  const result = useQuery({
    queryKey: [...mediaUsageKey, 'position', scope, model, documentId, locale, stage],
    queryFn: ({ signal }) => singleton ? client.getSingleton(model, locale, signal, stage)
      : client.getDocument(model, documentId, locale, signal, stage),
    retry: false, gcTime: 0,
    select: ({ document }) => {
      if (!document || document.id !== documentId || document.locale && document.locale !== locale) return null
      const positions: number[] = []
      return savedOccurrence(document, path, asset, positions) && positions.length ? positions.join(' → ') : null
    },
  })
  if (result.isPending) return null
  return <small>{!result.isError && result.data ? t('media.currentPosition', { position:result.data }) : t('media.usageUnavailable')}</small>
}

function RevisionOccurrence({ client, model, documentId, revisionId, path, locale, asset }: {
  asset: MediaCatalogEntry
  client: DashboardClient; model: string; documentId: string; revisionId: string; path: string; locale: string | null
}) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const [summary, setSummary] = useState<{ version: number; createdAt: string; usage:AssetUsage } | null>()
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void client.getRevision(model, documentId, revisionId, controller.signal).then(revision => {
      if (controller.signal.aborted) return
      const available = revision.snapshot && (revision.locale ?? null) === locale &&
        !revision.unavailablePaths?.some(field => path === field || path.startsWith(field + '.') ||
          path.startsWith(field + '[') || path.startsWith(field + '{'))
      const usage = available && revision.snapshot && savedOccurrence(revision.snapshot, path, asset)
      setSummary(usage ? { version:revision.version, createdAt:revision.createdAt, usage } : null)
    }).catch(() => { if (!controller.signal.aborted) setSummary(null) })
    return () => controller.abort()
  }, [client, model, documentId, revisionId, path, locale, open, asset])
  const { crop, focalPoint, aspectRatio } = summary?.usage.framing ?? {}
  return <div>
    <Button size="sm" type="button" variant="secondary" aria-expanded={open}
      onClick={() => { setSummary(undefined); setOpen(!open) }}>{t('media.revision', { id:revisionId })}</Button>
    {open && <div role="status">{summary === undefined ? <Skeleton className="h-6 w-full" /> : summary === null
      ? t('media.usageUnavailable')
      : <section className="grid gap-1">
        <strong>{t('media.readOnlyRevision', { version:summary.version, date:summary.createdAt, path })}</strong>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2">
          <dt>{t('media.fileLabel')}</dt><dd>{summary.usage.model} · {summary.usage.assetId}</dd>
          {summary.usage.alt && <><dt>{t('media.alternativeText')}</dt><dd>{summary.usage.alt}</dd></>}
          {summary.usage.caption && <><dt>{t('media.caption')}</dt><dd>{summary.usage.caption}</dd></>}
          {crop && <><dt>{t('media.modes.crop')}</dt><dd>{t('media.savedCrop', { x:crop.x, y:crop.y, width:crop.width, height:crop.height })}</dd></>}
          {focalPoint && <><dt>{t('media.modes.focal')}</dt><dd>({focalPoint.x}, {focalPoint.y})</dd></>}
          {aspectRatio != null && <><dt>{t('media.aspectRatio')}</dt><dd>{aspectRatio}</dd></>}
        </dl>
      </section>}</div>}
  </div>
}

function RetirementOptions({ client, review, onNotice }: {
  client: DashboardClient
  review: MediaRetirementReview
  onNotice: (notice: 'failed' | 'changed' | undefined) => void
}) {
  const { t } = useTranslation('dashboard')
  const cache = useQueryClient()
  const [state, setState] = useState<'idle' | 'checking' | 'unchanged'>('idle')
  const check = async () => {
    const { model, id, scope, expectedVersion, expectedSourceVersion, impactToken } = review
    onNotice(undefined)
    setState('checking')
    try {
      const result = await client.confirmMediaRetirement({ confirm: true,
        model, id, scope, expectedVersion, impactToken,
        ...(expectedSourceVersion === undefined ? {} : { expectedSourceVersion }),
      })
      if (result.confirmed && result.current.model === model && result.current.id === id && result.current.impactToken === impactToken) {
        setState('unchanged')
        return
      }
      onNotice('changed')
    } catch {
      onNotice('failed')
    }
    setState('idle')
    void cache.invalidateQueries({ queryKey: [...mediaUsageKey, model, id] })
    void cache.invalidateQueries({ queryKey: [...mediaRetirementKey, model, id] })
  }
  return <div className="grid gap-1">
    <details><summary>{t('media.retirementArchive')}</summary><p>{t('media.retirementArchiveHelp')}</p></details>
    <details><summary>{t('media.retirementReplace')}</summary><p>{t('media.retirementReplaceHelp')}</p></details>
    <details>
      <summary>{t('media.retirementPermanent')}</summary>
      <p>{t('media.retirementPermanentHelp')}</p>
      {(review.status === 'history-only' || review.status === 'unused') &&
      <Button type="button" size="sm" variant="secondary" disabled={state === 'checking'} onClick={() => void check()}>
        {t('media.retirementRecheck')}
      </Button>}
      {state === 'unchanged' && <p role="status">{t('media.retirementUnchanged')}</p>}
    </details>
  </div>
}

// Keep authorized occurrence paths out of persistent browser history.
const maxUsageReturns = 32
const usageReturns = new Map<string, { entry: string; model: string; assetId: string; page: number; occurrence: string }>()

export function MediaReferences({ client, asset, bootstrap, suspended = false }: { client: DashboardClient; asset: MediaCatalogEntry; bootstrap: DashboardBootstrap; suspended?: boolean }) {
  const { t } = useTranslation('dashboard')
  const [returnTo] = useState(() => {
    if (typeof window === 'undefined') return
    const target = usageReturns.get(window.history.state?.__TSR_key)
    return target && target.model === asset.model && target.assetId === asset.id ? target : undefined
  })
  const [page, setPage] = useState(returnTo?.page ?? 1)
  const returnRow = useRef<HTMLLIElement>(null)
  const [graph, setGraph] = useState(false)
  const [active, setActive] = useState('')
  const query = useQuery({ queryKey: [...mediaUsageKey, asset.model, asset.id, page],
    queryFn: ({ signal }) => client.mediaUsage(asset, page, signal), enabled: !suspended })
  const [notice, setNotice] = useState<{ model: string; id: string; reason: 'failed' | 'changed' }>()
  const retirementQuery = useQuery({ queryKey: [...mediaRetirementKey, asset.model, asset.id],
    queryFn: ({ signal }) => client.mediaRetirement(asset, signal), enabled: !suspended })
  const data = query.isError || suspended ? undefined : query.data
  const review = retirementQuery.isError ? undefined : retirementQuery.data
  const assessment = data?.ready && review
    ? assessMediaRetirement({ ...data, retirement: review.status }) : undefined
  useEffect(() => {
    if (!returnTo || usageReturns.get(returnTo.entry) !== returnTo || suspended || query.isFetching || query.isPending) return
    usageReturns.delete(returnTo.entry)
    returnRow.current?.querySelector('a')?.focus()
  }, [returnTo, suspended, query.isFetching, query.isPending])
  return <section className="grid gap-1.5 border-t border-ui-border-base pt-2.5 text-sm [&_li]:grid [&_li]:gap-0.5 [&_li]:border-b [&_li]:border-ui-border-base [&_li]:py-2 [&_li]:wrap-anywhere [&_a]:text-ui-fg-interactive [&_a]:underline" aria-label={t('media.usedInDocuments')}>
    <Heading level="h3">{t('media.usedInDocuments')}</Heading>
    {query.isPending && <Skeleton className="h-10 w-full" />}
    {query.isError && <div className="flex flex-wrap items-center gap-2">
      <Text size="small" role="alert" className="text-ui-fg-error">{t('media.usageUnavailable')}</Text>
        <Button type="button" size="sm" variant="ghost" loading={query.isFetching} onClick={() => void query.refetch()}><Icon icon={icons.action.refresh} />{t('media.retry')}</Button>
    </div>}
    {data && <>
      {!data.ready ? <p role="status">{t('media.usageBlocked')}</p> : <>
      {retirementQuery.isError ? <p role="status">{t('media.retirementReviewUnavailable')}</p> : assessment && <p role={assessment.status === 'blocked' ? 'alert' : 'status'}>
        {t(assessment.message)} {retirementQuery.data && <small>{t('media.retirementReviewedVersion', { version: retirementQuery.data.expectedVersion })}</small>}
      </p>}
      {notice?.model === asset.model && notice.id === asset.id && !retirementQuery.isError &&
        <p role="alert">{notice.reason === 'changed' ? t('media.retirementChanged') : t('media.retirementReviewUnavailable')}</p>}
      {review && !retirementQuery.isFetching && <RetirementOptions key={review.impactToken} client={client} review={review}
        onNotice={reason => setNotice(reason && { model: asset.model, id: asset.id, reason })} />}
      <div className="flex flex-wrap gap-x-3 gap-y-1"><span>{t('media.documentCount', { count: data.documents })}</span><span>{t('media.referenceCount', { count: data.total })}</span></div>
      <dl className="grid grid-cols-[1fr_1.5fr] gap-x-2.5 gap-y-1 text-sm [&_dt]:text-ui-fg-subtle [&_dd]:wrap-anywhere">
        <dt>{t('media.working')}</dt><dd>{data.working}</dd>
        <dt>{t('media.published')}</dt><dd>{data.published}</dd>
        <dt>{t('media.historical')}</dt><dd>{data.historical}</dd>
        {data.pinned !== undefined && <><dt>{t('media.pinnedRevisions')}</dt><dd>{data.pinned}</dd></>}
        <dt>{t('media.posters')}</dt><dd>{data.posters}</dd>
      </dl>
      {data.docs.length > 0 && <Button type="button" size="sm" variant="secondary" onClick={() => { setActive(''); setGraph(!graph) }}>{t(graph ? 'integrity.list' : 'integrity.graph')}</Button>}
      {graph && <Suspense fallback={<Skeleton className="h-10 w-full" />}>
        <MediaGraph incoming label={asset.model} root={asset.model + '/' + asset.id} active={active} select={setActive}
          entries={data.docs.map(ref => ({ model: asset.model, id: asset.id, sourceModel: ref.model, sourceId: ref.id, sourceTitle: ref.title ?? ref.id, path: ref.path }))} />
      </Suspense>}
      <ul>{data.docs.map(ref => {
        if (active && active !== ref.model + '/' + ref.id) return null
        const model = bootstrap.models.find(item => item.id === ref.model)
        const label = ref.title ?? ref.id
        const context = `${model?.label ?? ref.model} · ${ref.locale?.toUpperCase() ?? t('media.shared')} · ${ref.poster ? `${t('media.poster')} · ` : ''}${t(`media.scopes.${ref.scope}`)}`
        const linkLabel = `${label} · ${context} · ${ref.path}`
        const locale = ref.locale ?? (model?.localization === 'none' ? undefined : bootstrap.defaultLocale)
        const search = { ...(locale ? { locale } : {}), stage: ref.scope === 'published' ? 'published' as const : 'draft' as const }
        const destination = model && mediaOccurrenceDestination(model, ref.path, ref.locale)
        const parameters = new URLSearchParams()
        if (destination) parameters.set('field', JSON.stringify(destination.field))
        if (destination?.verifyMedia) parameters.set('media', JSON.stringify([asset.model, asset.id, ref.poster ? 'poster' : 'asset']))
        const hash = parameters.toString()
        return <li key={ref.occurrenceId} ref={returnTo?.occurrence === ref.occurrenceId ? returnRow : undefined}
          onClickCapture={event => {
            if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
              !(event.target instanceof Element && event.target.closest('a'))) return
            const entry = window.history.state?.__TSR_key
            if (typeof entry !== 'string') return
            usageReturns.delete(entry)
            usageReturns.set(entry, { entry, model: asset.model, assetId: asset.id, page, occurrence: ref.occurrenceId })
            if (usageReturns.size > maxUsageReturns) usageReturns.delete(usageReturns.keys().next().value!)
          }}>
          <div>{model && ref.scope !== 'revision' ? model.upload ?
            <Link aria-label={linkLabel} to={dashboardRoutes.mediaDetail} params={{ id: dashboardMediaId(ref.model, ref.id) }}>{label}</Link> : model.singleton ?
            <Link aria-label={linkLabel} to={dashboardRoutes.model} params={{ model: ref.model }} search={search} {...(hash ? { hash } : {})}>{label}</Link> :
            <Link aria-label={linkLabel} to={dashboardRoutes.document} params={{ model: ref.model, id: ref.id }} search={search} {...(hash ? { hash } : {})}>{label}</Link> : <strong className="font-normal">{label}</strong>}</div>
          <small>{context}</small>
          <code>{ref.path}</code>
          {model && ref.scope !== 'revision' && (ref.path.includes('[') || ref.path.includes('{')) &&
            <CurrentPosition client={client} asset={asset} model={ref.model} documentId={ref.id} locale={locale}
              stage={search.stage} path={ref.path} singleton={Boolean(model.singleton)} scope={bootstrap.workspaceIdentity} />}
          {ref.pinned && <small>{t('media.pinnedRevisions')}</small>}
          {ref.scope === 'revision' && (model?.lifecycle?.revisions && model.access?.revisions !== false
            ? <RevisionOccurrence asset={asset} client={client} model={ref.model} documentId={ref.id} revisionId={ref.recordId}
                locale={ref.locale} path={ref.path} />
            : <small>{t('media.revision', { id: ref.recordId })}</small>)}
        </li>
      })}</ul>
      {(page > 1 || data.total > 10) && <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm text-ui-fg-subtle [&>div]:flex [&>div]:items-center [&>div]:gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={page === 1} onClick={() => { setActive(''); setPage(page - 1) }}><Icon icon={icons.control.left} />{t('media.previous')}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={page * 10 >= data.total} onClick={() => { setActive(''); setPage(page + 1) }}><Icon icon={icons.control.right} />{t('media.next')}</Button>
      </div>}
      </>}
    </>}
  </section>
}

import { Icon } from '../../components/ui/icon.js'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { icons } from '../../components/icons.js'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible.js'
import { Button } from '../../components/ui/button.js'
import { Text } from '../../components/ui/typography.js'
import { DataTable } from '../../components/data-table.js'
import { mediaGeometry } from '@aonida/backend/browser'
import { MediaPlayer } from '@aonida/backend/media/react'
import { normalizeAssetUsage } from '@aonida/backend/browser'
import type { AssetUsage } from '@aonida/backend/browser'
import type { MediaCatalogEntry } from '@aonida/backend/browser'
import type { DashboardClient } from '../../core/api/client.js'
import type { DashboardMediaMetadata } from '@aonida/backend/dashboard-contract'

export function MediaThumbnail({ asset, client, compact = false, fill = false }: { asset: MediaCatalogEntry; client: DashboardClient; compact?: boolean; fill?: boolean }) {
  const { t } = useTranslation('dashboard')
  const visual = asset.kind === 'image' && asset.file ? { ...asset, file: asset.file } : asset.poster
  if (compact) return <DataTable.Thumbnail src={visual ? client.assetThumbnailURL(visual.model, visual.id) : undefined}
    fallback={!asset.file ? <Icon icon={icons.status.unavailable} /> : asset.kind === 'video' ? <Icon icon={icons.content.video} /> : asset.kind === 'image' ? <Icon icon={icons.content.image} /> : <Icon icon={icons.content.file} />} />
  return <div className="relative grid h-32 content-center justify-items-center gap-1 overflow-hidden rounded-t-md bg-muted text-muted-foreground [container-type:size] data-[fill=true]:h-full data-[fill=true]:rounded-md" data-fill={fill}>
    {visual ? <ThumbnailImage key={`${visual.model}/${visual.id}`} source={visual} url={client.assetDeliveryURL(visual.model, visual.id)} /> :
      !asset.file ? <><Icon icon={icons.status.unavailable} /><small>{t('media.fileUnavailable')}</small></> :
        asset.kind === 'video' ? <Icon icon={icons.content.video} /> : asset.kind === 'audio' ? <Icon icon={icons.content.file} /> : <><Icon icon={icons.content.file} /><small>{extension(asset.filename) ?? t('media.fileLabel')}</small></>}
    {asset.kind === 'video' && visual && <span className="absolute end-1.5 bottom-1.5 rounded-md bg-background p-1" aria-hidden="true"><Icon icon={icons.content.video} /></span>}
  </div>
}

function ThumbnailImage({ source, url }: {
  source: NonNullable<MediaCatalogEntry['poster']>
  url: string
}) {
  const { t } = useTranslation('dashboard')
  const [failed, setFailed] = useState(false)
  const { width, height } = source.file
  const geometry = width && height ? mediaGeometry(width, height, source.framing) : undefined
  if (failed) return <><Icon icon={icons.content.image} /><small>{t('media.thumbnailUnavailable')}</small></>
  return <div className="relative max-h-full max-w-full overflow-hidden" style={geometry && {
    aspectRatio: geometry.aspectRatio,
    width: `min(100cqw, ${geometry.aspectRatio * 100}cqh)`,
  }}>
    <img alt="" src={url} loading="lazy" decoding="async" onError={() => setFailed(true)}
      className={geometry ? 'absolute max-w-none object-fill' : 'block max-h-32 max-w-full object-contain'}
      style={geometry?.imageStyle} />
  </div>
}
function extension(filename: string): string | undefined {
  return filename.includes('.') ? filename.split('.').at(-1)!.slice(0, 10).toUpperCase() : undefined
}

export function asUsage(value: unknown): AssetUsage | undefined {
  try { return value == null ? undefined : normalizeAssetUsage(value) } catch { return undefined }
}

export function useAssetMetadata(client: DashboardClient, usage?: AssetUsage) {
  return useQuery({ ...assetMetadataOptions(client, usage?.model, usage?.assetId), enabled: !!usage })
}

export function assetMetadataOptions(client: DashboardClient, model: string | undefined, id: string | undefined) {
  return queryOptions({
    queryKey: ['dashboard', 'asset-metadata', model, id] as const,
    queryFn: ({ signal }) => {
      if (!model || !id) throw new Error('An asset identity is required to acquire its metadata.')
      return client.getAssetMetadata(model, id, signal)
    },
    staleTime: 20_000,
  })
}

export function AssetUsagePreview({ usage, client, metadata: knownMetadata, onDuration }: { usage: AssetUsage; client: DashboardClient; metadata?: DashboardMediaMetadata | undefined; onDuration?(seconds: number): void }) {
  const { t } = useTranslation('dashboard')
  const playerLabels = {
    playPause: t('media.player.playPause'), play: t('media.player.play'), pause: t('media.player.pause'), seek: t('media.player.seek'),
    muteUnmute: t('media.player.muteUnmute'), mute: t('media.player.mute'), unmute: t('media.player.unmute'), volume: t('media.player.volume'),
    playbackSpeed: t('media.player.playbackSpeed'), fullscreen: t('media.player.fullscreen'),
    enterFullscreen: t('media.player.enterFullscreen'), exitFullscreen: t('media.player.exitFullscreen'),
  }
  const metadata = useAssetMetadata(client, knownMetadata ? undefined : usage)
  const [natural, setNatural] = useState<{ key: string; width: number; height: number }>()
  const [failedSource, setFailedSource] = useState<string>()
  const [videoExpanded, setVideoExpanded] = useState(false)
  const key = `${usage.model}/${usage.assetId}`
  const file = knownMetadata ?? metadata.data
  if ((!knownMetadata && metadata.isError) || failedSource === key) return <div className="flex flex-wrap items-center gap-2">
    <Text size="small" role="status" className="text-muted-foreground">{t('editor.richText.mediaUnavailable')}</Text>
    <Button type="button" size="sm" variant="ghost" onClick={() => {
      setFailedSource(undefined)
      if (!knownMetadata && metadata.isError) void metadata.refetch()
    }}><Icon icon={icons.action.refresh} />{t('media.retry')}</Button>
  </div>
  if (!file) return <Text size="small" role="status" className="text-muted-foreground">{t('media.loading')}</Text>
  const dimensions = natural?.key === key ? natural : file
  const geometry = dimensions.width && dimensions.height ? mediaGeometry(dimensions.width, dimensions.height, usage.framing) : undefined
  const url = client.assetDeliveryURL(usage.model, usage.assetId)
  if (file.kind === 'image') {
    return <figure className="w-full max-w-[560px] [&_img]:block [&_img]:w-full [&_video]:block [&_video]:w-full">
      <div className={geometry ? 'relative overflow-hidden' : undefined} style={geometry && { aspectRatio: geometry.aspectRatio }}>
        <img src={url} alt={usage.alt ?? ''} loading="lazy" onError={() => setFailedSource(key)} onLoad={event => {
          const { naturalWidth, naturalHeight } = event.currentTarget
          setNatural({ key, width: naturalWidth, height: naturalHeight })
        }} className={geometry ? 'absolute max-w-none' : undefined} style={geometry?.imageStyle} />
      </div>
      {usage.caption && <figcaption>{usage.caption}</figcaption>}
    </figure>
  }
  if (file.kind !== 'video') return <Text size="small" className="text-muted-foreground">{t('editor.richText.mediaUnavailable')}</Text>
  const video = <MediaPlayer labels={playerLabels} media={<video src={url} preload="metadata" playsInline onError={() => setFailedSource(key)} onLoadedMetadata={event => {
    const { videoWidth, videoHeight, duration } = event.currentTarget
    if (Number.isFinite(duration)) onDuration?.(duration)
    setNatural({ key, width: videoWidth, height: videoHeight })
  }} className={geometry ? 'w-full object-cover' : undefined} style={geometry && { aspectRatio: geometry.aspectRatio, objectPosition: geometry.objectPosition }} />} />
  return <figure className="w-full max-w-[560px] [&_img]:block [&_img]:w-full [&_video]:block [&_video]:w-full">
    {usage.poster ? <Collapsible open={videoExpanded} onOpenChange={setVideoExpanded}>
      <CollapsibleTrigger className="grid w-fit justify-items-start gap-2 rounded-md text-start focus-visible:ring-3 focus-visible:ring-ring/30">
        {t('media.playVideo')}<img src={client.assetDeliveryURL(usage.poster.model, usage.poster.assetId)} alt="" loading="lazy" decoding="async" className="max-h-48 w-auto rounded-md object-contain" />
      </CollapsibleTrigger>
      <CollapsibleContent>{videoExpanded && video}</CollapsibleContent>
    </Collapsible> : video}
    {usage.caption && <figcaption>{usage.caption}</figcaption>}
  </figure>
}

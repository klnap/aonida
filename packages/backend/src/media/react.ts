import { createElement } from 'react'
import type { ReactNode } from 'react'
import type { ComponentProps } from 'react'
import type { ContentMedia } from '@aonida/sdk'
import { domOutputSpecToReactElement } from '@tiptap/static-renderer/pm/react'
import { mediaGeometry, mediaRenderSpec, resolveRenderableMedia } from './render.js'
import type { MediaResolver } from './render.js'
import { normalizeAssetUsage } from './usage.js'
import type { AssetUsage } from './usage.js'
import { MediaPlayer } from './player.js'
import type { MediaPlayerLabels } from './player.js'
export { MediaPlayer } from './player.js'

export type AssetImageProps = Omit<ComponentProps<'img'>, 'src' | 'alt'> & { readonly asset: ContentMedia; readonly alt?: string }
export type AssetVideoProps = Omit<ComponentProps<'video'>, 'src' | 'poster'> & { readonly asset: ContentMedia; readonly labels?: MediaPlayerLabels; readonly ambient?: boolean }
export type AssetAudioProps = Omit<ComponentProps<'audio'>, 'src'> & { readonly asset: ContentMedia; readonly labels?: MediaPlayerLabels }

/** Render a provider-independent image descriptor from the Content API. */
export function AssetImage({ asset, alt = asset.alt ?? '', style, ...props }: AssetImageProps): ReactNode {
  const geometry = mediaGeometry(asset.width ?? 1, asset.height ?? 1, asset.framing ?? (asset.crop ? { crop: asset.crop } : undefined))
  return createElement('img', { ...props, src: asset.url, alt, loading: props.loading ?? 'lazy', style: { ...geometry.imageStyle, ...style } })
}

/** Render provider-independent video delivery using the shared accessible player. */
export function AssetVideo({ asset, labels, ambient, style, ...props }: AssetVideoProps): ReactNode {
  const geometry = mediaGeometry(asset.width ?? 16, asset.height ?? 9, asset.framing ?? (asset.crop ? { crop: asset.crop } : undefined))
  const video = createElement('video', { ...props, src: asset.url, poster: asset.poster?.url ?? undefined, playsInline: props.playsInline ?? true,
    preload: props.preload ?? 'metadata', style: { display: 'block', width: '100%', aspectRatio: geometry.aspectRatio, objectFit: 'cover', objectPosition: geometry.objectPosition, ...style } })
  return createElement(MediaPlayer, { media: video, ...(labels ? { labels } : {}), ...(ambient === undefined ? {} : { ambient }) })
}

/** Render provider-independent audio delivery using the shared accessible player. */
export function AssetAudio({ asset, labels, ...props }: AssetAudioProps): ReactNode {
  const audio = createElement('audio', { ...props, src: asset.url, preload: props.preload ?? 'metadata' })
  return createElement(MediaPlayer, { media: audio, ...(labels ? { labels } : {}) })
}

/** Choose image, video, audio or generic download presentation from verified content metadata. */
export function AssetMedia({ asset, labels, className, alt, controls = true }: { readonly asset: ContentMedia; readonly labels?: MediaPlayerLabels; readonly className?: string; readonly alt?: string; readonly controls?: boolean }): ReactNode {
  if (asset.mimeType?.startsWith('image/')) return createElement(AssetImage, { asset, ...(className ? { className } : {}), ...(alt === undefined ? {} : { alt }) })
  if (asset.mimeType?.startsWith('video/')) return createElement(AssetVideo, { asset, controls, ...(className ? { className } : {}), ...(labels ? { labels } : {}) })
  if (asset.mimeType?.startsWith('audio/')) return createElement(AssetAudio, { asset, controls, ...(className ? { className } : {}), ...(labels ? { labels } : {}) })
  return createElement('a', { href: asset.url, download: asset.filename ?? undefined }, asset.filename ?? 'Download file')
}

export function Media({ kind, usage, resolveMedia }: {
  readonly kind: 'image' | 'video'
  readonly usage: AssetUsage
  readonly resolveMedia: MediaResolver
}) {
  const normalized = normalizeAssetUsage(usage)
  if (kind === 'image' || kind === 'video') {
    const resolved = resolveRenderableMedia(kind, normalized, resolveMedia)
    if (kind === 'video' && resolved) {
      const { aspectRatio, objectPosition } = mediaGeometry(resolved.asset.width, resolved.asset.height, normalized.framing)
      const player = createElement(MediaPlayer, { media: createElement('video', {
        src: resolved.asset.url, playsInline: true, preload: 'metadata',
        style: { display: 'block', width: '100%', aspectRatio, objectFit: 'cover', objectPosition },
      }) })
      const content = resolved.poster
        ? createElement('details', null,
          createElement('summary', null, createElement('img', {
            src: resolved.poster.url, alt: '', loading: 'lazy',
            style: { display: 'block', width: '100%', aspectRatio, objectFit: 'cover',
              objectPosition: mediaGeometry(resolved.poster.width, resolved.poster.height, normalized.poster?.framing).objectPosition },
          })), player)
        : player
      return normalized.caption
        ? createElement('figure', null, content, createElement('figcaption', null, normalized.caption))
        : content
    }
  }
  return domOutputSpecToReactElement(mediaRenderSpec(kind, normalized, resolveMedia))() as ReactNode
}

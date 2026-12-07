import { createElement } from 'react'
import type { ReactNode } from 'react'
import { domOutputSpecToReactElement } from '@tiptap/static-renderer/pm/react'
import { mediaGeometry, mediaRenderSpec, resolveRenderableMedia } from './render.js'
import type { MediaResolver } from './render.js'
import { normalizeAssetUsage } from './usage.js'
import type { AssetUsage } from './usage.js'
import { MediaPlayer } from './player.js'
export { MediaPlayer } from './player.js'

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

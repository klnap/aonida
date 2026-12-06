import type { DOMOutputSpec } from '@tiptap/pm/model'
import { mediaCropStyle, resolveMediaCrop } from './framing.js'
import type { MediaFraming } from './framing.js'
import type { AssetReference, AssetUsage } from './usage.js'

export interface ResolvedMedia {
  readonly url: string
  readonly kind: 'image' | 'video'
  /** Dimensions of the oriented source. */
  readonly width: number
  readonly height: number
}

export type MediaResolver = (reference: AssetReference) => ResolvedMedia | null | undefined

export function mediaGeometry(width: number, height: number, framing?: MediaFraming) {
  const crop = resolveMediaCrop(width, height, framing)
  const aspectRatio = (width * crop.width) / (height * crop.height)
  const objectPosition = mediaObjectPosition(crop)
  return {
    aspectRatio,
    imageStyle: mediaCropStyle(crop),
    objectPosition,
  }
}

/** CSS object-position percentages that select the same normalized source rectangle as mediaCropStyle. */
export function mediaObjectPosition(crop: ReturnType<typeof resolveMediaCrop>): string {
  const x = crop.width >= 1 ? 50 : crop.x / (1 - crop.width) * 100
  const y = crop.height >= 1 ? 50 : crop.y / (1 - crop.height) * 100
  return `${x.toFixed(4)}% ${y.toFixed(4)}%`
}

export function mediaRenderSpec(kind: 'image' | 'video', usage: AssetUsage, resolve?: MediaResolver): DOMOutputSpec {
  const resolved = resolveRenderableMedia(kind, usage, resolve)
  if (!resolved) return ['figure', { 'data-media-unavailable': kind }, usage.caption ?? 'Media unavailable']
  const content = kind === 'image' ? image(resolved.asset, usage.framing, usage.alt ?? '') : video(resolved.asset, usage, resolve)
  return usage.caption ? ['figure', {}, content, ['figcaption', {}, usage.caption]] : ['figure', {}, content]
}

export function resolveRenderableMedia(kind: 'image' | 'video', usage: AssetUsage, resolve?: MediaResolver) {
  const asset = resolve?.(usage)
  if (!usable(asset, kind)) return null
  const poster = kind === 'video' && usage.poster ? resolve?.(usage.poster) : undefined
  return { asset, ...(usable(poster, 'image') ? { poster } : {}) }
}

function image(asset: ResolvedMedia, framing: MediaFraming | undefined, alt: string): DOMOutputSpec {
  const { aspectRatio, imageStyle } = mediaGeometry(asset.width, asset.height, framing)
  const { left, top, width, height } = imageStyle
  return ['span', { style: `display:block;position:relative;overflow:hidden;aspect-ratio:${aspectRatio}` },
    ['img', { src: asset.url, alt, loading: 'lazy', style: `position:absolute;max-width:none;object-fit:fill;left:${left};top:${top};width:${width};height:${height}` }]]
}

function video(asset: ResolvedMedia, usage: AssetUsage, resolve?: MediaResolver): DOMOutputSpec {
  const { aspectRatio, objectPosition } = mediaGeometry(asset.width, asset.height, usage.framing)
  const player: DOMOutputSpec = ['video', {
    src: asset.url, controls: true, playsInline: true, preload: 'metadata',
    style: `display:block;width:100%;aspect-ratio:${aspectRatio};object-fit:cover;object-position:${objectPosition}`,
  }]
  const poster = usage.poster && resolve?.(usage.poster)
  if (!usable(poster, 'image')) return player
  return ['details', {}, ['summary', {}, 'Play video', image(poster, usage.poster?.framing, '')], player]
}

function usable(asset: ResolvedMedia | null | undefined, kind: ResolvedMedia['kind']): asset is ResolvedMedia {
  return !!asset && asset.kind === kind && Number.isFinite(asset.width) && asset.width > 0 &&
    Number.isFinite(asset.height) && asset.height > 0 &&
    !/[\u0000-\u0020\u007f\\]/.test(asset.url) && /^(?:https?:\/\/|\/(?!\/))/i.test(asset.url)
}

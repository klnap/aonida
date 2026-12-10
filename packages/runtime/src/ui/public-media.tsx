import type { ComponentPropsWithoutRef, CSSProperties } from 'react'
import { parsePublicMediaUrl } from '../../../modules/native/content/public/media-delivery.js'
import { mediaGeometry } from '../../../modules/native/media/render.js'
import type { MediaFraming } from '../../../modules/native/media/framing.js'

/** Fields may be absent when they were not selected through the Content API. */
export interface PublicMediaData {
  readonly url?: string | null
  readonly mimeType?: string | null
  readonly width?: number | null
  readonly height?: number | null
  readonly duration?: number | null
  readonly size?: number | null
  readonly alt?: string | null
  readonly caption?: string | null
  readonly framing?: MediaFraming | null
  readonly poster?: PublicMediaData | null
}

function geometry(data: PublicMediaData) {
  if (!data.width || !data.height || !Number.isFinite(data.width) || !Number.isFinite(data.height) || data.width <= 0 || data.height <= 0) return
  try { return mediaGeometry(data.width, data.height, data.framing ?? undefined) } catch { return }
}

export type ImageProps = Omit<ComponentPropsWithoutRef<'img'>, 'src' | 'alt' | 'width' | 'height' | 'children' | 'dangerouslySetInnerHTML'> & {
  readonly data: PublicMediaData | null | undefined
  readonly alt?: string
  readonly frameClassName?: string
}

/** Render the public delivery URL and the CMS framing, when dimensions are available. */
export function Image({ data, alt, className, frameClassName, style, ...props }: ImageProps) {
  if (!data) return null
  const src = parsePublicMediaUrl(data.url)
  if (!src) return null
  const frame = data.framing ? geometry(data) : undefined
  const image = <img {...props} src={src} alt={alt ?? data.alt ?? ''} width={data.width ?? undefined} height={data.height ?? undefined}
    className={className} style={frame ? { position: 'absolute', maxWidth: 'none', objectFit: 'fill', ...frame.imageStyle, ...style } : style} />
  return frame ? <span className={frameClassName} style={{ display: 'block', position: 'relative', overflow: 'hidden', aspectRatio: frame.aspectRatio }}>{image}</span> : image
}

export type VideoProps = Omit<ComponentPropsWithoutRef<'video'>, 'src' | 'poster'> & {
  readonly data: PublicMediaData | null | undefined
}

export function Video({ data, controls = true, style, width, height, ...props }: VideoProps) {
  if (!data) return null
  const src = parsePublicMediaUrl(data.url)
  if (!src) return null
  const frame = data.framing ? geometry(data) : undefined
  const framing: CSSProperties | undefined = frame ? { aspectRatio: frame.aspectRatio, objectFit: 'cover', objectPosition: frame.objectPosition } : undefined
  return <video {...props} src={src} poster={parsePublicMediaUrl(data.poster?.url)} controls={controls}
    width={width ?? data.width ?? undefined} height={height ?? (frame ? undefined : data.height ?? undefined)}
    style={framing ? { ...framing, ...style } : style} />
}

export type AudioProps = Omit<ComponentPropsWithoutRef<'audio'>, 'src'> & {
  readonly data: PublicMediaData | null | undefined
}

export function Audio({ data, controls = true, ...props }: AudioProps) {
  const src = parsePublicMediaUrl(data?.url)
  return src ? <audio {...props} src={src} controls={controls} /> : null
}

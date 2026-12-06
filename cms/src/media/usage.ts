import { normalizeMediaFraming } from './framing.js'
import type { MediaFraming } from './framing.js'

export interface AssetReference {
  readonly model: string
  readonly assetId: string
}

export interface PosterUsage extends AssetReference {
  readonly framing?: MediaFraming
}

export interface AssetUsage extends PosterUsage {
  readonly alt?: string
  readonly caption?: string
  readonly poster?: PosterUsage
}

export const MEDIA_IMAGE_NODE = 'mediaImage'
export const MEDIA_VIDEO_NODE = 'mediaVideo'

export function normalizeAssetUsage(value: unknown): AssetUsage {
  const raw = object(value, ['model', 'assetId', 'framing', 'alt', 'caption', 'poster'])
  const reference = normalizeReference(raw)
  const poster = raw.poster === undefined ? undefined : normalizeReference(object(raw.poster, ['model', 'assetId', 'framing']))
  return {
    ...reference,
    ...(raw.alt !== undefined ? { alt: shortText(raw.alt, 'alt') } : {}),
    ...(raw.caption !== undefined ? { caption: shortText(raw.caption, 'caption') } : {}),
    ...(poster ? { poster } : {}),
  }
}

function normalizeReference(raw: Record<string, unknown>): PosterUsage {
  if (typeof raw.model !== 'string' || !/^[a-z][a-z0-9-]*$/.test(raw.model) ||
    typeof raw.assetId !== 'string' || !/^doc_[0-9a-hjkmnp-tv-z]{26}$/.test(raw.assetId)) {
    throw new TypeError('Media usage requires an upload collection and a valid asset ID.')
  }
  return {
    model: raw.model,
    assetId: raw.assetId,
    ...(raw.framing !== undefined ? { framing: normalizeMediaFraming(raw.framing) } : {}),
  }
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new TypeError('Invalid media usage properties.')
  }
  return value as Record<string, unknown>
}

function shortText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length > 2000) throw new TypeError(`Invalid media ${label}.`)
  return value
}

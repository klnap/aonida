import type { CompiledModel } from '../schema.js'
import type { ContentAPIOptions } from '../types.js'

/** Public delivery accepts stable HTTP(S) addresses without credentials or authorization tokens. */
export function parsePublicMediaUrl(address: unknown): string | undefined {
  if (typeof address !== 'string' || /[\u0000-\u0020\u007f\\]/.test(address)) return undefined
  try {
    const url = new URL(address)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password &&
      !url.href.includes('?') && !url.href.includes('#')) return url.href
  } catch { /* Invalid addresses are ineligible for public delivery. */ }
}

export function resolvePublicMediaUrl(resolve: ContentAPIOptions['publicMediaUrl'], resource: { model: string; id: string }) {
  return parsePublicMediaUrl(resolve?.(resource))
}

export function allowsPublicMedia(model: CompiledModel, options?: ContentAPIOptions): boolean {
  return Boolean(model.upload && (options?.publicMediaCollections?.includes(model.id) ?? model.contentPublic))
}

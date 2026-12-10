import type { CompiledModel } from '../../../../runtime/src/schema.js'
import type { ContentAPIOptions } from '../../../../runtime/src/types.js'

/** Public delivery accepts HTTP(S) URLs without credentials, fragments or non-transformation query parameters. */
export function parsePublicMediaUrl(address: unknown): string | undefined {
  if (typeof address !== 'string' || /[\u0000-\u0020\u007f\\]/.test(address)) return undefined
  try {
    const url = new URL(address)
    const transformKeys = new Set(['w', 'h', 'q', 'fit', 'auto', 'fm', 'dpr', 'blur', 'bg'])
    const entries = [...url.searchParams]
    const queryIsSafe = entries.length <= 8 && new Set(entries.map(([key]) => key)).size === entries.length &&
      entries.every(([key, value]) => transformKeys.has(key) && /^[a-z0-9,#.-]{1,32}$/i.test(value))
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && queryIsSafe && !url.hash) return url.href
  } catch { /* Invalid addresses are ineligible for public delivery. */ }
}

export function resolvePublicMediaUrl(resolve: ContentAPIOptions['publicMediaUrl'], resource: { model: string; id: string }, asset?: import('./database.js').ContentAssetDeliveryRecord) {
  return parsePublicMediaUrl(resolve?.(resource, asset))
}

export function allowsPublicMedia(model: CompiledModel, options?: ContentAPIOptions): boolean {
  return Boolean(model.upload && (options?.publicMediaCollections?.includes(model.id) ?? model.contentPublic))
}

import { resolveContentLinks } from './url.js'
import type { ContentLinkResolver } from './url.js'
import { getSchema } from '@tiptap/core'
import type { AnyExtension, Extensions, JSONContent } from '@tiptap/core'
import { renderToHTMLString, serializeAttrsToHTMLString } from '@tiptap/static-renderer/pm/html-string'
import { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { RichTextFeatureDefinition } from '../../../../runtime/src/types.js'
import { RichTextFeatureRegistry } from './features.js'
import { defaultRichTextLimits, validateAndNormalizeRichText } from './validation.js'
import { composeHeadingAnchor, headingLevel, isHeadingAnchor } from './heading-anchors.js'
import { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE } from '../../media/usage.js'
import type { AssetReference } from '../../media/usage.js'
import type { MediaResolver, ResolvedMedia } from '../../media/render.js'
import type { TableOfContentsItem } from './heading-anchors.js'

export type { ContentLinkResolver } from './url.js'
export { isSafeRichTextUrl, parseContentLink } from './url.js'
export { defaultRichTextLimits, isRichTextRequiredValue, RichTextValidationError, validateAndNormalizeRichText } from './validation.js'
export type { RichTextLimits } from './validation.js'
export type { TableOfContentsItem } from './heading-anchors.js'

export type RichTextData = Pick<JSONContent, 'content' | 'attrs' | 'marks'> & { readonly type: 'doc' }
export type RichTextDataWithToc = RichTextData & { readonly toc: readonly TableOfContentsItem[] }

/** Keep response-only TOC data outside the canonical document validator. */
export function richTextRenderingDocument(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'toc')) return value
  const { toc: _toc, ...document } = value as Record<string, unknown>
  return document
}

/**
 * Remove Content API response-only asset metadata before ProseMirror validation,
 * while allowing the existing media renderer to use that public metadata as a
 * fallback when no caller resolver can provide the asset.
 */
export function prepareRichTextRendering(value: unknown, resolveMedia?: MediaResolver): {
  readonly document: unknown
  readonly resolveMedia?: MediaResolver
  readonly containsMediaNodes: boolean
  readonly empty: boolean
} {
  const source = richTextRenderingDocument(value)
  const embedded = new Map<string, ResolvedMedia>()
  const ancestors = new WeakSet<object>()
  let visitedValues = 0
  let visitedNodes = 0
  let containsMediaNodes = false
  const key = (reference: AssetReference) => JSON.stringify([reference.model, reference.assetId])

  function visit(current: unknown, depth = 0, arrayDepth = 0): unknown {
    if (!current || typeof current !== 'object') return current
    if (depth > defaultRichTextLimits.maxDepth || arrayDepth > defaultRichTextLimits.maxDepth ||
      ++visitedValues > defaultRichTextLimits.maxNodes * 8) {
      throw new RangeError('Rich Text exceeds the rendering preparation limits.')
    }
    if (ancestors.has(current)) throw new TypeError('Rich Text must not contain cycles.')
    ancestors.add(current)
    try {
      if (Array.isArray(current)) {
        let changed = false
        const children = current.map(child => {
          const next = visit(child, depth, arrayDepth + 1)
          changed ||= next !== child
          return next
        })
        return changed ? children : current
      }
      if (++visitedNodes > defaultRichTextLimits.maxNodes) throw new RangeError('Rich Text contains too many nodes.')
      const node = current as Record<string, unknown>
      const attrs = node.attrs && typeof node.attrs === 'object' && !Array.isArray(node.attrs)
        ? node.attrs as Record<string, unknown>
        : undefined
      let nextAttrs = attrs
      if ((node.type === MEDIA_IMAGE_NODE || node.type === MEDIA_VIDEO_NODE) && attrs && Object.hasOwn(attrs, 'asset')) {
        containsMediaNodes = true
        const usage = attrs.usage && typeof attrs.usage === 'object' && !Array.isArray(attrs.usage)
          ? attrs.usage as Record<string, unknown>
          : undefined
        const asset = attrs.asset && typeof attrs.asset === 'object' && !Array.isArray(attrs.asset)
          ? attrs.asset as Record<string, unknown>
          : undefined
        if (usage && typeof usage.model === 'string' && typeof usage.assetId === 'string' && asset) {
          const reference = { model: usage.model, assetId: usage.assetId }
          const kind = node.type === MEDIA_IMAGE_NODE ? 'image' : 'video'
          registerEmbedded(reference, asset, kind)
          const posterUsage = usage.poster && typeof usage.poster === 'object' && !Array.isArray(usage.poster)
            ? usage.poster as Record<string, unknown>
            : undefined
          const posterAsset = asset.poster && typeof asset.poster === 'object' && !Array.isArray(asset.poster)
            ? asset.poster as Record<string, unknown>
            : undefined
          if (kind === 'video' && posterUsage && typeof posterUsage.model === 'string' &&
            typeof posterUsage.assetId === 'string' && posterAsset) {
            registerEmbedded({ model: posterUsage.model, assetId: posterUsage.assetId }, posterAsset, 'image')
          }
        }
        const { asset: _asset, ...publicAttrs } = attrs
        nextAttrs = publicAttrs
      }
      const children = Array.isArray(node.content) ? visit(node.content, depth + 1, 0) : node.content
      if (nextAttrs === attrs && children === node.content) return current
      return { ...node, ...(nextAttrs ? { attrs: nextAttrs } : {}), ...(children !== undefined ? { content: children } : {}) }
    } finally {
      ancestors.delete(current)
    }
  }

  function registerEmbedded(reference: AssetReference, asset: Record<string, unknown>, kind: ResolvedMedia['kind']): void {
    if (typeof reference.model !== 'string' || typeof reference.assetId !== 'string' ||
      typeof asset.url !== 'string' || !safeEmbeddedMediaUrl(asset.url) ||
      typeof asset.width !== 'number' || !Number.isFinite(asset.width) || asset.width <= 0 || asset.width > 1_000_000 ||
      typeof asset.height !== 'number' || !Number.isFinite(asset.height) || asset.height <= 0 || asset.height > 1_000_000) return
    embedded.set(key(reference), { url: asset.url, kind, width: asset.width, height: asset.height })
  }

  const document = visit(source)
  const isEmpty = !!document && typeof document === 'object' && !Array.isArray(document) &&
    (document as Record<string, unknown>).type === 'doc' &&
    Array.isArray((document as Record<string, unknown>).content) && ((document as Record<string, unknown>).content as unknown[]).length === 0
  const mediaResolver: MediaResolver | undefined = embedded.size
    ? reference => resolveMedia?.(reference) ?? embedded.get(key(reference))
    : resolveMedia
  return { document, ...(mediaResolver ? { resolveMedia: mediaResolver } : {}), containsMediaNodes, empty: isEmpty }
}

function safeEmbeddedMediaUrl(value: string): boolean {
  if (!value || /[\u0000-\u0020\u007f\\]/.test(value)) return false
  if (value.startsWith('/') && !value.startsWith('//')) return true
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
  } catch {
    return false
  }
}
export { RichTextFeatureRegistry } from './features.js'

export interface RichTextRenderOptions {
  readonly resolveLink?: ContentLinkResolver
  readonly resolveMedia?: import('../../media/render.js').MediaResolver
  readonly features?: readonly RichTextFeatureDefinition[]
  readonly featureNames?: readonly string[]
  /** Stable, consumer-controlled namespace for this Rich Text instance's heading IDs. */
  readonly idPrefix?: string
}

/** Builds the deterministic ProseMirror extension set used by a field. */
export function getRichTextExtensions(options: RichTextRenderOptions = {}): Extensions {
  const registry = RichTextFeatureRegistry.fromFeatures(options.features ?? [], options.resolveMedia)
  return registry.resolve(options.featureNames ?? options.features?.map(feature => feature.name))
}

export function getRichTextRenderingExtensions(options: RichTextRenderOptions, prepared: ReturnType<typeof prepareRichTextRendering>): Extensions {
  const selected = options.featureNames ?? options.features?.map(feature => feature.name)
  const featureNames = prepared.containsMediaNodes
    ? [...new Set([...(selected ?? []), 'media'])]
    : selected
  return getRichTextExtensions({
    ...options,
    ...(prepared.resolveMedia ? { resolveMedia: prepared.resolveMedia } : {}),
    ...(featureNames ? { featureNames } : {}),
  })
}

/** Render canonical JSON to escaped semantic HTML without a DOM or initialized runtime. */
export function renderRichTextToHTML(value: unknown, options: RichTextRenderOptions = {}): string {
  const prepared = prepareRichTextRendering(value, options.resolveMedia)
  if (prepared.empty) return ''
  const extensions = getRichTextRenderingExtensions(options, prepared)
  // Rendering consumes the CMS-authored heading identity. Legacy documents are
  // normalized by public serialization before they reach consumers; rendering
  // must not invent or deduplicate anchors independently.
  const content = validateAndNormalizeRichText(prepared.document, extensions, { normalizeIds: false, normalizeAnchors: false })
  return renderToHTMLString({ content: resolveContentLinks(content, options.resolveLink), extensions, options: { nodeMapping: {
    heading: ({ node, children }) => {
      const tag = `h${headingLevel(node.attrs.level)}`
      const anchor = node.attrs.anchor
      const id = isHeadingAnchor(anchor) ? composeHeadingAnchor(anchor, options.idPrefix) : undefined
      return `<${tag}${serializeAttrsToHTMLString(id ? { id } : undefined)}>${Array.isArray(children) ? children.join('') : children ?? ''}</${tag}>`
    },
  } } })
}

/** Extract plain text from the same validated ProseMirror document. */
export function richTextToPlainText(value: unknown, options: RichTextRenderOptions = {}): string {
  const prepared = prepareRichTextRendering(value)
  if (prepared.empty) return ''
  const extensions = getRichTextRenderingExtensions(options, prepared)
  const content = validateAndNormalizeRichText(prepared.document, extensions, { normalizeIds: false })
  const document = ProseMirrorNode.fromJSON(getSchema(extensions), content)
  return document.textBetween(0, document.content.size, '\n')
}

export function validateRichText(value: unknown, extensions: readonly AnyExtension[], normalizeIds = true): JSONContent {
  return validateAndNormalizeRichText(value, [...extensions], { normalizeIds })
}

import { resolveContentLinks } from './url.js'
import type { ContentLinkResolver } from './url.js'
import { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE, normalizeAssetUsage } from '../../media/usage.js'
import type { AssetUsage } from '../../media/usage.js'
import { getSchema } from '@tiptap/core'
import { renderToReactElement } from '@tiptap/static-renderer/pm/react'
import { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { ReactNode } from 'react'
import { createElement } from 'react'
import type { RichTextFeatureDefinition } from '../../../../runtime/src/types.js'
import { getRichTextRenderingExtensions, prepareRichTextRendering, validateRichText } from './index.js'
import { composeHeadingAnchor, headingLevel, isHeadingAnchor } from './heading-anchors.js'
export { TableOfContents } from './toc.js'
export type { TableOfContentsItem } from './heading-anchors.js'
export type { RichTextData, RichTextDataWithToc } from './index.js'

export function RichText(props: {
  readonly resolveLink?: ContentLinkResolver
  readonly renderMedia?: (usage: AssetUsage) => ReactNode
  readonly resolveMedia?: import('../../media/render.js').MediaResolver
  readonly features?: readonly RichTextFeatureDefinition[]
  readonly featureNames?: readonly string[]
  readonly className?: string
  /** Stable, consumer-controlled namespace for this Rich Text instance's heading IDs. */
  readonly idPrefix?: string
} & ({
  readonly data: unknown
  readonly content?: never
} | {
  /** @deprecated Use data. Kept for compatibility with existing consumers. */
  readonly content: unknown
  readonly data?: never
})) {
  const source = 'data' in props ? props.data : props.content
  if (source === null || source === undefined) return null
  const prepared = prepareRichTextRendering(source, props.resolveMedia)
  if (prepared.empty) return null
  const extensions = getRichTextRenderingExtensions({ ...(props.resolveMedia ? { resolveMedia: props.resolveMedia } : {}), ...(props.features ? { features: props.features } : {}), ...(props.featureNames ? { featureNames: props.featureNames } : {}) }, prepared)
  const content = validateRichText(prepared.document, extensions, false)
  const renderMedia = props.renderMedia
  const tree = renderToReactElement({
    content: ProseMirrorNode.fromJSON(getSchema(extensions), resolveContentLinks(content, props.resolveLink)), extensions,
    options: { nodeMapping: {
      heading: ({ node, children }) => {
        const tag = `h${headingLevel(node.attrs.level)}`
        const anchor = node.attrs.anchor
        const id = isHeadingAnchor(anchor) ? composeHeadingAnchor(anchor, props.idPrefix) : undefined
        return createElement(tag, id ? { id } : undefined, children)
      },
      ...(renderMedia ? {
      [MEDIA_IMAGE_NODE]: ({ node }) => renderMedia(normalizeAssetUsage(node.attrs.usage)),
      [MEDIA_VIDEO_NODE]: ({ node }) => renderMedia(normalizeAssetUsage(node.attrs.usage)),
      } : {}),
    } },
  })
  return props.className ? <div className={props.className}>{tree}</div> : tree
}

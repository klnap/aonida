import { Fragment, createElement } from 'react'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { parsePublicMediaUrl } from '../../../modules/native/content/public/media-delivery.js'
import { composeHeadingAnchor, headingLevel, isHeadingAnchor } from '../../../modules/native/content/rich-text/heading-anchors.js'
import { isSafeRichTextUrl, parseContentLink } from '../../../modules/native/content/rich-text/url.js'
import type { ContentLinkResolver } from '../../../modules/native/content/rich-text/url.js'
import type { RichTextData, RichTextDataWithToc, RichTextMark, RichTextNode } from '@aonida/sdk'
import { Image, Video } from './public-media.js'
import type { PublicMediaData } from './public-media.js'

export interface RichTextRenderers {
  readonly nodes?: Readonly<Record<string, (context: { readonly node: RichTextNode; readonly children: ReactNode }) => ReactNode>>
  readonly marks?: Readonly<Record<string, (context: { readonly mark: RichTextMark; readonly children: ReactNode }) => ReactNode>>
}

export interface RichTextProps extends Pick<ComponentPropsWithoutRef<'div'>, 'className' | 'id' | 'lang' | 'dir' | 'aria-label'> {
  readonly data: RichTextData | RichTextDataWithToc | null | undefined
  readonly idPrefix?: string
  readonly resolveLink?: ContentLinkResolver
  readonly renderers?: RichTextRenderers
  readonly taskLabels?: { readonly checked: string; readonly unchecked: string }
}

const nodeTags = {
  paragraph: 'p', blockquote: 'blockquote', bulletList: 'ul', orderedList: 'ol',
  listItem: 'li', taskList: 'ul', tableRow: 'tr', tableCell: 'td', tableHeader: 'th',
} as const

const markTags = { bold: 'strong', italic: 'em', strike: 's', underline: 'u', code: 'code' } as const

function boundedInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined
}

function renderLink(href: unknown, children: ReactNode, resolveLink?: ContentLinkResolver): ReactNode {
  if (typeof href !== 'string') return children
  const target = parseContentLink(href)
  const resolved = target ? resolveLink?.(target) : href
  return resolved && !parseContentLink(resolved) && isSafeRichTextUrl(resolved)
    ? <a href={resolved.trim()}>{children}</a>
    : children
}

function embeddedMedia(node: RichTextNode) {
  const value = node.attrs?.asset
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const data = value as PublicMediaData
  if (!parsePublicMediaUrl(data.url)) return null
  const media = node.type === 'mediaImage'
    ? <Image data={data} loading="lazy" />
    : <Video data={data} playsInline preload="metadata" />
  return <figure>{media}{typeof data.caption === 'string' && data.caption ? <figcaption>{data.caption}</figcaption> : null}</figure>
}

/** Render the authorized Content API document using native React elements. */
export function RichText({ data, idPrefix, resolveLink, renderers, taskLabels, ...wrapper }: RichTextProps) {
  if (data?.type !== 'doc' || !Array.isArray(data.content) || !data.content.length) return null

  function renderMark(mark: RichTextMark, children: ReactNode): ReactNode {
    if (!mark || typeof mark.type !== 'string') return children
    if (mark.type === 'link') return renderLink(mark.attrs?.href, children, resolveLink)
    if (renderers?.marks && Object.hasOwn(renderers.marks, mark.type)) {
      return renderers.marks[mark.type]!({ mark, children })
    }
    if (!Object.hasOwn(markTags, mark.type)) return children
    return createElement(markTags[mark.type as keyof typeof markTags], null, children)
  }

  function renderNode(node: RichTextNode, depth: number): ReactNode {
    if (!node || typeof node.type !== 'string' || depth > 64) return null
    const attrs = node.attrs
    let children: ReactNode = typeof node.text === 'string' && node.type === 'text' ? node.text
      : Array.isArray(node.content) ? node.content.map((child, index) => <Fragment key={index}>{renderNode(child, depth + 1)}</Fragment>)
      : null

    if (node.type === 'text') {
      if (Array.isArray(node.marks)) for (const mark of [...node.marks].reverse()) children = renderMark(mark, children)
      return children
    }
    // Headings always own the authoritative anchor used by TableOfContents.
    if (node.type === 'heading') {
      const anchor = attrs?.anchor
      const id = isHeadingAnchor(anchor) ? composeHeadingAnchor(anchor, idPrefix) : undefined
      return createElement(`h${headingLevel(attrs?.level)}`, { id }, children)
    }
    if (renderers?.nodes && Object.hasOwn(renderers.nodes, node.type)) {
      return renderers.nodes[node.type]!({ node, children })
    }
    if (node.type === 'mediaImage' || node.type === 'mediaVideo') return embeddedMedia(node)
    if (node.type === 'hardBreak') return <br />
    if (node.type === 'horizontalRule') return <hr />
    if (node.type === 'table') return <table><tbody>{children}</tbody></table>
    if (node.type === 'codeBlock') {
      const language = attrs?.language
      return <pre><code className={typeof language === 'string' && /^[\w+-]{1,40}$/.test(language) ? `language-${language}` : undefined}>{children}</code></pre>
    }
    if (node.type === 'taskItem') {
      const checked = attrs?.checked === true
      const label = checked ? taskLabels?.checked ?? 'Completed task' : taskLabels?.unchecked ?? 'Incomplete task'
      return <li><input type="checkbox" checked={checked} disabled aria-label={label} />{children}</li>
    }
    if (!Object.hasOwn(nodeTags, node.type)) return children
    const tag = nodeTags[node.type as keyof typeof nodeTags]
    if (tag === 'td' || tag === 'th') {
      return createElement(tag, { colSpan: boundedInteger(attrs?.colspan, 1, 100), rowSpan: boundedInteger(attrs?.rowspan, 1, 100) }, children)
    }
    if (tag === 'ol') return <ol start={boundedInteger(attrs?.start, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)}>{children}</ol>
    return createElement(tag, null, children)
  }

  const children = data.content.map((node, index) => <Fragment key={index}>{renderNode(node, 1)}</Fragment>)
  return Object.values(wrapper).some(value => value !== undefined) ? <div {...wrapper}>{children}</div> : <>{children}</>
}

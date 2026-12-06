import { createElement, type ReactNode } from 'react'
import { composeHeadingAnchor, isHeadingAnchor } from './heading-anchors.js'
import type { TableOfContentsItem } from './heading-anchors.js'
export type { TableOfContentsItem } from './heading-anchors.js'

interface TocNode extends TableOfContentsItem { children: TocNode[] }

function buildTocTree(items: readonly TableOfContentsItem[]): TocNode[] {
  const roots: TocNode[] = []
  const stack: TocNode[] = []
  for (const item of items) {
    if (!item || !isHeadingAnchor(item.id) || typeof item.text !== 'string' || !item.text.trim() ||
      !Number.isInteger(item.level) || item.level < 1 || item.level > 6) continue
    const node: TocNode = { ...item, children: [] }
    while (stack.length && stack[stack.length - 1]!.level >= node.level) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push(node)
  }
  return roots
}

export interface TableOfContentsProps {
  readonly data: readonly TableOfContentsItem[] | null | undefined
  readonly idPrefix?: string
  readonly 'aria-label'?: string
  readonly className?: string
}

/** Render CMS-provided TOC data as accessible, framework-independent fragment links. */
export function TableOfContents(props: TableOfContentsProps): ReactNode {
  if (!props.data?.length) return null
  const tree = buildTocTree(props.data)
  if (!tree.length) return null
  const renderItems = (items: readonly TocNode[]): ReactNode => createElement('ul', null, ...items.map(item => {
    const id = composeHeadingAnchor(item.id, props.idPrefix)
    return createElement('li', { key: item.id },
      createElement('a', { href: `#${encodeURIComponent(id)}` }, item.text),
      item.children.length ? renderItems(item.children) : null)
  }))
  return createElement('nav', {
    'aria-label': props['aria-label'] ?? 'Table of contents',
    ...(props.className ? { className: props.className } : {}),
  }, renderItems(tree))
}

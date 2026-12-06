/** Public heading identity, separate from the editor's internal node ID. */
export interface TableOfContentsItem {
  readonly id: string
  readonly level: number
  readonly text: string
}

const anchorLimit = 80
const headingTextLimit = 512
export function headingLevel(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6 ? value : 1
}

const anchorPattern = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u
export function isHeadingAnchor(value: unknown): value is string {
  return typeof value === 'string' && value.length <= anchorLimit && value === value.toLowerCase() &&
    value === value.normalize('NFC') && anchorPattern.test(value)
}

export function composeHeadingAnchor(anchor: string, prefix?: string): string {
  if (!isHeadingAnchor(anchor) || prefix !== undefined && !isHeadingAnchor(prefix)) {
    throw new TypeError('Heading anchors and prefixes must be lowercase, hyphen-separated letters or numbers.')
  }
  return prefix === undefined ? anchor : `${prefix}-${anchor}`
}

function clip(value: string, limit: number): string {
  const end = value.charCodeAt(limit - 1)
  return value.slice(0, end >= 0xd800 && end <= 0xdbff ? limit - 1 : limit)
}

function asNode(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Read visible inline text in order. Formatting marks do not affect the result. */
function headingText(heading: unknown): string {
  let text = ''
  let space = false
  function visit(value: unknown): void {
    const node = asNode(value)
    if (!node || text.length >= headingTextLimit) return
    const run = node.type === 'text' && typeof node.text === 'string' ? node.text
      : node.type === 'hardBreak' ? ' ' : undefined
    if (run !== undefined) {
      const content = run.trim()
      if (content) {
        const separator = text && (space || /^\s/u.test(run)) ? ' ' : ''
        text += clip(separator + content.replace(/\s+/gu, ' '), headingTextLimit - text.length)
      }
      space = /\s$/u.test(run) || (!run && space)
    } else if (Array.isArray(node.content)) {
      for (const child of node.content) {
        visit(child)
        if (text.length >= headingTextLimit) break
      }
    }
  }
  visit(heading)
  return text.trimEnd()
}

function slug(text: string): string {
  const value = text.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[Łł]/g, 'l').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').normalize('NFC')
  // Keep room for suffixes without making long slugs compete for the same truncated stem.
  return clip(value, anchorLimit - 12).replace(/-+$/g, '') || 'heading'
}

interface HeadingCandidate<Key> {
  readonly key: Key
  readonly anchor: unknown
  readonly text: () => string
}

/** Reserve every valid existing ID first. For indistinguishable duplicates, document order wins. */
export function allocateHeadingAnchors<Key>(
  headings: readonly HeadingCandidate<Key>[],
  preferred?: (anchor: string, key: Key) => boolean,
  allowEmpty = true,
): ReadonlyMap<Key, string> {
  const owners = new Map<string, Key>()
  for (const { key, anchor } of headings) {
    if (!isHeadingAnchor(anchor)) continue
    const current = owners.get(anchor)
    if (!owners.has(anchor) || preferred?.(anchor, key) && !preferred(anchor, current!)) owners.set(anchor, key)
  }

  const occupied = new Set(owners.keys())
  const cursors = new Map<string, number>()
  const changes = new Map<Key, string>()
  for (const { key, anchor, text } of headings) {
    if (isHeadingAnchor(anchor) && owners.get(anchor) === key) continue
    const label = text()
    if (!allowEmpty && !label && (anchor === null || anchor === undefined)) continue
    const base = slug(label)
    let id = base
    if (occupied.has(id)) {
      let number = cursors.get(base) ?? 2
      do {
        const suffix = `-${number++}`
        id = clip(base, anchorLimit - suffix.length).replace(/-+$/g, '') + suffix
      } while (occupied.has(id))
      cursors.set(base, number)
    }
    occupied.add(id)
    changes.set(key, id)
  }
  return changes
}

function visitHeadings(value: unknown, visit: (node: Record<string, unknown>) => void): void {
  let nodes = 0
  function walk(value: unknown, depth: number): void {
    const node = asNode(value)
    if (!node) return
    if (++nodes > 20_000 || depth > 64) throw new RangeError('Rich Text exceeds the heading traversal limits.')
    if (node.type === 'heading') visit(node)
    if (Array.isArray(node.content)) for (const child of node.content) walk(child, depth + 1)
  }
  walk(value, 0)
}

/** Reuse the same allocation policy for persisted and legacy canonical JSON. */
export function normalizeHeadingAnchors<T>(document: T): T {
  const headings: HeadingCandidate<number>[] = []
  visitHeadings(document, node => headings.push({ key: headings.length, anchor: asNode(node.attrs)?.anchor, text: () => headingText(node) }))
  const changes = allocateHeadingAnchors(headings)
  if (!changes.size) return document

  let index = 0
  function apply(value: unknown): unknown {
    const node = asNode(value)
    if (!node) return value
    const anchor = node.type === 'heading' ? changes.get(index++) : undefined
    const content = Array.isArray(node.content) ? node.content.map(apply) : undefined
    const changedContent = content?.some((child, index) => child !== (node.content as unknown[])[index])
    if (!anchor && !changedContent) return node
    return { ...node, ...(anchor ? { attrs: { ...asNode(node.attrs), anchor } } : {}), ...(changedContent ? { content } : {}) }
  }
  return apply(document) as T
}

export function extractTableOfContents(document: unknown): TableOfContentsItem[] {
  const items: TableOfContentsItem[] = []
  visitHeadings(document, node => {
    const attrs = asNode(node.attrs)
    const id = attrs?.anchor
    if (!isHeadingAnchor(id)) return
    const level = headingLevel(attrs?.level)
    const text = headingText(node)
    if (text) items.push({ id, level, text })
  })
  return items
}

export { headingText }

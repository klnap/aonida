import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import { allocateHeadingAnchors, headingText, isHeadingAnchor } from './heading-anchors.js'

const attribute = 'data-heading-anchor'

export const HeadingAnchor = Extension.create({
  name: 'headingAnchor',

  addGlobalAttributes() {
    return [{
      types: ['heading'],
      attributes: {
        anchor: {
          default: null,
          parseHTML: element => {
            const value = element.getAttribute(attribute)
            return isHeadingAnchor(value) ? value : null
          },
          renderHTML: attrs => isHeadingAnchor(attrs.anchor) ? { [attribute]: attrs.anchor, tabindex: '-1' } : {},
        },
      },
    }]
  },

  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction(transactions, previous, current) {
        if (!transactions.some(transaction => transaction.docChanged)) return null
        const start = previous.doc.content.findDiffStart(current.doc.content)
        if (start === null) return null
        const ends = previous.doc.content.findDiffEnd(current.doc.content)
        const before = previous.doc.resolve(start)
        const after = current.doc.resolve(start)
        // An inline-only edit in an existing block cannot introduce a heading or
        // change its identity. Avoid walking unrelated headings on normal typing.
        if (ends && before.parent.isTextblock && before.parent.sameMarkup(after.parent) &&
          Math.max(start, ends.a) <= before.end() && Math.max(start, ends.b) <= after.end() &&
          (after.parent.type.name !== 'heading' || isHeadingAnchor(after.parent.attrs.anchor))) return null

        const headings: { key: number; anchor: unknown; text: () => string }[] = []
        const seen = new Set<string>()
        const duplicates = new Set<string>()
        let needsAnchor = false
        current.doc.descendants((node, pos) => {
          if (node.type.name !== 'heading') return
          const anchor: unknown = node.attrs.anchor
          if (isHeadingAnchor(anchor)) {
            if (seen.has(anchor)) duplicates.add(anchor)
            seen.add(anchor)
          } else if (node.content.size || anchor !== null) needsAnchor = true
          headings.push({ key: pos, anchor, text: () => headingText(node.toJSON()) })
          return false
        })
        if (!needsAnchor && !duplicates.size) return null

        // Track the surviving original through the user's steps before allocating
        // IDs. Inserting a copy before it must never move its established anchor.
        const mapped = new Map<string, number>()
        const inherited = new Map<number, string>()
        const mapping = new Mapping()
        for (const transaction of transactions) mapping.appendMapping(transaction.mapping)
        previous.doc.descendants((node, pos) => {
          if (node.type.name !== 'heading') return
          const anchor: unknown = node.attrs.anchor
          if (!isHeadingAnchor(anchor)) return false
          const edge = mapping.mapResult(pos, 1)
          let target = edge.pos
          let replacement = !edge.deleted ? current.doc.nodeAt(target) : null
          if (replacement?.type.name !== 'heading' && node.content.size) {
            // A block type/level command may replace the opening token while
            // preserving the heading's inline content through a mapped gap.
            const inside = mapping.mapResult(pos + 1, 1)
            if (!inside.deleted) {
              const location = current.doc.resolve(inside.pos)
              if (location.depth > 0 && location.parent.type.name === 'heading') {
                target = location.before()
                replacement = location.parent
              }
            }
          }
          if (replacement?.type.name !== 'heading') return false
          if (needsAnchor && !isHeadingAnchor(replacement.attrs.anchor) && !inherited.has(target)) {
            inherited.set(target, anchor)
          }
          if ((replacement.attrs.anchor === anchor && duplicates.has(anchor) || inherited.get(target) === anchor) && !mapped.has(anchor)) {
            mapped.set(anchor, target)
          }
          return false
        })

        // Blank paragraphs converted via the toolbar get a readable anchor as
        // soon as they have text. The server also assigns a fallback to empty headings.
        const effective = inherited.size ? headings.map(item => inherited.has(item.key) ? { ...item, anchor: inherited.get(item.key) } : item) : headings
        const allocated = allocateHeadingAnchors(effective, (anchor, pos) => mapped.get(anchor) === pos, false)
        const changes = new Map([...inherited, ...allocated])
        if (!changes.size) return null
        const update = current.tr
        for (const [pos, value] of changes) update.setNodeAttribute(pos, 'anchor', value)
        return update.setStoredMarks(current.storedMarks).setMeta('addToHistory', false)
      },
    })]
  },
})

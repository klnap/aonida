import type { Editor } from '@tiptap/core'
import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const maxSelectedTextLength = 2048
const inlineAtomMarker = '\ufffc'

/** Ephemeral editor-local range state. Do not serialize or log it. */
export interface RichTextSelectionRange {
  readonly from: number
  readonly to: number
  readonly start: { readonly blockId: string; readonly offset: number }
  readonly end: { readonly blockId: string; readonly offset: number }
  readonly selectedText: string
}

export type RichTextSelectionRecovery =
  | { readonly status: 'attached'; readonly range: RichTextSelectionRange }
  | { readonly status: 'detached'; readonly reason: 'invalid-range' | 'unsupported-range' | 'missing-identity' | 'ambiguous-identity' | 'content-changed' }

/** Captures a non-empty text selection by stable text-block identity and PM offsets. */
export function captureRichTextSelection(doc: ProseMirrorNode, from: number, to: number): RichTextSelectionRecovery {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from >= to || to > doc.content.size)
    return detached('invalid-range')

  const selectedText = doc.textBetween(from, to, '\n', inlineAtomMarker)
  if (!selectedText || selectedText.includes(inlineAtomMarker) || selectedText.length > maxSelectedTextLength)
    return detached('unsupported-range')

  // Unicode mode treats a complete surrogate pair as one code point.
  if (/[\uD800-\uDFFF]/u.test(selectedText)) return detached('invalid-range')

  const start = textBlockAt(doc, from)
  const end = textBlockAt(doc, to)
  if (!start || !end || !start.id || !end.id) return detached('missing-identity')
  const blocks = textBlocksById(doc, [start.id, end.id])
  if (blocks.get(start.id)?.count !== 1 || blocks.get(end.id)?.count !== 1) return detached('ambiguous-identity')
  return {
    status: 'attached',
    range: { from, to, start: { blockId: start.id, offset: start.offset }, end: { blockId: end.id, offset: end.offset }, selectedText },
  }
}

/** Maps an editor-local range through every step in one transaction. Edge insertions stay outside the selection. */
export function mapRichTextSelection(range: RichTextSelectionRange, transaction: Transaction): RichTextSelectionRecovery {
  if (!transaction.docChanged) return { status: 'attached', range }
  let from = range.from
  let to = range.to
  let current = range
  let blockWasRemoved = false
  let selectionWasReplaced = false
  for (const [index, map] of transaction.mapping.maps.entries()) {
    const after = transaction.docs[index + 1] ?? transaction.doc
    let coversSelection = false
    let replacementInsideSelection = false
    let nextFrom = map.map(from, 1)
    let nextTo = map.map(to, -1)
    map.forEach((oldStart, oldEnd, newStart, newEnd) => {
      if (oldEnd > oldStart && oldStart <= from && oldEnd >= to) {
        coversSelection = true
        replacementInsideSelection ||= newEnd > newStart
      } else if (newEnd > newStart) {
        if (oldStart > from && oldEnd < to) selectionWasReplaced = true
        if (oldStart <= from && oldEnd > from) nextFrom = Math.max(nextFrom, newEnd)
        if (oldStart < to && oldEnd >= to) nextTo = Math.min(nextTo, newStart)
      }
    })
    if (coversSelection) {
      const blocks = textBlocksById(after, [current.start.blockId, current.end.blockId])
      if (!blocks.has(current.start.blockId) || !blocks.has(current.end.blockId)) {
        blockWasRemoved = true
      } else if (blocks.get(current.start.blockId)?.count === 1 && blocks.get(current.end.blockId)?.count === 1 && nextFrom >= nextTo) {
        selectionWasReplaced = true
      } else if (blocks.get(current.start.blockId)?.count === 1 && blocks.get(current.end.blockId)?.count === 1) {
        const mapped = captureRichTextSelection(after, nextFrom, nextTo)
        if (replacementInsideSelection || mapped.status !== 'attached') selectionWasReplaced = true
      }
    }
    from = nextFrom
    to = nextTo
    if (from < to && !blockWasRemoved) {
      const mapped = captureRichTextSelection(after, from, to)
      if (mapped.status === 'attached') current = mapped.range
    }
  }

  if (selectionWasReplaced) return detached('content-changed')
  if (blockWasRemoved) return recoverRichTextSelection(current, transaction.doc)
  if (from >= to) return detached('content-changed')
  return captureRichTextSelection(transaction.doc, from, to)
}

/** Resolves the same identified blocks after a same-field document replacement or structural move. */
export function recoverRichTextSelection(range: Pick<RichTextSelectionRange, 'start' | 'end' | 'selectedText'>, doc: ProseMirrorNode): RichTextSelectionRecovery {
  const blocks = textBlocksById(doc, [range.start.blockId, range.end.blockId])
  const start = blocks.get(range.start.blockId)
  const end = blocks.get(range.end.blockId)
  if (!start || !end) return detached('missing-identity')
  if (start.count !== 1 || end.count !== 1) return detached('ambiguous-identity')
  if (range.start.offset < 0 || range.start.offset > start.node.content.size ||
    range.end.offset < 0 || range.end.offset > end.node.content.size) return detached('content-changed')

  const from = start.contentStart + range.start.offset
  const to = end.contentStart + range.end.offset
  if (from >= to) return detached('content-changed')
  const recovered = captureRichTextSelection(doc, from, to)
  return recovered.status === 'attached' && recovered.range.selectedText === range.selectedText
    ? recovered
    : detached(recovered.status === 'detached' ? recovered.reason : 'content-changed')
}

function textBlockAt(doc: ProseMirrorNode, position: number): { id: string; offset: number } | undefined {
  const resolved = doc.resolve(position)
  for (let depth = resolved.depth; depth > 0; depth--) {
    const node = resolved.node(depth)
    if (!node.isTextblock) continue
    const id = node.attrs.id
    return typeof id === 'string' && id ? { id, offset: position - resolved.start(depth) } : undefined
  }
  return undefined
}

function textBlocksById(doc: ProseMirrorNode, ids: readonly string[]): Map<string, { node: ProseMirrorNode; contentStart: number; count: number }> {
  const requested = new Set(ids)
  const matches = new Map<string, { node: ProseMirrorNode; contentStart: number; count: number }>()
  doc.descendants((node, position) => {
    const id = node.attrs.id
    if (!node.isTextblock || typeof id !== 'string' || !requested.has(id)) return
    const previous = matches.get(id)
    matches.set(id, { node, contentStart: position + 1, count: (previous?.count ?? 0) + 1 })
  })
  return matches
}

function detached(reason: Extract<RichTextSelectionRecovery, { status: 'detached' }>['reason']): RichTextSelectionRecovery {
  return { status: 'detached', reason }
}

export type SavedEditorSelection = Pick<RichTextSelectionRange, 'start' | 'end' | 'selectedText'> & { readonly threadId: string; readonly sourceVersion: number; readonly sourceUpdatedAt: string }

type TrackedSelection = {
  readonly saved: SavedEditorSelection
  readonly current: RichTextSelectionRecovery
  readonly previous?: { readonly document: ProseMirrorNode; readonly selection: RichTextSelectionRecovery }
}
const discussionSelectionKey = new PluginKey<readonly TrackedSelection[]>('aonidaDiscussionSelections')

function sameSelection(a: SavedEditorSelection, b: SavedEditorSelection) {
  return a.threadId === b.threadId && a.sourceVersion === b.sourceVersion && a.sourceUpdatedAt === b.sourceUpdatedAt && a.start.blockId === b.start.blockId && a.start.offset === b.start.offset &&
    a.end.blockId === b.end.blockId && a.end.offset === b.end.offset && a.selectedText === b.selectedText
}

export const richTextDiscussionSelections = Extension.create({
  name: 'aonidaDiscussionSelections',
  addProseMirrorPlugins() {
    return [new Plugin<readonly TrackedSelection[]>({
      key: discussionSelectionKey,
      state: {
        init: () => [],
        apply(transaction, state) {
          const next = transaction.getMeta(discussionSelectionKey) as readonly SavedEditorSelection[] | undefined
          if (next) {
            const previous = new Map(state.map(entry => [entry.saved.threadId, entry]))
            return next.map(saved => {
              const known = previous.get(saved.threadId)
              return known && sameSelection(known.saved, saved) ? known : {
                saved, current: recoverRichTextSelection(saved, transaction.doc),
              }
            })
          }
          if (!transaction.docChanged || !state.length) return state
          const history = isHistoryTransaction(transaction)
          return state.map(entry => {
            const previous = { document: transaction.before, selection: entry.current }
            if (history && entry.previous?.document.eq(transaction.doc))
              return { ...entry, current: entry.previous.selection, previous }
            if (entry.current.status === 'attached')
              return { ...entry, current: mapRichTextSelection(entry.current.range, transaction), previous }
            return entry
          })
        },
      },
      props: {
        decorations(state) {
          const tracked = discussionSelectionKey.getState(state)
          if (!tracked?.length) return DecorationSet.empty
          return DecorationSet.create(state.doc, tracked.flatMap(({ current }) => current.status === 'attached'
            ? [Decoration.inline(current.range.from, current.range.to, { class: 'bg-ui-bg-highlight' })] : []))
        },
      },
    })]
  },
})

export function setRichTextDiscussionSelections(editor: Editor, selections: readonly SavedEditorSelection[]) {
  editor.view.dispatch(editor.state.tr.setMeta(discussionSelectionKey, selections))
}

export interface MappedDiscussionSelection {
  readonly threadId: string
  readonly selection: { readonly start: RichTextSelectionRange['start']; readonly end: RichTextSelectionRange['end']; readonly quote: string; readonly before: string; readonly after: string } | null
}

export function mappedRichTextDiscussionSelections(editor: Editor): readonly MappedDiscussionSelection[] {
  const tracked = discussionSelectionKey.getState(editor.state) ?? []
  return tracked.map(({ saved, current }) => {
    if (current.status !== 'attached' || current.range.start.blockId !== current.range.end.blockId)
      return { threadId: saved.threadId, selection: null }
    const blockPosition = current.range.from - current.range.start.offset - 1
    const block = editor.state.doc.nodeAt(blockPosition)
    if (!block || block.attrs.id !== current.range.start.blockId ||
      !['paragraph', 'heading'].includes(block.type.name) || current.range.selectedText.length > 240)
      return { threadId: saved.threadId, selection: null }
    const text = block.textBetween(0, block.content.size, '', node => node.type.name === 'hardBreak' ? '\n' : inlineAtomMarker)
    const start = current.range.start.offset
    const end = current.range.end.offset
    if (text.includes(inlineAtomMarker)) return { threadId: saved.threadId, selection: null }
    // A context window may end at half of an emoji even when the selection is valid.
    const before = text.slice(Math.max(0, start - 16), start).replace(/^[\uDC00-\uDFFF]/u, '')
    const after = text.slice(end, end + 16).replace(/[\uD800-\uDBFF]$/u, '')
    return { threadId: saved.threadId, selection: { start: current.range.start, end: current.range.end,
      quote: current.range.selectedText, before, after } }
  })
}

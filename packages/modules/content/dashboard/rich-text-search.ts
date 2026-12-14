import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/core'

export type TextMatch = { readonly from: number; readonly to: number }
const searchKey = new PluginKey('aonidaRichTextSearch')

/** Find literal text within prose blocks, including text split by inline marks. */
export function findRichTextMatches(doc: Editor['state']['doc'], query: string, caseSensitive = false): TextMatch[] {
  if (!query) return []
  const expression = new RegExp(escapeRegExp(query), caseSensitive ? 'gu' : 'giu')
  const matches: TextMatch[] = []
  doc.descendants((block, blockPosition) => {
    if (!block.isTextblock) return
    let text = ''
    let segments: { from: number; to: number; start: number }[] = []
    const scanRun = () => {
      expression.lastIndex = 0
      for (let found = expression.exec(text); found; found = expression.exec(text)) {
        const start = found.index
        const end = start + found[0].length
        const first = findSegment(segments, start)
        const last = findSegment(segments, end - 1)
        if (first && last) matches.push({ from: first.from + start - first.start, to: last.from + end - last.start })
      }
      text = ''
      segments = []
    }
    block.forEach((child, offset) => {
      if (!child.isText) { scanRun(); return }
      const start = text.length
      text += child.text!
      segments.push({ from: blockPosition + 1 + offset, to: blockPosition + 1 + offset + child.nodeSize, start })
    })
    scanRun()
    return false
  })
  return matches
}

function findSegment(segments: readonly { from: number; to: number; start: number }[], offset: number) {
  let low = 0
  let high = segments.length - 1
  while (low <= high) {
    const middle = (low + high) >>> 1
    const segment = segments[middle]!
    if (offset < segment.start) high = middle - 1
    else if (offset >= segment.start + segment.to - segment.from) low = middle + 1
    else return segment
  }
  return undefined
}

export function countRichTextWords(value: string, locale: string): number {
  if (!value.trim()) return 0
  if (typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(locale, { granularity: 'word' })
    let words = 0
    for (const segment of segmenter.segment(value)) if (segment.isWordLike) words++
    return words
  }
  return value.trim().split(/\s+/u).length
}

export function countRichTextCharacters(value: string, locale: string): number {
  if (typeof Intl.Segmenter === 'function') return [...new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment(value)].length
  return Array.from(value).length
}

export function richTextSearchExtension(getSearch: () => { query: string; caseSensitive: boolean; active: number }, onFind: () => void): Extension {
  return Extension.create({
    name: 'aonidaRichTextSearch',
    addKeyboardShortcuts() {
      return { 'Mod-f': () => { onFind(); return true } }
    },
    addProseMirrorPlugins() {
      return [new Plugin({
        key: searchKey,
        state: {
          init: (_, state) => decorate(state.doc, getSearch()),
          apply: (transaction, previous) => transaction.docChanged || transaction.getMeta(searchKey)
            ? decorate(transaction.doc, getSearch()) : previous.map(transaction.mapping, transaction.doc),
        },
        props: { decorations: state => searchKey.getState(state) as DecorationSet },
      })]
    },
  })
}

function decorate(doc: Editor['state']['doc'], search: { query: string; caseSensitive: boolean; active: number }): DecorationSet {
  const matches = findRichTextMatches(doc, search.query, search.caseSensitive)
  return DecorationSet.create(doc, matches.map((match, index) => Decoration.inline(match.from, match.to, {
    class: index === search.active ? 'rich-text-search-match rich-text-search-match-active' : 'rich-text-search-match',
    'data-search-match': String(index),
  })))
}

export function refreshRichTextSearch(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setMeta(searchKey, true).setMeta('addToHistory', false))
}

export function replaceRichTextMatch(editor: Editor, match: TextMatch, replacement: string): void {
  const transaction = editor.state.tr.insertText(replacement, match.from, match.to)
  editor.view.dispatch(transaction)
  editor.commands.setTextSelection(match.from + replacement.length)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

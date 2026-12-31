// @vitest-environment jsdom

import { Editor, getSchema } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import { expect, test } from 'vite-plus/test'
import { getRichTextExtensions, validateRichText } from '../rich-text/index.js'
import { captureRichTextSelection, mapRichTextSelection, recoverRichTextSelection, richTextDiscussionSelections, setRichTextDiscussionSelections } from './rich-text-selection.js'

const text = (value: string, marks: unknown[] = []) => ({ type: 'text', text: value, ...(marks.length ? { marks } : {}) })
const paragraph = (...content: object[]) => ({ type: 'paragraph', content })
const extensions = getRichTextExtensions()
const schema = getSchema(extensions)

function editorState(value: unknown) {
  return EditorState.create({ schema, doc: schema.nodeFromJSON(validateRichText(value, extensions)) })
}

function selected(state: EditorState, occurrence = 0, phrase = '1923') {
  const found: { from: number; to: number }[] = []
  state.doc.descendants((node, position) => {
    if (!node.isTextblock) return
    const content = node.textContent
    for (let at = content.indexOf(phrase); at >= 0; at = content.indexOf(phrase, at + phrase.length)) {
      found.push({ from: position + 1 + at, to: position + 1 + at + phrase.length })
    }
  })
  const range = found[occurrence]
  if (!range) throw new Error('Expected selected text was not found.')
  const captured = captureRichTextSelection(state.doc, range.from, range.to)
  if (captured.status !== 'attached') throw new Error('Expected selection to be attachable.')
  return captured.range
}

function selectedText(state: EditorState, range: { from: number; to: number }) {
  return state.doc.textBetween(range.from, range.to)
}

test('selection endpoints exclude text inserted exactly at either edge and follow formatting', () => {
  const state = editorState({ type: 'doc', content: [paragraph(text('The second event happened in 1923.'))] })
  const range = selected(state)

  const atStart = state.tr.insertText('NEW ', range.from)
  const afterStart = mapRichTextSelection(range, atStart)
  expect(afterStart.status).toBe('attached')
  if (afterStart.status !== 'attached') return
  expect(selectedText(EditorState.create({ schema, doc: atStart.doc }), afterStart.range)).toBe('1923')

  const atEnd = state.tr.insertText('NEW', range.to)
  const afterEnd = mapRichTextSelection(range, atEnd)
  expect(afterEnd.status).toBe('attached')
  if (afterEnd.status !== 'attached') return
  expect(selectedText(EditorState.create({ schema, doc: atEnd.doc }), afterEnd.range)).toBe('1923')

  const mark = state.tr.addMark(range.from, range.to, schema.marks.bold!.create())
  const afterMark = mapRichTextSelection(range, mark)
  expect(afterMark.status).toBe('attached')
  if (afterMark.status === 'attached') expect(afterMark.range.selectedText).toBe('1923')
})

test('selection maps edits before it, paragraph splits and partial edits while full replacement detaches', () => {
  const state = editorState({ type: 'doc', content: [paragraph(text('Intro. Then the second event happened in 1923.'))] })
  const range = selected(state)
  const before = state.tr.insertText('Added. ', 2)
  const afterBefore = mapRichTextSelection(range, before)
  expect(afterBefore.status).toBe('attached')
  if (afterBefore.status !== 'attached') return
  expect(afterBefore.range.from).toBeGreaterThan(range.from)
  expect(afterBefore.range.selectedText).toBe('1923')

  const paragraphState = EditorState.create({ schema, doc: state.doc })
  const splitAt = range.from - 'Then the second event happened in '.length
  let split = paragraphState.tr.split(splitAt)
  let newBlockPosition = -1
  let newBlock: typeof state.doc | undefined
  split.doc.descendants((node, position) => {
    if (node.isTextblock && node.textContent.includes('1923')) {
      newBlockPosition = position
      newBlock = node
      return false
    }
  })
  if (!newBlock || newBlockPosition < 0) throw new Error('Expected split block was not found.')
  split = split.setNodeMarkup(newBlockPosition, undefined, { ...newBlock.attrs, id: 'selection-recovery-split-block' })
  const afterSplit = mapRichTextSelection(range, split)
  expect(afterSplit.status).toBe('attached')
  if (afterSplit.status === 'attached') expect(afterSplit.range.selectedText).toBe('1923')

  const partial = state.tr.insertText('4', range.to - 1, range.to)
  const afterPartial = mapRichTextSelection(range, partial)
  expect(afterPartial.status).toBe('attached')
  if (afterPartial.status === 'attached') expect(afterPartial.range.selectedText).toBe('192')
  expect(mapRichTextSelection(range, state.tr.insertText('New', range.from + 2)))
    .toEqual({ status: 'detached', reason: 'content-changed' })

  const surviving = state.tr.delete(range.from + 1, range.from + 2)
  const afterDeletion = mapRichTextSelection(range, surviving)
  expect(afterDeletion.status).toBe('attached')
  if (afterDeletion.status === 'attached') expect(afterDeletion.range.selectedText).toBe('123')

  const replacement = state.tr.insertText('1924', range.from, range.to)
  expect(mapRichTextSelection(range, replacement)).toEqual({ status: 'detached', reason: 'content-changed' })
})

test('stable text-block identity recovers a moved row and rejects a copied identity', () => {
  const row = () => ({ type: 'tableRow', content: [{ type: 'tableCell', content: [paragraph(text('A date in 1923.'))] }] })
  const state = editorState({ type: 'doc', content: [{ type: 'table', content: [row(), row()] }] })
  const range = selected(state, 1)
  const rows: { position: number; node: typeof state.doc }[] = []
  state.doc.descendants((node, position) => {
    if (node.type.name === 'tableRow') rows.push({ position, node })
  })
  const target = rows[1]!
  const move = state.tr.delete(target.position, target.position + target.node.nodeSize).insert(rows[0]!.position, target.node)
  const moved = mapRichTextSelection(range, move)
  expect(moved.status).toBe('attached')
  if (moved.status !== 'attached') return
  expect(moved.range.selectedText).toBe('1923')
  expect(moved.range.from).toBeLessThan(range.from)

  const duplicate = state.tr.insert(rows[0]!.position, rows[1]!.node)
  expect(mapRichTextSelection(range, duplicate)).toEqual({ status: 'detached', reason: 'ambiguous-identity' })
})

test('deleting the first of adjacent repeated selections detaches through single and multi-step changes', () => {
  const state = editorState({ type: 'doc', content: [paragraph(text('19231923'))] })
  const range = selected(state, 0)
  const deleted = state.tr.delete(range.from, range.to)
  expect(mapRichTextSelection(range, deleted)).toEqual({ status: 'detached', reason: 'content-changed' })

  const replaced = state.tr.delete(range.from, range.to).insertText('1923', range.from)
  expect(mapRichTextSelection(range, replaced)).toEqual({ status: 'detached', reason: 'content-changed' })
})

test('external recovery requires the same stable block identities and selected text', () => {
  const state = editorState({ type: 'doc', content: [paragraph(text('A year is 1923.'))] })
  const range = selected(state)
  expect(recoverRichTextSelection(range, state.doc)).toMatchObject({ status: 'attached', range: { selectedText: '1923' } })

  const changedState = editorState({
    type: 'doc',
    content: [{ type: 'paragraph', attrs: state.doc.firstChild?.attrs, content: [text('A year is 1924.')] }],
  })
  expect(recoverRichTextSelection(range, changedState.doc)).toEqual({ status: 'detached', reason: 'content-changed' })
})

test('capture preserves Unicode text and rejects inline atoms and oversized selections', () => {
  const phrase = '🪷 Zażółć e\u0301'
  const unicodeState = editorState({ type: 'doc', content: [paragraph(text('Note: ' + phrase))] })
  const block = unicodeState.doc.firstChild!
  const from = 1 + 'Note: '.length
  const unicode = captureRichTextSelection(unicodeState.doc, from, from + phrase.length)
  expect(unicode).toMatchObject({ status: 'attached', range: { selectedText: phrase } })

  const atomState = editorState({ type: 'doc', content: [paragraph(text('A'), { type: 'hardBreak' }, text('B'))] })
  expect(captureRichTextSelection(atomState.doc, 1, 4)).toEqual({ status: 'detached', reason: 'unsupported-range' })
  expect(captureRichTextSelection(editorState({ type: 'doc', content: [paragraph(text('x'.repeat(2049)))] }).doc, 1, 2050))
    .toEqual({ status: 'detached', reason: 'unsupported-range' })
  expect(block.textContent).toBe('Note: ' + phrase)
})

test('selection preserves Polish and decomposed text across marks and rejects split emoji', () => {
  const state = editorState({ type: 'doc', content: [
    paragraph(text('A😀'), text('Łódź', [{ type: 'bold' }]), text('!')),
  ] })
  // Paragraph content starts at 1. The emoji occupies two UTF-16 units and the accent one.
  const captured = captureRichTextSelection(state.doc, 2, 9)
  expect(captured).toMatchObject({ status: 'attached', range: {
    from: 2, to: 9, selectedText: '😀Łódź', start: { offset: 1 }, end: { offset: 8 },
  } })
  expect(captureRichTextSelection(state.doc, 2, 3)).toEqual({ status: 'detached', reason: 'invalid-range' })
  expect(captureRichTextSelection(state.doc, 3, 9)).toEqual({ status: 'detached', reason: 'invalid-range' })
})

test('authorized highlights track the selected occurrence without adding data to editor content', () => {
  const state = editorState({ type: 'doc', content: [paragraph(text('1923 and 1923.'))] })
  const range = selected(state, 1)
  const editor = new Editor({
    element: document.createElement('div'),
    content: state.doc.toJSON(),
    extensions: [...extensions, richTextDiscussionSelections],
  })
  const saved = [{ ...range, threadId: 'private-thread', sourceVersion: 1, sourceUpdatedAt: '2026-01-01T00:00:00.000Z' }]
  try {
    setRichTextDiscussionSelections(editor, saved)
    const highlights = () => [...editor.view.dom.querySelectorAll('.bg-ui-bg-highlight')].map(mark => [mark.previousSibling?.textContent, mark.textContent])
    expect(highlights()).toEqual([['1923 and ', '1923']])
    expect(JSON.stringify(editor.getJSON())).not.toMatch(/private-thread|bg-ui-bg-highlight/)

    editor.view.dispatch(editor.state.tr.insertText('New. ', 1))
    expect(highlights()).toEqual([['New. 1923 and ', '1923']])
    const offset = 'New. '.length
    editor.view.dispatch(editor.state.tr.delete(range.from + offset, range.to + offset))
    expect(highlights()).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('1923', range.from + offset))
    setRichTextDiscussionSelections(editor, saved)
    expect(highlights()).toEqual([])

    setRichTextDiscussionSelections(editor, [])
    expect(highlights()).toEqual([])
    expect(editor.getText()).toBe('New. 1923 and 1923.')
  } finally { editor.destroy() }
})

test('undo restores the exact local occurrence and redo detaches it again', () => {
  const state = editorState({ type: 'doc', content: [paragraph(text('1923 and 1923.'))] })
  const range = selected(state, 1)
  const editor = new Editor({
    element: document.createElement('div'),
    content: state.doc.toJSON(),
    extensions: [...extensions, richTextDiscussionSelections],
  })
  const highlights = () => [...editor.view.dom.querySelectorAll('.bg-ui-bg-highlight')].map(mark => mark.previousSibling?.textContent)
  try {
    setRichTextDiscussionSelections(editor, [{ ...range, threadId: 'private-thread', sourceVersion: 1, sourceUpdatedAt: '2026-01-01T00:00:00.000Z' }])
    editor.view.dispatch(editor.state.tr.delete(range.from, range.to))
    expect(highlights()).toEqual([])
    expect(editor.commands.undo()).toBe(true)
    expect(highlights()).toEqual(['1923 and '])
    expect(editor.commands.redo()).toBe(true)
    expect(highlights()).toEqual([])
  } finally { editor.destroy() }
})

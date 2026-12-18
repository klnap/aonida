// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, expect, test } from 'vite-plus/test'
import { HeadingAnchor } from './heading-anchor-extension.js'
import { extractTableOfContents } from './heading-anchors.js'

let editor
afterEach(() => editor?.destroy())
function open(content) {
  editor = new Editor({ extensions: [StarterKit, HeadingAnchor], content })
}
const items = () => extractTableOfContents(editor.getJSON())

test('pasting a copy above an existing heading leaves inbound links on the original across undo and redo', () => {
  open('<h2 data-heading-anchor="stable">Original</h2>')
  editor.commands.insertContentAt(0, '<h2 data-heading-anchor="stable">Copy</h2>')
  const copied = items()
  expect(copied).toHaveLength(2)
  expect(copied[0].id).not.toBe('stable')
  expect(copied[1]).toMatchObject({ text: 'Original', id: 'stable' })
  expect(editor.commands.undo()).toBe(true)
  expect(items()).toEqual([copied[1]])
  expect(editor.commands.redo()).toBe(true)
  expect(items()).toEqual(copied)
})

test('heading identity survives inline edits, a level change and HTML serialization', () => {
  open('<h2 data-heading-anchor="stable">Original</h2>')
  editor.commands.insertContentAt(1, 'New ')
  editor.commands.setTextSelection(2)
  editor.commands.setHeading({ level: 3 })
  expect(items()).toEqual([{ level: 3, text: 'New Original', id: 'stable' }])
  editor.commands.setContent(editor.getHTML())
  expect(items()[0].id).toBe('stable')
})

test('blank headings acquire readable identifiers on typing and pasted invalid identifiers are replaced', () => {
  open('<p></p>')
  editor.commands.setHeading({ level: 2 })
  expect(items()).toEqual([])
  editor.commands.insertContent('Łódź')
  expect(items()[0].id).toBe('lodz')
  editor.commands.insertContentAt(0, '<h2 data-heading-anchor="bad id">Łódź</h2>')
  expect(items().map((item) => item.id)).toEqual(['lodz-2', 'lodz'])
})

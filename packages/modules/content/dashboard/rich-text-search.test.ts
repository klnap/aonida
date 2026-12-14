import { describe, expect, test } from 'vite-plus/test'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { history, undo } from '@tiptap/pm/history'
import { countRichTextCharacters, countRichTextWords, findRichTextMatches, replaceRichTextMatch } from './rich-text-search.js'
import { clipboardTextNodes } from './rich-text-markdown.js'
import type { Editor } from '@tiptap/core'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    text: { group: 'inline' },
    hardBreak: { inline: true, group: 'inline', atom: true },
  },
  marks: { bold: {}, italic: {} },
})
const markdownSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    heading: { content: 'inline*', group: 'block', attrs: { level: { default: 1 } } },
    blockquote: { content: 'block+', group: 'block' },
    bulletList: { content: 'listItem+', group: 'block' },
    orderedList: { content: 'listItem+', group: 'block', attrs: { start: { default: 1 } } },
    listItem: { content: 'paragraph block*' },
    codeBlock: { content: 'text*', group: 'block', attrs: { language: { default: null } } },
    text: { group: 'inline' },
  },
  marks: {
    bold: {}, italic: {}, strike: {}, code: {},
    link: { attrs: { href: {}, target: { default: null }, rel: { default: null }, class: { default: null } } },
  },
})

describe('Rich Text search and statistics', () => {
  test('matches literal Unicode text across inline mark boundaries', () => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [
      schema.text('caf'), schema.text('é café', [schema.mark('bold')]),
    ])])
    expect(findRichTextMatches(doc, 'fé ca')).toEqual([{ from: 3, to: 8 }])
    expect(findRichTextMatches(doc, 'CAFÉ', false)).toEqual([{ from: 1, to: 5 }, { from: 6, to: 10 }])
    expect(findRichTextMatches(doc, 'CAFÉ', true)).toEqual([])
  })

  test('uses literal matching and never joins text across embedded inline nodes', () => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [
      schema.text('a.b'), schema.text(' axb'), schema.text('a'), schema.node('hardBreak'), schema.text('b'),
    ])])
    expect(findRichTextMatches(doc, 'a.b')).toHaveLength(1)
    expect(findRichTextMatches(doc, 'ab')).toEqual([])
    expect(findRichTextMatches(doc, '')).toEqual([])
  })

  test('counts locale-segmented words and treats whitespace-only content as empty', () => {
    expect(countRichTextWords('  Hello, world!  ', 'en')).toBe(2)
    expect(countRichTextWords('你好世界', 'zh')).toBeGreaterThan(0)
    expect(countRichTextWords('\n\t ', 'en')).toBe(0)
    expect(countRichTextCharacters('e\u0301👩‍👩‍👧‍👦', 'en')).toBe(2)
  })

  test('converts supported Markdown blocks and inline marks to native editor JSON', () => {
    const editor = { schema: markdownSchema } as Editor
    const nodes = clipboardTextNodes(editor, [
      '# Title', '', 'A **bold** and *italic* [link](https://example.com) with `code`.',
      '- first', '- second', '1. one', '2. two', '> quoted', '```ts', 'const x = 1', '```',
    ].join('\n'), 'markdown', null as never)
    expect(nodes.map(node => node.type)).toEqual(['heading', 'paragraph', 'bulletList', 'orderedList', 'blockquote', 'codeBlock'])
    expect(nodes[1]?.content?.map(item => item.marks?.[0]?.type ?? 'text')).toEqual(['text', 'bold', 'text', 'italic', 'text', 'link', 'text', 'code', 'text'])
    expect(nodes[2]?.content).toHaveLength(2)
    expect(nodes[3]?.content).toHaveLength(2)
    expect(nodes[4]?.content?.[0]?.content?.[0]?.text).toBe('quoted')
    expect(nodes[5]?.attrs?.language).toBe('ts')
    expect(nodes[5]?.content?.[0]?.text).toBe('const x = 1')
  })

  test('keeps unsafe Markdown links as literal text', () => {
    const editor = { schema: markdownSchema } as Editor
    const nodes = clipboardTextNodes(editor, '[bad](javascript:alert(1))', 'markdown', null as never)
    expect(nodes[0]?.content?.map(item => item.text ?? '').join('')).toBe('[bad](javascript:alert(1))')
    expect(nodes[0]?.content?.every(item => !item.marks)).toBe(true)
  })

  test('searches a representative 5,000-paragraph document within an interactive budget', () => {
    const content = Array.from({ length: 5_000 }, (_, index) => schema.node('paragraph', null, [
      schema.text(`Paragraph ${index} contains ${index % 10 === 0 ? 'needle' : 'ordinary'} editorial text.`),
    ]))
    const doc = schema.node('doc', null, content)
    const started = performance.now()
    const matches = findRichTextMatches(doc, 'needle')
    const elapsed = performance.now() - started
    expect(matches).toHaveLength(500)
    expect(elapsed).toBeLessThan(2_000)
  })

  test('replacement changes only the match and remains one undoable editor transaction', () => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [
      schema.text('before '), schema.text('nee', [schema.mark('bold')]),
      schema.text('dle', [schema.mark('italic')]), schema.text(' after', [schema.mark('italic')]),
    ])])
    const original = doc.toJSON()
    let state = EditorState.create({ doc, plugins: [history()] })
    const editor = {
      get state() { return state },
      view: { dispatch: (transaction: Parameters<typeof state.apply>[0]) => { state = state.apply(transaction) } },
      commands: { setTextSelection: () => undefined },
    } as unknown as Editor
    const [match] = findRichTextMatches(doc, 'needle')
    expect(match).toBeDefined()
    replaceRichTextMatch(editor, match!, 'replacement')
    expect(state.doc.textContent).toBe('before replacement after')
    const trailing = state.doc.firstChild!.child(2)
    expect(trailing.text).toBe(' after')
    expect(trailing.marks.map(mark => mark.type.name)).toEqual(['italic'])
    expect(undo(state, transaction => { state = state.apply(transaction) })).toBe(true)
    expect(state.doc.toJSON()).toEqual(original)
  })
})

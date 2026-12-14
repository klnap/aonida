import type { Editor, JSONContent } from '@tiptap/core'
import type { DashboardMessage } from 'aonida/dashboard/i18n/errors.js'

/** Parse the deliberately small Markdown subset supported by the editor's explicit paste action. */
export function clipboardTextNodes(editor: Editor, text: string, mode: 'markdown' | 'table', tableShapeError: DashboardMessage): JSONContent[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const paragraph = (value: string): JSONContent => ({ type: 'paragraph', ...(value ? { content: [{ type: 'text', text: value }] } : {}) })
  if (mode === 'table') {
    const rows = lines.map(line => line.split('\t'))
    const width = rows[0]?.length ?? 0
    if (!editor.schema.nodes.table || width < 2 || width > 20 || rows.length > 100 || rows.some(row => row.length !== width)) throw tableShapeError
    return [{ type: 'table', content: rows.map((row, index) => ({ type: 'tableRow', content: row.map(value =>
      ({ type: index === 0 ? 'tableHeader' : 'tableCell', content: [paragraph(value)] })) })) }]
  }
  const nodes: JSONContent[] = []
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!
    if (!line.trim()) { index++; continue }
    const fence = /^```([^`]*)$/.exec(line)
    if (fence) {
      const end = lines.indexOf('```', index + 1)
      if (end !== -1 && editor.schema.nodes.codeBlock) {
        const code = lines.slice(index + 1, end).join('\n')
        nodes.push({ type: 'codeBlock', ...(fence[1] ? { attrs: { language: fence[1].trim() || null } } : {}), content: code ? [{ type: 'text', text: code }] : [] })
        index = end + 1
        continue
      }
    }
    const heading = /^(#{1,3}) +(.*)$/.exec(line)
    if (heading && editor.schema.nodes.heading) {
      nodes.push({ type: 'heading', attrs: { level: heading[1]!.length }, content: inlineMarkdown(editor, heading[2]!) })
      index++
      continue
    }
    const quote = /^> ?(.*)$/.exec(line)
    if (quote && editor.schema.nodes.blockquote) {
      const quoted: JSONContent[] = []
      while (index < lines.length) {
        const part = /^> ?(.*)$/.exec(lines[index]!)
        if (!part) break
        quoted.push({ type: 'paragraph', content: inlineMarkdown(editor, part[1]!) })
        index++
      }
      nodes.push({ type: 'blockquote', content: quoted })
      continue
    }
    const listMatch = /^([*+-]|\d{1,9}[.)]) +(.*)$/.exec(line)
    if (listMatch && editor.schema.nodes[/^[*+-]$/.test(listMatch[1]!) ? 'bulletList' : 'orderedList'] && editor.schema.nodes.listItem) {
      const ordered = !/^[*+-]$/.test(listMatch[1]!)
      const type = ordered ? 'orderedList' : 'bulletList'
      const items: JSONContent[] = []
      let start = ordered ? Number.parseInt(listMatch[1]!, 10) : 1
      while (index < lines.length) {
        const itemMatch = /^([*+-]|\d{1,9}[.)]) +(.*)$/.exec(lines[index]!)
        if (!itemMatch || (!/^[*+-]$/.test(itemMatch[1]!) !== ordered)) break
        if (!items.length && ordered) start = Number.parseInt(itemMatch[1]!, 10)
        items.push({ type: 'listItem', content: [{ type: 'paragraph', content: inlineMarkdown(editor, itemMatch[2]!) }] })
        index++
      }
      nodes.push({ type, ...(ordered && start !== 1 ? { attrs: { start } } : {}), content: items })
      continue
    }
    const prose = [line]
    index++
    while (index < lines.length && lines[index]!.trim() && !/^(?:#{1,3} +|> ?|```|[*+-] +|\d{1,9}[.)] +)/.test(lines[index]!)) prose.push(lines[index++]!)
    nodes.push({ type: 'paragraph', content: inlineMarkdown(editor, prose.join('\n')) })
  }
  return nodes
}

function inlineMarkdown(editor: Editor, input: string): JSONContent[] {
  const output: JSONContent[] = []
  const pattern = /(`+)([^`]+)\1|\[([^\]]+)\]\(([^\s)]+)(?:\s+"[^"]*")?\)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_|~~([^~]+)~~/gu
  let cursor = 0
  for (const match of input.matchAll(pattern)) {
    const start = match.index!
    if (start > cursor) output.push({ type: 'text', text: input.slice(cursor, start) })
    const [whole, ticks, code, linkText, href, bold, boldUnderscore, italic, italicUnderscore, strike] = match
    const marks: NonNullable<JSONContent['marks']> = []
    let value: string
    if (ticks) { value = code!; if (editor.schema.marks.code) marks.push({ type: 'code' }) }
    else if (href && isSafeMarkdownHref(href)) {
      value = linkText!
      if (editor.schema.marks.link) marks.push({ type: 'link', attrs: { href, target: null, rel: null, class: null } })
      else { output.push({ type: 'text', text: whole! }); cursor = start + whole!.length; continue }
    } else if (href) {
      output.push({ type: 'text', text: whole! })
      cursor = start + whole!.length
      continue
    } else if (bold || boldUnderscore) { value = bold ?? boldUnderscore!; if (editor.schema.marks.bold) marks.push({ type: 'bold' }) }
    else if (italic || italicUnderscore) { value = italic ?? italicUnderscore!; if (editor.schema.marks.italic) marks.push({ type: 'italic' }) }
    else { value = strike!; if (editor.schema.marks.strike) marks.push({ type: 'strike' }) }
    output.push({ type: 'text', text: value, ...(marks.length ? { marks } : {}) })
    cursor = start + whole!.length
  }
  if (cursor < input.length) output.push({ type: 'text', text: input.slice(cursor) })
  return output
}

function isSafeMarkdownHref(value: string): boolean {
  return /^(?:https?:|mailto:|tel:|\/|#|\.\.?\/)/iu.test(value) && !/^\/\//u.test(value)
}

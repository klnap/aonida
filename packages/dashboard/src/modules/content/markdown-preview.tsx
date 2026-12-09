import type { ElementType, ReactNode } from 'react'

export function MarkdownPreview({ value }: { value: string }) {
  const lines = value.slice(0, 100_000).split(/\r?\n/)
  const blocks: ReactNode[] = []
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!
    if (!line.trim()) { index++; continue }
    if (line.startsWith('```')) {
      const code: string[] = []
      index++
      while (index < lines.length && !lines[index]!.startsWith('```')) code.push(lines[index++]!)
      if (index < lines.length) index++
      blocks.push(<pre key={blocks.length} className="overflow-x-auto rounded-md bg-muted p-3 text-sm"><code>{code.join('\n')}</code></pre>)
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) { const Tag = `h${heading[1]!.length}` as ElementType; blocks.push(<Tag key={blocks.length} className="font-semibold">{inline(heading[2]!)}</Tag>); index++; continue }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line)
      const items: ReactNode[] = []
      while (index < lines.length && (/^\s*[-*+]\s+/.test(lines[index]!) || /^\s*\d+\.\s+/.test(lines[index]!))) {
        items.push(<li key={items.length}>{inline(lines[index]!.replace(/^\s*(?:[-*+]\s+|\d+\.\s+)/, ''))}</li>); index++
      }
      blocks.push(ordered ? <ol key={blocks.length} className="list-decimal ps-6">{items}</ol> : <ul key={blocks.length} className="list-disc ps-6">{items}</ul>)
      continue
    }
    if (line.startsWith('> ')) { blocks.push(<blockquote key={blocks.length} className="border-s-2 ps-3 text-muted-foreground">{inline(line.slice(2))}</blockquote>); index++; continue }
    const paragraph = [line]
    index++
    while (index < lines.length && lines[index]!.trim() && !/^(?:#{1,6}\s|```|> |\s*[-*+]\s|\s*\d+\.\s)/.test(lines[index]!)) paragraph.push(lines[index++]!)
    blocks.push(<p key={blocks.length}>{inline(paragraph.join(' '))}</p>)
  }
  return <div className="grid gap-3 text-sm">{blocks}</div>
}

function inline(value: string): ReactNode[] {
  const parts: ReactNode[] = []
  const pattern = /\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g
  let start = 0
  for (const match of value.matchAll(pattern)) {
    const offset = match.index!
    if (offset > start) parts.push(value.slice(start, offset))
    const [whole, label, href, code, bold, italic] = match
    if (label !== undefined && href !== undefined && safeHref(href)) parts.push(<a key={offset} className="underline" href={href} target="_blank" rel="noreferrer">{label}</a>)
    else if (code !== undefined) parts.push(<code key={offset} className="rounded bg-muted px-1">{code}</code>)
    else if (bold !== undefined) parts.push(<strong key={offset}>{bold}</strong>)
    else if (italic !== undefined) parts.push(<em key={offset}>{italic}</em>)
    else parts.push(whole)
    start = offset + whole.length
  }
  if (start < value.length) parts.push(value.slice(start))
  return parts
}

function safeHref(value: string): boolean {
  if (value.startsWith('/') || value.startsWith('#')) return !value.startsWith('//')
  try { return ['http:', 'https:', 'mailto:'].includes(new URL(value).protocol) } catch { return false }
}

const schemePattern = /^([a-z][a-z0-9+.-]*):/i
const controlCharacters = /[\u0000-\u0020\u007f-\u009f]/

/** An editorial identity URI. Public route resolution belongs to the consumer. */
export function formatContentLink(model: string, id: string): string {
  return `cms:ref/${encodeURIComponent(model)}/${id}`
}

export function parseContentLink(input: string): { model: string; id: string } | undefined {
  const match = /^cms:ref\/([^/]+)\/([a-z](?:[a-z_]{0,61}[a-z])?_[0-9a-hjkmnp-tv-z]{26})$/.exec(input)
  if (!match) return undefined
  try {
    const model = decodeURIComponent(match[1]!)
    const id = match[2]!
    if (!model.trim() || /[\u0000-\u001f\u007f]/.test(model) || formatContentLink(model, id) !== input) return undefined
    return { model, id }
  } catch {
    return undefined
  }
}

/** Safe links allowed by the validator and built-in Link extension. */
export function isSafeRichTextUrl(input: string): boolean {
  const value = input.trim()
  if (!value || controlCharacters.test(value) || value.includes('\\') || value.startsWith('//')) return false
  const scheme = value.match(schemePattern)?.[1]?.toLowerCase()
  if (scheme === 'cms') return Boolean(parseContentLink(input))
  if (scheme) {
    if (scheme === 'http' || scheme === 'https') {
      try { const parsed = new URL(value); return parsed.protocol === `${scheme}:` && parsed.hostname.length > 0 } catch { return false }
    }
    if (scheme === 'mailto' || scheme === 'tel') {
      try { return new URL(value).protocol === `${scheme}:` && value.slice(value.indexOf(':') + 1).length > 0 } catch { return false }
    }
    return false
  }
  try {
    const parsed = new URL(value, 'https://content-link.invalid')
    return parsed.protocol === 'https:' && parsed.hostname === 'content-link.invalid'
  } catch {
    return false
  }
}

export type ContentLinkResolver = (target: { readonly model: string; readonly id: string }) => string | undefined

/** Leaves URL resolution to the consumer and removes unresolved identity links from rendered output. */
export function resolveContentLinks(content: import('@tiptap/core').JSONContent, resolve?: ContentLinkResolver): import('@tiptap/core').JSONContent {
  const marks = content.marks?.flatMap(mark => {
    const target = mark.type === 'link' && typeof mark.attrs?.href === 'string' ? parseContentLink(mark.attrs.href) : undefined
    if (!target) return [mark]
    const href = resolve?.(target)
    return href && !parseContentLink(href) && isSafeRichTextUrl(href) ? [{ ...mark, attrs: { ...mark.attrs, href: href.trim() } }] : []
  })
  return { ...content, ...(marks ? { marks } : {}), ...(content.content ? { content: content.content.map(node => resolveContentLinks(node, resolve)) } : {}) }
}

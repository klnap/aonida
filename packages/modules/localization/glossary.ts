type Entry = Readonly<Record<string, unknown>> & { readonly id: string }
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const terms = (value: unknown) => text(value).split(/\r?\n/).map(text).filter(Boolean).slice(0, 20)

export function editorialText(value: unknown, truncated?: () => void): string {
  if (typeof value === 'string' && value.length > 12000) truncated?.()
  if (typeof value === 'string') return value.slice(0, 12000)
  const parts: string[] = []
  let remaining = 12000
  let nodes = 2000
  function visit(node: unknown, depth: number) {
    if (depth > 24 || nodes <= 0 || !remaining) truncated?.()
    if (!node || typeof node !== 'object' || depth > 24 || --nodes < 0 || !remaining) return
    if ('text' in node && typeof node.text === 'string') {
      if (node.text.length > remaining) truncated?.()
      const part = node.text.slice(0, remaining)
      parts.push(part)
      remaining -= part.length
    }
    if ('content' in node && Array.isArray(node.content)) {
      for (const child of node.content) {
        if (nodes <= 0 || !remaining) { truncated?.(); break }
        visit(child, depth + 1)
      }
      if ('type' in node && node.type !== 'doc') parts.push(' ')
    }
  }
  visit(value, 0)
  return parts.join('').trim()
}

export function matcher(raw: string, locale: string, exact: boolean) {
  // Existing projects may use private identifiers that are not valid Intl locale tags.
  let segmenter: Intl.Segmenter
  try { segmenter = new Intl.Segmenter(locale, { granularity: 'word' }) }
  catch { segmenter = new Intl.Segmenter('en', { granularity: 'word' }) }
  const language = segmenter.resolvedOptions().locale
  const normalize = (value: string) => {
    const normalized = value.normalize('NFC').replace(/\s+/gu, ' ')
    return exact ? normalized : normalized.toLocaleLowerCase(language)
  }
  const value = normalize(raw)
  const boundaries = new Set([0, value.length])
  for (const { index, segment } of segmenter.segment(value)) {
    boundaries.add(index)
    boundaries.add(index + segment.length)
  }
  return (literal: string) => {
    const needle = normalize(literal)
    if (!needle) return
    let index = value.indexOf(needle)
    while (index >= 0) {
      const end = index + needle.length
      if (boundaries.has(index) && boundaries.has(end)) return { index, end }
      index = value.indexOf(needle, index + 1)
    }
  }
}

export function glossaryAdvice(entries: readonly Entry[], input: {
  model: string; field: string; sourceLocale: string; locale: string; source: unknown; target: unknown
}) {
  const source = editorialText(input.source)
  const target = editorialText(input.target)
  const modes = [false, true].map(exact => ({
    source: matcher(source, input.sourceLocale, exact), target: matcher(target, input.locale, exact),
  }))
  const matches = entries.slice(0, 100).flatMap(entry => {
    if (entry.sourceLocale !== input.sourceLocale || text(entry.modelScope) && entry.modelScope !== input.model ||
      text(entry.fieldScope) && entry.fieldScope !== input.field) return []
    const mode = modes[entry.caseSensitive ? 1 : 0]!
    const title = text(entry.title)
    const span = mode.source(title)
    if (!span) return []
    const protectedName = entry.doNotTranslate === true
    const preferred = protectedName ? title : text(entry.preferred)
    const alternatives = protectedName ? [] : terms(entry.alternatives)
    const discouraged = terms(entry.discouraged)
    const warning = !target.trim() ? undefined : discouraged.some(term => mode.target(term)) ? 'discouraged'
      : preferred && ![preferred, ...alternatives].some(term => mode.target(term)) ? protectedName ? 'protected' : 'missing' : undefined
    return [{ ...span, specificity: Number(Boolean(text(entry.fieldScope))) * 2 + Number(Boolean(text(entry.modelScope))), id: entry.id, title, preferred, alternatives, discouraged, protectedName, warning,
      context: text(entry.context), notes: text(entry.notes) }]
  }).sort((a, b) => a.index - b.index || b.end - a.end || b.specificity - a.specificity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  // Retain distinct meanings for a term but suppress ambiguous missing-term advice.
  const selected: typeof matches = []
  for (const match of matches) {
    const previous = selected.at(-1)
    if (!previous || previous.end <= match.index || previous.index === match.index && previous.end === match.end && previous.specificity === match.specificity) selected.push(match)
  }
  return selected
    .map(item => selected.some(other => other !== item && other.index === item.index && other.end === item.end)
      ? { ...item, warning: undefined } : item)
}

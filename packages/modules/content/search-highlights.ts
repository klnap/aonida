import { searchSpan } from 'aonida/contracts/dashboard'

// Only inspect values already present in the authorized response projection.
export function searchHighlights(data: unknown, term: string, fields: readonly { path: string }[]) {
  const highlights: Record<string, { text: string; matched: boolean }[]> = Object.create(null)
  if (!data || typeof data !== 'object') return highlights
  let count = 0
  for (const { path } of fields) {
    if (!Object.hasOwn(data, path)) continue
    const value = (data as Record<string, unknown>)[path]
    if (typeof value !== 'string') continue
    const span = searchSpan(value.slice(0, 4096), term)
    if (!span) continue
    const [start, end] = span
    if (end - start > 160) continue
    const before = Array.from(value.slice(0, start)).slice(-48).join('')
    const after = Array.from(value.slice(end, end + 96)).slice(0, 48).join('')
    highlights[path] = [
      ...(before ? [{ text: before, matched: false }] : []),
      { text: value.slice(start, end), matched: true },
      ...(after ? [{ text: after, matched: false }] : []),
    ]
    if (++count === 3) break
  }
  return highlights
}

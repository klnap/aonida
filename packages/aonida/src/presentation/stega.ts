type Source = { model: string; documentId: string; field: string }

// Variation selectors are invisible in normal text and preserve source identity
// even when two documents contain identical labels.
const start = '\u2063\u2063'
const end = '\u2063\u2064'

export function encodeSource(text: string, source: Source) {
  if (!text || text.includes(start)) return text
  const bytes = new TextEncoder().encode(JSON.stringify(source))
  let encoded = start
  for (const byte of bytes) encoded += String.fromCharCode(0xfe00 + (byte >> 4), 0xfe00 + (byte & 15))
  return text + encoded + end
}

export function decodeSource(text: string): Source | undefined {
  const offset = text.indexOf(start)
  if (offset < 0) return
  const last = text.indexOf(end, offset + start.length)
  if (last < 0 || last - offset > 4096) return
  const data = text.slice(offset + start.length, last)
  if (data.length % 2 || /[^\ufe00-\ufe0f]/u.test(data)) return
  const bytes = new Uint8Array(data.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = ((data.charCodeAt(2 * i) & 15) << 4) | (data.charCodeAt(2 * i + 1) & 15)
  try {
    const { model, documentId, field } = JSON.parse(new TextDecoder().decode(bytes))
    if ([model, documentId, field].every(value => typeof value === 'string' && value.length)) return { model, documentId, field }
  } catch { return }
}

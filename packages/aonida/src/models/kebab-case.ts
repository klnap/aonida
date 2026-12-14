export function normalizeKebabCase(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[Łł]/g, 'l').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').normalize('NFC')
}

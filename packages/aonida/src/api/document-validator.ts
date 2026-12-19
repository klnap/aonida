import { createHash } from 'node:crypto'

export function documentValidator(model: string, id: string, locale: string | undefined, version: number | undefined, response: unknown) {
  if (!Number.isSafeInteger(version) || version! < 1) return
  const hash = createHash('sha256').update(JSON.stringify([model, id, locale, version, response])).digest('base64url')
  return '"document-' + hash + '"'
}

// A wildcard cannot protect an edit against a concurrent revision.
export function matchesRevision(condition: string, tag: string | undefined) {
  return tag !== undefined && condition.split(',').some(value => value.trim() === tag)
}

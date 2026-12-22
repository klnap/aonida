import type { CompiledModel } from 'aonida/models/schema'
import type { DatabaseTransaction } from 'aonida/database'
import type { JsonValue } from 'aonida/models'
import { fieldValue, localizedFields } from '../content/localization.js'
import { editorialText, matcher } from './glossary.js'

/** Called only after full glossary and source read authorization, in one read snapshot. */
export async function matchGlossary(db: DatabaseTransaction, model: CompiledModel, document: unknown,
  sourceLocale: string, locale: string, signal: AbortSignal) {
  const end = performance.now() + 4000
  let truncated = false
  let remaining = 48000
  const fields = []
  for (const field of localizedFields(model.fields, true)) {
    if (!['text', 'textarea', 'richText'].includes(field.type)) continue
    const raw = editorialText(fieldValue(document, field.path), () => { truncated = true })
    if (!raw) continue
    if (fields.length >= 32 || remaining < raw.length) { truncated = true; break }
    remaining -= raw.length
    fields.push({ path: field.path, exact: matcher(raw, sourceLocale, true), folded: matcher(raw, sourceLocale, false) })
  }
  const results: Array<Record<string, JsonValue> & { id: string }> = []
  if (!fields.length) return { results, truncated }
  let after: string | undefined
  let visited = 0
  const limit = 500
  for (;;) {
    if (signal.aborted || performance.now() > end) return { results, truncated: true }
    const batch = await db.findDocuments({
      model: 'translationGlossary', locale, allLocales: true, stage: 'draft', limit, offset: 0,
      where: { kind: 'and', predicates: [
        { kind: 'condition', path: ['sourceLocale'], localized: false, operator: 'eq', value: sourceLocale },
        ...(after ? [{ kind: 'condition' as const, path: ['id'], localized: false, operator: 'gt' as const, value: after }] : []),
      ] }, sort: [{ path: ['id'], localized: false, direction: 'asc' }],
    })
    for (const { document: concept, localeDocument } of batch.records) {
      if (++visited > 20000 || signal.aborted || performance.now() > end) return { results, truncated: true }
      const { title, modelScope, fieldScope, caseSensitive } = concept.data
      if (typeof title !== 'string' || !title.trim() || modelScope && modelScope !== model.id) continue
      if (!fields.some(field => (!fieldScope || fieldScope === field.path) &&
        (caseSensitive ? field.exact : field.folded)(title.trim()))) continue
      if (results.length >= 100) return { results, truncated: true }
      const row: Record<string, JsonValue> & { id: string } = { id: concept.id }
      for (const key of ['title','sourceLocale','context','modelScope','fieldScope','caseSensitive','doNotTranslate']) {
        const value = concept.data[key]
        if (typeof value === 'string' || typeof value === 'boolean') row[key] = value
      }
      for (const key of ['preferred','alternatives','discouraged','notes']) {
        const value = localeDocument?.data[key]
        if (typeof value === 'string') {
          if ((key === 'alternatives' || key === 'discouraged') && value.split(/\r?\n/).length > 20) truncated = true
          row[key] = value
        }
      }
      results.push(row)
    }
    if (batch.records.length < limit) break
    after = batch.records.at(-1)!.document.id
  }
  return { results, truncated }
}

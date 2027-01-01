import type { DatabaseTransaction } from 'aonida/database'
import type { StoredDocument } from '../persistence.js'
import type { StoredContentReleaseEntry } from './persistence.js'
import { campaignDigest } from './campaign.js'

// Capture the published projection, never the ordinary working version or raw field values.
function identity(row: StoredDocument | undefined) {
  return row ? campaignDigest([row.id, row.publishedAt, row.data]) : null
}

export async function publishedScopes(database: DatabaseTransaction, entries: readonly StoredContentReleaseEntry[]) {
  const groups = new Map<string, Map<string, Set<string>>>()
  for (const { model, documentId, locales } of entries) {
    const documents = groups.get(model) ?? new Map<string, Set<string>>()
    const languages = documents.get(documentId) ?? new Set<string>()
    for (const locale of locales) languages.add(locale)
    documents.set(documentId, languages)
    groups.set(model, documents)
  }
  const scopes = new Map<string, { model: string; documentId: string; scope: 'document' | 'shared' | 'locale'; locale: string | null; identity: string | null }>()
  for (const [model, documents] of groups) {
    const snapshots = await database.getLifecycleSnapshots({ model, ids: [...documents.keys()], includeTrash: true })
    const byId = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]))
    for (const [documentId, languages] of documents) {
      const row = byId.get(documentId)
      const key = model + '\0' + documentId
      // The first or last translation can implicitly publish or remove its parent.
      scopes.set(key, { model, documentId, scope: languages.size ? 'shared' : 'document', locale: null, identity: identity(row?.published) })
      for (const locale of languages) {
        const translation = row?.locales.find(item => item.locale === locale)
        scopes.set(key + '\0' + locale, { model, documentId, scope: 'locale', locale, identity: identity(translation?.published) })
      }
    }
  }
  return scopes
}

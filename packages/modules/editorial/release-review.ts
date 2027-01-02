import { createHash } from 'node:crypto'
import type { DatabaseTransaction } from 'aonida/database'
import { OperationError } from 'aonida/errors'
import type { CampaignMember, StoredContentRelease, StoredContentReleaseEntry } from '../content/publication/persistence.js'
import { editorialStore } from './postgres/definitions.js'
import { publicationReviewBlocker, type EditorialReviewCandidate } from './review-state.js'

function unavailable(): never {
  throw new OperationError('CONCURRENCY_CONFLICT', 'Review the current release sources before publishing.')
}

export function campaignCandidate(members: readonly CampaignMember[], model: string, documentId: string,
  locale: string | null, locales?: readonly string[]): EditorialReviewCandidate {
  const selected = members.filter(item => item.model === model && item.documentId === documentId &&
    (item.scope === 'shared' || (locales ?? [locale]).some(language => language === (item.locale || null))))
    .sort((a, b) => a.id.localeCompare(b.id))
  const first = selected[0]
  if (!first || (locales ?? [locale]).some(language => !selected.some(item => (item.locale || null) === language))) unavailable()
  const version = Math.max(...selected.map(item => item.version))
  // Checkpoint IDs and versions are immutable. Scheduling changes the release row version only.
  const contentDigest = createHash('sha256').update(JSON.stringify(selected.map(item =>
    [item.id, item.version, item.scope, item.locale, item.snapshot.intent, item.snapshot.schemaVersion,
      item.snapshot.base, item.snapshot.sharedBase, item.snapshot.mediaSources]))).digest('hex')
  return { model, documentId, locale, ...(locales ? { locales } : {}), version, contentDigest,
    source: { kind: 'campaign', id: first.releaseId, version } }
}

export async function assertCampaignReviews(database: DatabaseTransaction, release: StoredContentRelease,
  entries: readonly StoredContentReleaseEntry[]) {
  const store = editorialStore(database)
  if (!store) unavailable()
  const members = await database.contentReleases?.campaign?.readHeads?.(release.id, release.version)
  if (!members?.length) unavailable()
  const documents = new Map(entries.map(entry => [JSON.stringify([entry.model, entry.documentId]), entry]))
  for (const { model, documentId } of documents.values()) {
    const binding = await store.forModel(model, true)
    if (!binding) continue
    const definition = binding.draft
    const selected = members.filter(item => item.model === model && item.documentId === documentId)
    const languages = selected.flatMap(item => item.locale ? [item.locale] : []).sort()
    const joint = definition.languageReview === 'joint' && languages.length > 0
    const candidates = joint ? [campaignCandidate(selected, model, documentId, null, languages)]
      : (languages.length ? languages : [null]).map(locale => campaignCandidate(selected, model, documentId, locale))
    for (const candidate of candidates) {
      const run = await store.campaignDecision(release.id, candidate)
      if (publicationReviewBlocker({ kind: 'required', scopes: [{
        candidate, definitionId: definition.id, definitionVersion: definition.expectedVersion,
        decision: run?.status === 'ready' ? {
          definitionId: run.definitionId, definitionVersion: run.definitionVersion,
          state: { status: 'approved', round: run.round, runVersion: run.version, candidate: run.candidate },
        } : null,
      }] })) unavailable()
    }
  }
}

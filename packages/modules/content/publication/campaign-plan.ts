import type { DatabaseTransaction } from 'aonida/database'
import { OperationError } from 'aonida/errors'
import type { CompiledModel } from 'aonida/models/schema'
import { effectiveModelLocales } from '../../localization/localization.js'
import { localizationReadiness, overlayFields } from '../localization.js'
import { campaignDigest } from './campaign.js'
import type { CampaignMember, StoredContentRelease, StoredContentReleaseEntry } from './persistence.js'
import { splitAndValidateDocument } from '../validation.js'

export interface CampaignEntry extends StoredContentReleaseEntry {
  readonly checkpoint: CampaignMember
  readonly sharedCheckpoint?: CampaignMember
}

function conflict(): never {
  throw new OperationError('CONCURRENCY_CONFLICT', 'Campaign sources changed or cannot be resolved. Review the release again.')
}

/** Resolve immutable heads and their publication bases independently of ordinary draft versions. */
export async function campaignPlan(database: DatabaseTransaction, release: StoredContentRelease,
  modelFor: (model: string) => CompiledModel, lock: boolean,
  checkMediaAccess: (model: string, id: string) => Promise<unknown>): Promise<CampaignEntry[]> {
  const members = await database.contentReleases?.campaign?.readHeads?.(release.id, release.version)
  if (!members?.length || members.length !== release.campaignCount || members.length > 100) conflict()
  if (lock) {
    if (!database.lockDocument) conflict()
    const parents = new Map(members.map(item => [`${item.model}\0${item.documentId}`, item]))
    for (const key of [...parents.keys()].sort()) {
      const parent = parents.get(key)!
      await database.lockDocument({ model: parent.model, id: parent.documentId })
    }
  }
  await checkCampaignMedia(database, members, modelFor, lock, checkMediaAccess)
  const localization = await database.localization?.read()
  const entries: CampaignEntry[] = []
  // Compose shared values only after every explicit translation has been checked.
  const ordered = [...members].sort((a, b) => Number(a.scope === 'shared') - Number(b.scope === 'shared'))
  for (const checkpoint of ordered) {
    const { model, documentId, locale, scope, snapshot } = checkpoint
    const definition = modelFor(model)
    if (snapshot.schemaVersion !== campaignDigest(definition.fields) ||
      scope === 'shared' && snapshot.intent !== 'publish' || (definition.localization === 'none') !== (scope === 'document') ||
      (scope === 'locale') !== Boolean(locale) || checkpoint.releaseId !== release.id) conflict()
    const [doc] = await database.getLifecycleSnapshots({ model, ids: [documentId], includeTrash: true })
    if (locale) {
      if (!localization) conflict()
      const enabled = effectiveModelLocales(definition, localization)
      if (!enabled.includes(locale)) conflict()
      if (snapshot.intent === 'publish' && definition.publicationCompleteness === 'all-locales') {
        const selected = members.filter(item => item.model === model && item.documentId === documentId)
        const shared = selected.find(item => item.scope === 'shared')?.snapshot.values ?? doc?.published?.data ?? {}
        for (const language of enabled) {
          const translation = selected.find(item => item.locale === language)
          const data = translation ? translation.snapshot.values : doc?.locales.find(item => item.locale === language)?.published?.data
          if (!data || translation?.snapshot.intent === 'withdraw' || localizationReadiness(definition.fields,
            overlayFields(shared, data, definition.fields), { documentId, locale: language, scope: 'localized' }).issues.length) conflict()
        }
      }
    }
    if (snapshot.releaseOnly || snapshot.source === 'new') {
      const siblings = members.filter(item => item.model === model && item.documentId === documentId)
      if (doc || snapshot.intent !== 'publish' || snapshot.base !== null ||
        siblings.some(item => !item.snapshot.releaseOnly || item.snapshot.intent !== 'publish')) conflict()
      if (scope === 'shared') {
        if (!siblings.some(item => item.scope === 'locale')) conflict()
        continue
      }
      const shared = siblings.find(item => item.scope === 'shared')
      if (locale && !shared) conflict()
      const primary = !locale || siblings.find(item => item.scope === 'locale') === checkpoint
      entries.push({ model, documentId, checkpoint, expectedVersion: 0, locales: locale ? [locale] : [],
        includeShared: primary, operation: 'publish', ...(primary && shared ? { sharedCheckpoint: shared } : {}) })
      continue
    }
    if (!doc?.working || doc.trashed) conflict()
    const variant = locale ? doc.locales.find(item => item.locale === locale) : undefined
    if (locale && (!variant?.working || !doc.published && !members.some(item =>
      item.model === model && item.documentId === documentId && item.scope === 'shared'))) conflict()
    if (locale && checkpoint.snapshot.sharedBase !== (doc.published ? campaignDigest(doc.published.data) : null)) conflict()
    const base = locale ? variant?.published : doc.published
    if (base) {
      const fields = Object.fromEntries(definition.fields.filter(field => Object.hasOwn(base.data, field.name))
        .map(field => [field.name, base.data[field.name]]))
      const split = splitAndValidateDocument(definition.fields, fields, { complete: false, defaults: false, allowGenerated: true })
      const digest = campaignDigest([base.publishedAt, snapshot.baseVersion ?? base.version, locale ? split.locale : split.document])
      if (digest !== snapshot.base) conflict()
    } else if (snapshot.base !== null || snapshot.intent === 'withdraw') conflict()
    if (snapshot.source === 'revision') {
      const revision = snapshot.sourceId && await database.getRevision({ model, id: documentId, revisionId: snapshot.sourceId })
      if (!revision || !revision.snapshot || revision.operation === 'unpublish') conflict()
    }
    if (!doc.working.version) conflict()
    if (scope === 'shared') {
      const siblings = members.filter(item => item.model === model && item.documentId === documentId && item.scope === 'locale')
      const primary = siblings.find(item => item.snapshot.intent === 'publish')
      if (primary) {
        const index = entries.findIndex(item => item.checkpoint.id === primary.id)
        if (index < 0) conflict()
        entries[index] = { ...entries[index]!, includeShared: true, sharedCheckpoint: checkpoint }
      } else {
        const retained = doc.locales.find(item => item.published && !siblings.some(other => other.locale === item.locale))
        if (!retained?.working) conflict()
        entries.push({ model, documentId, checkpoint, sharedCheckpoint: checkpoint, expectedVersion: doc.working.version,
          locales: [retained.locale], includeShared: true, operation: 'publish' })
      }
      continue
    }
    entries.push({ model, documentId, checkpoint, expectedVersion: doc.working.version, locales: locale ? [locale] : [],
      includeShared: !locale, operation: snapshot.intent === 'withdraw' ? 'unpublish' : 'publish' })
  }
  return entries
}


export async function checkCampaignMedia(database: import('aonida/database').DatabaseOperations,
  members: readonly CampaignMember[], modelFor: (model: string) => CompiledModel, lock: boolean,
  checkMediaAccess: (model: string, id: string) => Promise<unknown>) {
  const assets = new Map<string, { model: string; id: string; sourceVersion: string }>()
  for (const { snapshot } of members) {
    for (const reference of snapshot.references) {
      if (reference.kind !== 'media' && !modelFor(reference.model).upload) continue
      const asset = snapshot.mediaSources?.find(item => item.model === reference.model && item.id === reference.id)
      if (!asset) conflict()
      const key = asset.model + '\0' + asset.id
      if (assets.has(key) && assets.get(key)!.sourceVersion !== asset.sourceVersion) conflict()
      assets.set(key, asset)
      if (assets.size > 500) conflict()
    }
  }
  if (lock && assets.size) await database.media?.lockIndex()
  for (const key of [...assets.keys()].sort()) {
    const asset = assets.get(key)!
    await checkMediaAccess(asset.model, asset.id)
    const object = lock ? await database.media?.lockObject(asset) : await database.media?.findObject(asset)
    if (object?.state !== 'ready' || object.archived || object.file?.inspection?.sourceVersion !== asset.sourceVersion) conflict()
  }
}

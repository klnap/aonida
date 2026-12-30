import { createHash } from 'node:crypto'
import { OperationError } from "aonida/errors"
import type { FieldIssue } from "aonida/errors"
import type { DatabaseOperations } from "aonida/database"
import type { ContentReferenceIndexRecord, DocumentReference, LifecycleDocumentSnapshot } from './persistence.js'
import type { CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import { overlayFields } from './localization.js'
import { inspectReferences, mayReference, referenceKey } from './references.js'
import type { ContentReference } from './references.js'

export interface Dependency extends ContentReference {
  readonly sourceModel: string
  readonly sourceId: string
  readonly sourceTitle: string
  readonly sourceTrashed?: boolean
  readonly stage: 'draft' | 'published'
  readonly locale?: string
  readonly scope: 'shared' | 'localized'
  readonly available?: boolean
  readonly targetTitle?: string
}

export const integrityScanLimit = 2000

export function referenceIndexFingerprint(model: CompiledModel): string {
  return createHash('sha256').update(JSON.stringify({ integrityVersion: 2, id: model.id, publishing: model.publishing, localization: model.localization, fields: model.fields })).digest('hex')
}

export function indexedReferences(model: CompiledModel, snapshot: LifecycleDocumentSnapshot,
  inspect: (model: CompiledModel, data: unknown) => ReturnType<typeof inspectReferences>): { records: ContentReferenceIndexRecord[]; unsupported: readonly string[] } {
  const rows: ContentReferenceIndexRecord[] = []
  const unsupported = new Set<string>()
  const append = (data: unknown, stage: 'draft' | 'published', scope: 'shared' | 'localized', locale = '') => {
    const analysis = inspect(model, data)
    analysis.unsupported.forEach(path => unsupported.add(path))
    analysis.invalid.forEach(path => unsupported.add(path))
    for (const reference of analysis.references) rows.push({
      model: model.id, id: snapshot.id, targetModel: reference.model, targetId: reference.id,
      path: reference.path, kind: reference.kind, weak: reference.weak === true, stage, scope, locale,
      ...(reference.mediaKind ? { mediaKind: reference.mediaKind } : {}), trashed: snapshot.trashed === true,
    })
  }
  for (const [stage, root] of [['draft', snapshot.working], ['published', model.publishing ? snapshot.published : undefined]] as const) {
    if (!root) continue
    append(root.data, stage, 'shared')
    if (model.localization === 'none') continue
    for (const variant of snapshot.locales) {
      const localized = stage === 'draft' ? variant.working : variant.published
      if (localized) append(localized.data, stage, 'localized', variant.locale)
    }
  }
  return { records: [...new Map(rows.map(row => [JSON.stringify([row.targetModel,row.targetId,row.path,row.kind,row.weak,row.stage,row.scope,row.locale]), row])).values()], unsupported: [...unsupported] }
}

export function requireIntegrity(db: DatabaseOperations) {
  if (!db.integrity) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot enforce content integrity for this operation.')
  return db.integrity
}

export function documentTitle(model: CompiledModel, data: Readonly<Record<string, JsonValue>>, id: string): string {
  const title = model.fields.find(field => ['title', 'name', 'label'].includes(field.name) && field.dataType === 'string' && !field.sensitive && !field.encrypted && field.trackChanges)
  const value = title && data[title.name]
  return typeof value === 'string' && value.trim() ? value : id
}

export function referenceProjections(model: CompiledModel, snapshot: LifecycleDocumentSnapshot, stage: 'draft' | 'published', locales: readonly string[]): {
  shared: Readonly<Record<string, JsonValue>>; localized: Readonly<Record<string, JsonValue>>; locale?: string | undefined
}[] {
  const parent = stage === 'draft' ? snapshot.working : snapshot.published
  if (!parent) return []
  if (model.localization === 'none') return [{ shared: parent.data, localized: {}, locale: undefined }]
  const versions = snapshot.locales.flatMap(variant => {
    const row = stage === 'draft' ? variant.working : variant.published
    return row && locales.includes(variant.locale) ? [{ shared: parent.data, localized: row.data, locale: variant.locale }] : []
  })
  return versions.length || stage === 'published' ? versions : [{ shared: parent.data, localized: {}, locale: undefined }]
}

export async function inspectIncoming(db: DatabaseOperations, schema: CompiledSchema, target: DocumentReference, uploads: ReadonlySet<string>, referenceFreeFeatures: ReadonlySet<string>,
  options: { stage?: 'draft' | 'published'; locale?: string; includeSelf?: boolean; offset?: number; limit: number; includeTrash?: boolean;
    checkShape?: (model: CompiledModel, data: unknown) => boolean;
    authorizeSource?: (source: { model: string; id: string; path: string; stage: 'draft' | 'published'; locale?: string }, candidates: readonly string[]) => Promise<boolean> }) {
  const entries: Dependency[] = []
  const seen = new Set<string>()
  let remaining = integrityScanLimit
  let unsupported = false
  let scanned = 0
  let matched = 0
  const requestedOffset = options.offset ?? 0
  const integrity = requireIntegrity(db)
  const registeredLocales = (await db.localization?.read())?.locales.map(item => item.code) ?? []
  const registeredModels = new Set(schema.models.map(model => model.id))
  const indexedDependencies = await integrity.incomingReferences({ targetModel: target.model, targetId: target.id,
    ...(options.stage ? { stage: options.stage } : {}), ...(options.locale ? { locale: options.locale } : {}),
    ...(options.includeTrash ? { includeTrash: true } : {}), limit: remaining + 1 })
  if (indexedDependencies.length > remaining) return { entries, complete: false, unsupported: true, scanned, matched }
  unsupported = indexedDependencies.some(reference => !registeredModels.has(reference.model))
  for (const model of schema.models) {
    if ((!options.includeTrash && !mayReference(model.fields, target.model)) || options.stage === 'published' && !model.publishing) continue
    const indexed = await integrity.referenceIndexReady(model.id, referenceIndexFingerprint(model))
    if (indexed) {
      const indexRows = await integrity.incomingReferences({ sourceModel: model.id, targetModel: target.model, targetId: target.id,
        ...(options.stage ? { stage: options.stage } : {}), ...(options.locale ? { locale: options.locale } : {}),
        ...(options.includeTrash ? { includeTrash: true } : {}), limit: remaining + 1 })
      if (indexRows.length > remaining) return { entries, complete: false, unsupported, scanned, matched }
      remaining -= indexRows.length
      scanned += indexRows.length
      const snapshots = new Map<string, LifecycleDocumentSnapshot>()
      for (let batchOffset = 0; batchOffset < indexRows.length; batchOffset += 100) {
        const batch = indexRows.slice(batchOffset, batchOffset + 100)
        const ids = [...new Set(batch.map(row => row.id))]
        for (const snapshot of await db.getLifecycleSnapshots({ model: model.id, ids, ...(options.includeTrash ? { includeTrash: true } : {}) })) snapshots.set(snapshot.id, snapshot)
      }
      const candidates = [...snapshots.keys()]
      for (const row of indexRows) {
        const snapshot = snapshots.get(row.id)
        if (!snapshot) continue
        const self = model.id === target.model && snapshot.id === target.id
        if (self && !options.includeSelf && !options.locale) continue
        if (options.locale && row.locale && options.locale !== row.locale) continue
        const projection = referenceProjections(model, snapshot, row.stage, registeredLocales)
          .find(item => row.scope === 'shared' || item.locale === row.locale)
        if (!projection) continue
        const source = row.scope === 'shared' ? projection.shared : projection.localized
        if (options.checkShape && !options.checkShape(model, source)) { unsupported = true; continue }
        const analysis = inspectReferences(model, source, uploads, referenceFreeFeatures)
        unsupported ||= analysis.unsupported.length > 0
        const reference = analysis.references.find(item => item.model === target.model && item.id === target.id &&
          item.path === row.path && item.kind === row.kind)
        if (!reference) continue
        if (options.authorizeSource && !await options.authorizeSource({ model: model.id, id: snapshot.id, path: reference.path, stage: row.stage,
          ...(row.scope === 'localized' && row.locale ? { locale: row.locale } : {}) }, candidates)) continue
        if (self && !options.includeSelf && row.locale === options.locale) continue
        const key = JSON.stringify([model.id, snapshot.id, row.stage, row.scope, row.locale || undefined, referenceKey(reference)])
        if (seen.has(key)) continue
        seen.add(key)
        if (matched++ < requestedOffset) continue
        const values = overlayFields(projection.shared, projection.localized, model.fields)
        entries.push({ ...reference, sourceModel: model.id, sourceId: snapshot.id, sourceTitle: documentTitle(model, values, snapshot.id),
          stage: row.stage, scope: row.scope, ...(snapshot.trashed ? { sourceTrashed: true } : {}),
          ...(row.locale && (row.scope === 'localized' || options.locale) ? { locale: row.locale } : {}) })
        if (entries.length >= options.limit) return { entries, complete: false, unsupported, scanned, matched }
      }
      continue
    }
    let after: string | undefined
    while (true) {
      const size = Math.min(remaining + 1, 100)
      const ids = await integrity.pageIds({ model: model.id, ...(after ? { after } : {}), limit: size, ...(options.includeTrash ? { includeTrash: true } : {}) })
      if (ids.length > remaining) return { entries, complete: false, unsupported, scanned, matched }
      remaining -= ids.length
      scanned += ids.length
      const snapshots = await db.getLifecycleSnapshots({ model: model.id, ids, ...(options.includeTrash ? { includeTrash: true } : {}) })
      for (const snapshot of snapshots) {
        const self = model.id === target.model && snapshot.id === target.id
        if (self && !options.includeSelf && !options.locale) continue
        for (const stage of options.stage ? [options.stage] : ['draft', 'published'] as const) {
          const locales = options.includeTrash ? snapshot.locales.map(item => item.locale) : registeredLocales
          const projections = referenceProjections(model, snapshot, stage, locales)
          // A legacy published root without locale rows is still stored content.
          if (options.includeTrash && stage === 'published' && snapshot.published && !projections.length) {
            projections.push({ shared: snapshot.published.data, localized: {}, locale: undefined })
          }
          for (const version of projections) {
            if (self && !options.includeSelf && version.locale === options.locale) continue
            if (options.locale && version.locale && options.locale !== version.locale) continue
            const values = overlayFields(version.shared, version.localized, model.fields)
            for (const scope of ['shared', 'localized'] as const) {
              if (options.checkShape && !options.checkShape(model, version[scope])) { unsupported = true; continue }
              const analysis = inspectReferences(model, version[scope], uploads, referenceFreeFeatures)
              unsupported ||= analysis.unsupported.length > 0
              for (const ref of analysis.references) {
                if (ref.model !== target.model || ref.id !== target.id) continue
                if (options.authorizeSource && !await options.authorizeSource({ model: model.id, id: snapshot.id, path: ref.path, stage,
                  ...(scope === 'localized' && version.locale ? { locale: version.locale } : {}) }, ids)) continue
                const key = JSON.stringify([model.id, snapshot.id, stage, scope, scope === 'localized' ? version.locale : undefined, referenceKey(ref)])
                if (seen.has(key)) continue
                seen.add(key)
                if (matched++ < requestedOffset) continue
                entries.push({ ...ref, sourceModel: model.id, sourceId: snapshot.id, sourceTitle: documentTitle(model, values, snapshot.id),
                  stage, scope, ...(snapshot.trashed ? { sourceTrashed: true } : {}), ...(version.locale && (scope === 'localized' || options.locale) ? { locale: version.locale } : {}) })
                if (entries.length >= options.limit) return { entries, complete: false, unsupported, scanned, matched }
              }
            }
          }
        }
      }
      if (ids.length < size) break
      after = ids.at(-1)!
    }
  }
  return { entries, complete: true, unsupported, scanned, matched }
}

// Validate a whole page per publication perspective and locale, including legacy weak edges.
export async function verifyReindexPage(db: DatabaseOperations, schema: CompiledSchema, model: CompiledModel,
  records: readonly ContentReferenceIndexRecord[]) {
  const groups = new Map<string, ContentReferenceIndexRecord[]>()
  for (const record of records) {
    if (record.trashed) continue
    const key = JSON.stringify([record.stage, record.scope, record.locale])
    const group = groups.get(key) ?? []
    group.push(record)
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    const { stage, scope, locale } = group[0]!
    const references = group.map(row => ({ model: row.targetModel, id: row.targetId, kind: row.kind,
      path: row.path, ...(row.mediaKind && { mediaKind: row.mediaKind }) }))
    const failures: FieldIssue[] = []
    const sources = new Map<ContentReference, ContentReferenceIndexRecord>(references.map((ref, i) => [ref, group[i]!]))
    await referenceIssues(db, schema, model, '', { references, unsupported: [] }, {
      stage, scope, ...(locale && { locale }), requireMedia: true, lock: true,
      onTarget(ref, available) {
        if (available || failures.length >= 50) return
        const source = sources.get(ref)!
        failures.push({ documentId: source.id, field: source.path, scope, ...(locale && { locale }),
          code: 'REFERENCE_UNAVAILABLE', message: `Resolve the ${stage} reference to ${ref.model}/${ref.id} before rebuilding.` })
      },
    })
    if (failures.length) {
      const first = failures[0]!
      throw new OperationError('RELATIONSHIP_CONFLICT', `${model.id}/${first.documentId} at ${first.field}: ${first.message}`,
        { issues: failures, errorReason: 'referenceIntegrityBlocked' })
    }
  }
}

export async function referenceIssues(db: DatabaseOperations, schema: CompiledSchema, model: CompiledModel, id: string,
  analysis: Omit<ReturnType<typeof inspectReferences>, 'invalid'> & { readonly invalid?: readonly string[] }, options: { stage: 'draft' | 'published'; locale?: string; lock?: boolean; requireMedia?: boolean; publicInspection?: boolean; requiredLocales?: readonly string[]; selfPublished?: ReadonlySet<string>; scope?: 'shared' | 'localized'; onTarget?: (ref: ContentReference, available: boolean, snapshot?: LifecycleDocumentSnapshot) => void
    verifyMedia?: (ref: ContentReference, object: import('../media/persistence.js').MediaObjectRecord) => Promise<boolean>
  }): Promise<FieldIssue[]> {
  const { stage, locale, lock, selfPublished } = options
  const scope = options.scope ?? (locale ? 'localized' : 'shared')
  const issue = (field: string, code: FieldIssue['code'], message: string): FieldIssue => ({
    documentId: id, field, scope, ...(scope === 'localized' && locale ? { locale } : {}), code, message,
  })
  const issues = analysis.unsupported.map(path => issue(path, 'REFERENCE_UNSUPPORTED', 'Reference integrity cannot be evaluated for this content type.'))
  issues.push(...(analysis.invalid ?? []).map(path => issue(path, 'INVALID_FIELD', 'This link has an unsafe or unsupported format.')))
  const registeredLocales = options.requiredLocales?.length ? options.requiredLocales : (await db.localization?.read())?.locales.map(item => item.code) ?? []
  const targets = new Map<string, Set<string>>()
  for (const ref of analysis.references) {
    const ids = targets.get(ref.model) ?? new Set<string>()
    ids.add(ref.id)
    targets.set(ref.model, ids)
  }
  const snapshots = new Map<string, LifecycleDocumentSnapshot>()
  const media = new Map<string, Awaited<ReturnType<NonNullable<DatabaseOperations['media']>['findObject']>>>()
  for (const [targetModel, ids] of [...targets].sort(([a], [b]) => a.localeCompare(b))) {
    const definition = schema.models.find(item => item.id === targetModel)
    if (!definition) continue
    const ordered = [...ids].sort()
    for (let offset = 0; offset < ordered.length; offset += 100) {
      const batch = ordered.slice(offset, offset + 100)
      if (lock) {
        const integrity = requireIntegrity(db)
        if (integrity.lockTargets) await integrity.lockTargets(targetModel, batch)
        else for (const target of batch) await integrity.lock({ model: targetModel, id: target }, false)
      }
      for (const snapshot of await db.getLifecycleSnapshots({ model: targetModel, ids: batch })) snapshots.set(`${targetModel}/${snapshot.id}`, snapshot)
      if (definition.upload && db.media && (stage === 'published' || lock || options.requireMedia)) {
        const objects = db.media.findObjects
          ? await db.media.findObjects(targetModel, batch)
          : await Promise.all(batch.map(assetId => db.media!.findObject({ model: targetModel, id: assetId })))
        for (const object of objects) if (object) media.set(`${targetModel}/${object.id}`, object)
      }
    }
  }
  for (const ref of analysis.references) {
    const definition = schema.models.find(item => item.id === ref.model)
    const key = `${ref.model}/${ref.id}`
    const snapshot = snapshots.get(key)
    // Legacy weak metadata is preserved for reconciliation, never an integrity exemption.
    if (!definition || !snapshot?.working) {
      options.onTarget?.(ref, false)
      issues.push(issue(ref.path, 'REFERENCE_UNAVAILABLE', 'The referenced resource is missing or unavailable.'))
      continue
    }
    if ((ref.kind === 'media') !== Boolean(definition.upload)) {
      options.onTarget?.(ref, false)
      issues.push(issue(ref.path, 'REFERENCE_UNAVAILABLE', 'The referenced resource is missing or unavailable.'))
      continue
    }
    if (definition.upload && (stage === 'published' || lock || options.requireMedia)) {
      const object = media.get(key)
      const available = object?.state === 'ready' && matchesUsage(object, ref.usage) && (!ref.mediaKind || (ref.mediaKind === 'visual' ? object.kind === 'image' || object.kind === 'video' : object.kind === ref.mediaKind))
        && (!options.verifyMedia || await options.verifyMedia(ref, object))
      options.onTarget?.(ref, available, snapshot)
      if (!available) {
        issues.push(issue(ref.path, 'MEDIA_UNAVAILABLE', 'The referenced media asset is unavailable or has an incompatible type.'))
      }
    } else if (stage === 'published') {
      const requested = definition.localization === 'none' ? [''] : locale ? [locale] : registeredLocales
      const available = requested.every(code => {
        if (selfPublished && ref.model === model.id && ref.id === id && selfPublished.has(code)) return true
        if (!code) return Boolean(definition.publishing ? snapshot.published : snapshot.working)
        const variant = snapshot.locales.find(item => item.locale === code)
        return Boolean(definition.publishing ? variant?.published : variant?.working)
      })
      options.onTarget?.(ref, available, snapshot)
      if (!available) issues.push(options.publicInspection
        ? issue(ref.path, 'REFERENCE_UNAVAILABLE', 'The referenced resource is missing or unavailable.')
        : issue(ref.path, 'REFERENCE_NOT_PUBLISHED', locale ? `The referenced document is unavailable in the ${locale} published context.` : 'The referenced document is unavailable in a required published context.'))
    } else {
      options.onTarget?.(ref, true, snapshot)
    }
  }
  return issues
}

/** Include the undo receipt from the same transaction that moved the document to Trash. */
export function trashWithReceipt(api: Pick<import('./types.js').LocalAPI, 'transaction'>, input: import('./types.js').FindByIdInput) {
  return api.transaction(async tx => {
    const deleted = await tx.delete(input)
    if (!deleted) return { deleted }
    const { results: entries } = await tx.listTrash({ model: input.model, query: input.id,
      ...(input.context ? { context: input.context } : {}) })
    const entry = entries.find(candidate => candidate.id === input.id)
    return entry
      ? { deleted, trashReceipt: { model: entry.model, id: entry.id, trashedAt: entry.trashedAt,
          ...(entry.version === undefined ? {} : { version: entry.version }) } }
      : { deleted }
  })
}


function matchesUsage(object: import('../media/persistence.js').MediaObjectRecord, rule: ContentReference['usage']) {
  if (!rule) return true
  if (object.kind !== rule.kind) return false
  const file = object.file
  if (rule.accept && (!file || !rule.accept.includes(file.contentType)) ||
      rule.maxSize !== undefined && (!file || !(file.size <= rule.maxSize))) return false
  function within(value?: number, minimum?: number, maximum?: number) {
    return minimum === undefined && maximum === undefined ||
      value !== undefined && Number.isFinite(value) && value >= (minimum ?? 0) && value <= (maximum ?? Infinity)
  }
  if ((rule.kind === 'video' || rule.kind === 'audio') &&
      !within(file?.duration, rule.minDuration, rule.maxDuration)) return false
  if (rule.kind === 'image' || rule.kind === 'video') {
    if (!within(file?.width, rule.minWidth, rule.maxWidth) || !within(file?.height, rule.minHeight, rule.maxHeight)) return false
    if (rule.aspectRatio) {
      const [x, y] = rule.aspectRatio.split(':').map(Number)
      if (!file?.width || !file.height || file.width * y! !== file.height * x!) return false
    }
  }
  return true
}

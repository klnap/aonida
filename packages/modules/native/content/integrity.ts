import { OperationError } from '../../../runtime/src/errors.js'
import type { FieldIssue } from '../../../runtime/src/errors.js'
import type { DatabaseOperations } from '../../../runtime/src/database/types.js'
import type { DocumentReference, LifecycleDocumentSnapshot } from './persistence.js'
import type { CompiledModel, CompiledSchema } from '../../../runtime/src/schema.js'
import type { JsonValue } from '../../../runtime/src/types.js'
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

export function requireIntegrity(db: DatabaseOperations) {
  if (!db.integrity) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot enforce content integrity for this operation.')
  return db.integrity
}

export function documentTitle(model: CompiledModel, data: Readonly<Record<string, JsonValue>>, id: string): string {
  const title = model.fields.find(field => ['title', 'name', 'label'].includes(field.name) && field.dataType === 'string' && field.trackChanges)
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
  options: { stage?: 'draft' | 'published'; locale?: string; includeSelf?: boolean; offset?: number; limit: number; includeTrash?: boolean; checkShape?: (model: CompiledModel, data: unknown) => boolean }) {
  const entries: Dependency[] = []
  const seen = new Set<string>()
  let remaining = integrityScanLimit
  let unsupported = false
  let scanned = 0
  let matched = 0
  const offset = options.offset ?? 0
  const integrity = requireIntegrity(db)
  const registeredLocales = (await db.localization?.read())?.locales.map(item => item.code) ?? []
  for (const model of schema.models) {
    if ((!options.includeTrash && !mayReference(model.fields, target.model)) || options.stage === 'published' && !model.publishing) continue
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
                const key = JSON.stringify([model.id, snapshot.id, stage, scope, scope === 'localized' ? version.locale : undefined, referenceKey(ref)])
                if (seen.has(key)) continue
                seen.add(key)
                if (matched++ < offset) continue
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

export async function referenceIssues(db: DatabaseOperations, schema: CompiledSchema, model: CompiledModel, id: string,
  analysis: Omit<ReturnType<typeof inspectReferences>, 'invalid'> & { readonly invalid?: readonly string[] }, options: { stage: 'draft' | 'published'; locale?: string; lock?: boolean; requireMedia?: boolean; publicInspection?: boolean; requiredLocales?: readonly string[]; selfPublished?: ReadonlySet<string>; scope?: 'shared' | 'localized'; onTarget?: (ref: ContentReference, available: boolean, snapshot?: LifecycleDocumentSnapshot) => void }): Promise<FieldIssue[]> {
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
    if (lock) for (const target of ordered) await requireIntegrity(db).lock({ model: targetModel, id: target }, false)
    for (let offset = 0; offset < ordered.length; offset += 100) {
      const batch = ordered.slice(offset, offset + 100)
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
    if (!definition || !snapshot?.working || (ref.kind === 'media') !== Boolean(definition.upload)) {
      options.onTarget?.(ref, false)
      issues.push(issue(ref.path, 'REFERENCE_UNAVAILABLE', 'The referenced resource is missing or unavailable.'))
      continue
    }
    if (definition.upload && (stage === 'published' || lock || options.requireMedia)) {
      const object = media.get(key)
      const available = object?.state === 'ready' && (!ref.mediaKind || (ref.mediaKind === 'visual' ? object.kind === 'image' || object.kind === 'video' : object.kind === ref.mediaKind))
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
    const { entries } = await tx.listTrash({ model: input.model, query: input.id, page: 1,
      ...(input.context ? { context: input.context } : {}) })
    const entry = entries.find(candidate => candidate.id === input.id)
    return entry
      ? { deleted, trashReceipt: { model: entry.model, id: entry.id, trashedAt: entry.trashedAt,
          ...(entry.version === undefined ? {} : { version: entry.version }) } }
      : { deleted }
  })
}

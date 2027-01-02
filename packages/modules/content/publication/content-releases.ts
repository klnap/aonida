import { normalizePagination } from 'aonida/models/pagination'
import type { Paginated, PaginationConfig, PaginationInput } from '@aonida/sdk/contracts'
import type { ContentReleaseFilters } from './persistence.js'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { canManagePublication, permissionSegment } from '../../auth/field-access.js'
import { inspectReferences } from '../references.js'
import type { DatabaseTransaction } from 'aonida/database'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Job, JobError } from '../../jobs/jobs.js'
import type { JobDefinition, JobExecution, JobsAPI } from '../../jobs/jobs.js'
import { activeUserOperationContext, type AccessManagementAPI } from "../../auth/access-management.js"
import type { ContentReleaseDatabaseOperations, ContentReleaseExecutionRecord, StoredContentRelease, StoredContentReleaseEntry } from './persistence.js'
import type { CompiledModel } from "aonida/models/schema"
import type { LocalAPI } from '../types.js'
import { OperationError } from "aonida/errors"
import type { JsonValue } from 'aonida/models'
import { campaignPlan, type CampaignEntry } from './campaign-plan.js'
import { publishedScopes } from './release-evidence.js'
import { campaignVersions } from './campaign.js'
import { overlayFields } from '../localization.js'
import { releaseReferenceBlocker, withValidatedReleaseGraph } from './release-graph.js'
import type { ValidatedReleaseScope } from './release-graph.js'

const jobName = 'cms.content-release.execute'
const input = z.object({ releaseId: z.string().uuid(), version: z.number().int().positive(), publisherId: z.string().min(1).optional() })
type JobInput = z.infer<typeof input>

export interface ContentReleaseInput {
  readonly name: string
  readonly description?: string
  readonly entries: readonly StoredContentReleaseEntry[]
}
export interface ContentRelease extends StoredContentRelease { readonly execution?: JobExecution }
export interface ContentReleaseFinding {
  readonly model: string
  readonly documentId: string
  readonly scope: 'shared' | 'localized'
  readonly locale?: string
  readonly field: string
  readonly code: string
  readonly severity: 'blocking' | 'warning' | 'info'
  readonly message: string
}
export interface ContentReleaseAPI {
  campaign: ReturnType<typeof campaignVersions>
  create(input: ContentReleaseInput, actorId: string): Promise<ContentRelease>
  get(id: string): Promise<ContentRelease | null>
  list(input?: ContentReleaseFilters & { readonly pagination?: PaginationInput; readonly actorId?: string }): Promise<Paginated<ContentRelease, PaginationInput>>
  update(id: string, input: ContentReleaseInput & { readonly expectedVersion: number }, actorId: string): Promise<ContentRelease>
  review(id: string, expectedVersion: number, actorId: string): Promise<{ readonly release: ContentRelease; readonly issues: readonly string[]; readonly findings: readonly ContentReleaseFinding[]; readonly ready: boolean }>
  publish(id: string, expectedVersion: number, actorId: string): Promise<ContentRelease>
  retry(id: string, expectedVersion: number, actorId: string): Promise<ContentRelease>
  schedule(id: string, expectedVersion: number, at: Date, timeZone: string, actorId: string): Promise<ContentRelease>
  reschedule(id: string, expectedVersion: number, at: Date, timeZone: string, actorId: string): Promise<ContentRelease>
  cancel(id: string, expectedVersion: number, actorId: string): Promise<ContentRelease>
  archive(id: string, expectedVersion: number, actorId: string): Promise<ContentRelease>
}

export function createContentReleases(options: {
  readonly assertCampaignReviews?: (database: DatabaseTransaction, release: StoredContentRelease, entries: readonly StoredContentReleaseEntry[]) => Promise<void>
  readonly allowsRecord: Parameters<typeof campaignVersions>[0]['allowsRecord']
  readonly locales: (model: CompiledModel) => Promise<readonly string[]>
  readonly canonicalLocaleCode: (input: unknown) => string
  readonly contentOptions?: { readonly pagination?: PaginationConfig; readonly cursorSecret?: string }
  readonly api: LocalAPI
  readonly database: ContentReleaseDatabaseOperations | undefined
  readonly accessManagement: Pick<AccessManagementAPI, 'resolveUser' | 'canUser' | 'operationContext'>
  readonly models: readonly CompiledModel[]
  readonly getJobs: () => JobsAPI
}): { readonly api: ContentReleaseAPI; readonly job: JobDefinition<JobInput, JsonValue> } {
  const store = () => {
    if (!options.database) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not provide durable content releases.')
    return options.database
  }
  const modelFor = (id: string) => {
    const model = options.models.find(item => item.id === id)
    if (!model?.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${id}" does not support publication.`)
    return model
  }
  const authorize = async (actor: string, entry: StoredContentReleaseEntry,
    locked?: NonNullable<Awaited<ReturnType<AccessManagementAPI['resolveUser']>>>) => {
    const user = locked ?? await options.accessManagement.resolveUser(actor)
    const allowed = (permission: string) => user?.status === 'active' && user.permissions.includes(permission)
    const permission = `model.${entry.model.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}:${entry.operation}`
    if (!allowed(permission)) throw new OperationError('INVALID_OPERATION', `The current user does not have ${permission}.`)
    if (entry.operation === 'publish' && !allowed('publication:publish')) throw new OperationError('INVALID_OPERATION', 'The current user does not have publication:publish.')
    if (entry.operation === 'unpublish' && !allowed('publication:unpublish')) throw new OperationError('INVALID_OPERATION', 'The current user does not have publication:unpublish.')
    if (entry.revisionIds?.length && !allowed('revisions:restore'))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Selected revisions require restore access.')
    const checkpoint = checkpointFor(entry)
    if (checkpoint && !user?.superAdmin) {
      const grants = user?.permissions ?? []
      if (!grants.includes('documents:write') || !grants.includes('documents:read') ||
          !grants.includes(`model.${permissionSegment(entry.model)}:${checkpoint.snapshot.releaseOnly ? 'create' : 'update'}`) ||
          (checkpoint.snapshot.source === 'revision' || sharedCheckpointFor(entry)?.snapshot.source === 'revision') && !grants.includes('revisions:read'))
        throw new OperationError('RECORD_ACCESS_DENIED', 'Campaign content is unavailable.')
    }
    if (user?.status !== 'active' || !user.superAdmin && !canManagePublication(modelFor(entry.model), options.models, user.permissions))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Publication access is no longer available.')
  }
  const requireEntry = (entry: StoredContentReleaseEntry) => {
    const model = modelFor(entry.model)
    requireLifecycleAction(model, entry.operation)
    if (entry.revisionIds?.length) requireLifecycleAction(model, 'restore')
  }
  const requirePlanner = async (actorId: string) => {
    if (!await options.accessManagement.canUser(actorId, 'documents:write'))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Planning a release requires content editing access.')
  }
  const assertManager = async (record: StoredContentRelease, actorId: string) => {
    if (!record.entries.length) return requirePlanner(actorId)
    if (record.createdBy !== actorId && !await options.accessManagement.canUser(actorId, 'documents:write')) throw new OperationError('INVALID_OPERATION', 'Only the release owner or an authorized editor can manage this release.')
    for (const entry of record.entries) await authorize(actorId, entry)
  }
  const executions = async (record: StoredContentRelease): Promise<ContentRelease> => {
    const execution = record.executionId ? await options.getJobs().get(record.executionId) : undefined
    return { ...record, ...(execution ? { execution } : {}) }
  }
  const resolveEntries = (entries: readonly StoredContentReleaseEntry[]) => {
    if (!Array.isArray(entries) || entries.length > 100) throw new OperationError('INVALID_OPERATION', 'A release can contain at most 100 content operations.')
    const resolved: StoredContentReleaseEntry[] = []
    const intents = new Map<string, StoredContentReleaseEntry['operation']>()
    const documentVersions = new Map<string, number>()
    const sharedSources = new Set<string>()
    let pairs = 0
    for (const entry of entries) {
      if ('source' in entry || 'checkpoint' in entry || 'sharedCheckpoint' in entry || !['publish', 'unpublish'].includes(entry.operation))
        throw new OperationError('INVALID_OPERATION', 'Unsupported release source or operation.')
      const model = modelFor(entry.model)
      if (entry.revisionIds && !model.lifecycle.revisions) throw new OperationError('INVALID_REVISION', 'This model has no historical revisions.')
      if (!entry.documentId || !Number.isSafeInteger(entry.expectedVersion) || entry.expectedVersion < 1 || !Array.isArray(entry.locales) || new Set(entry.locales).size !== entry.locales.length) throw new OperationError('INVALID_OPERATION', 'Every release entry needs a document, reviewed version, and unique locale selection.')
      const documentKey = `${entry.model}\0${entry.documentId}`
      const version = documentVersions.get(documentKey)
      if (version !== undefined && version !== entry.expectedVersion) throw new OperationError('INVALID_OPERATION', 'All operations for one document must use the same reviewed version.')
      documentVersions.set(documentKey, entry.expectedVersion)
      if (entry.includeShared) {
        if (sharedSources.has(documentKey)) throw new OperationError('INVALID_OPERATION', 'Choose the shared source once for each document.')
        sharedSources.add(documentKey)
      }
      pairs += entry.locales.length || 1
      if (pairs > 500) throw new OperationError('INVALID_OPERATION', 'A release cannot review more than 500 document and locale pairs.')
      if (entry.revisionIds !== undefined && (!Array.isArray(entry.revisionIds) || entry.operation !== 'publish' || entry.revisionIds.length !== (entry.locales.length || 1) || new Set(entry.revisionIds).size !== entry.revisionIds.length || entry.revisionIds.some((id: unknown) => typeof id !== 'string' || !/^rev_[0-9a-hjkmnp-tv-z]{26}$/.test(id)))) {
        throw new OperationError('INVALID_REVISION', 'Choose one valid draft revision for each selected locale when explicitly binding release content.')
      }
      if (model.localization === 'none' && (entry.locales.length !== 0 || entry.includeShared !== true)) throw new OperationError('INVALID_LOCALIZATION', `Model "${entry.model}" is not localized and must publish its document scope.`)
      if (model.localization !== 'none' && !entry.locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Select one or more explicit locales for localized content. Shared fields can be included alongside those locales.')
      // Preserve the positional association with revisionIds while resolving aliases.
      const locales = entry.locales.map(options.canonicalLocaleCode)
      resolved.push({ ...entry, locales })
      for (const locale of locales) {
        const key = `${entry.model}\0${entry.documentId}\0${locale}`
        const existing = intents.get(key)
        if (existing) throw new OperationError('INVALID_OPERATION', existing === entry.operation ? 'A release cannot contain duplicate operations for the same document and locale.' : 'A release cannot publish and unpublish the same document locale.')
        intents.set(key, entry.operation)
      }
      if (!entry.locales.length) {
        const key = `${entry.model}\0${entry.documentId}\0*`
        if (intents.has(key) || [...intents.keys()].some(existing => existing.startsWith(`${entry.model}\0${entry.documentId}\0`))) throw new OperationError('INVALID_OPERATION', 'A release cannot contain duplicate or overlapping document operations.')
        intents.set(key, entry.operation)
      } else if (intents.has(`${entry.model}\0${entry.documentId}\0*`)) {
        throw new OperationError('INVALID_OPERATION', 'A release cannot combine document-wide and locale-specific operations for the same document.')
      }
    }
    return resolved
  }
  const uploads = new Set(options.models.filter(model => model.upload).map(model => model.id))
  const referenceFreeFeatures = new Set(['table', 'taskList', 'media'])
  const projectFields = (fields: CompiledModel['fields'], source: Readonly<Record<string, JsonValue>>, scope: 'document' | 'localized'): Record<string, JsonValue> => {
    const result: Record<string, JsonValue> = {}
    for (const field of fields) {
      const value = source[field.name]
      if (field.type === 'group' && value && typeof value === 'object' && !Array.isArray(value)) {
        const nested = projectFields(field.fields ?? [], value as Record<string, JsonValue>, scope)
        if (Object.keys(nested).length) result[field.name] = nested
      } else if (field.localized === (scope === 'localized') && value !== undefined) result[field.name] = value
    }
    return result
  }
  const projectScope = (model: CompiledModel, source: Readonly<Record<string, JsonValue>>, scope: 'document' | 'localized') => projectFields(model.fields, source, scope)
  const checkpointFor = (entry: StoredContentReleaseEntry) => (entry as Partial<CampaignEntry>).checkpoint
  const sharedCheckpointFor = (entry: StoredContentReleaseEntry) => (entry as Partial<CampaignEntry>).sharedCheckpoint
  const validateFinalGraph = async (database: DatabaseTransaction, entries: readonly StoredContentReleaseEntry[], lock = false) => {
    const integrity = database.integrity
    if (!integrity) return 'incomplete' as const
    const locales = (await database.localization?.read())?.locales.map(item => item.code) ?? []
    if (lock) {
      const locks = new Map<string, { model: string; id: string }>()
      for (const entry of entries) {
        locks.set(`${entry.model}\0${entry.documentId}`, { model: entry.model, id: entry.documentId })
        if (entry.operation !== 'publish') continue
        const model = modelFor(entry.model)
        const [snapshot] = await database.getLifecycleSnapshots({ model: entry.model, ids: [entry.documentId] })
        if (!snapshot?.working && !checkpointFor(entry)?.snapshot.releaseOnly) return 'incomplete' as const
        const revisions = await Promise.all((entry.revisionIds ?? []).map(revisionId => database.getRevision({ model: entry.model, id: entry.documentId, revisionId })))
        const checkpoint = checkpointFor(entry)
        const sources = checkpoint ? [checkpoint.snapshot.values] : [...revisions.flatMap(revision => revision?.snapshot ? [revision.snapshot] : []), snapshot!.working!.data]
        const sharedCheckpoint = sharedCheckpointFor(entry)
        if (sharedCheckpoint && sharedCheckpoint !== checkpoint) sources.push(sharedCheckpoint.snapshot.values)
        for (const source of sources) {
          let analysis: ReturnType<typeof inspectReferences>
          try { analysis = inspectReferences(model, source, uploads, referenceFreeFeatures) }
          catch { return 'incomplete' as const }
          if (analysis.invalid.length || analysis.unsupported.length) return 'incomplete' as const
          for (const reference of analysis.references) locks.set(`${reference.model}\0${reference.id}`, { model: reference.model, id: reference.id })
        }
      }
      for (const target of [...locks.values()].sort((a, b) => `${a.model}\0${a.id}`.localeCompare(`${b.model}\0${b.id}`)))
        await integrity.lock(target, true)
    }
    const snapshots = new Map<string, { model: CompiledModel; snapshot: import('../persistence.js').LifecycleDocumentSnapshot }>()
    let remaining = 2000
    for (const model of options.models) {
      let after: string | undefined
      while (true) {
        const size = Math.min(100, remaining + 1)
        const ids = await integrity.pageIds({ model: model.id, ...(after ? { after } : {}), limit: size })
        if (ids.length > remaining) return 'incomplete' as const
        remaining -= ids.length
        for (const snapshot of await database.getLifecycleSnapshots({ model: model.id, ids })) snapshots.set(`${model.id}\0${snapshot.id}`, { model, snapshot })
        if (ids.length < size) break
        after = ids.at(-1)
        if (!after || remaining <= 0) return 'incomplete' as const
      }
    }
    type Scope = { model: string; id: string; locale: string | null }
    type Projection = Scope & { references: ({ model: string; id: string; path: string; kind: 'relationship' | 'link' | 'media'; weak?: boolean; mediaKind?: 'visual' | 'image' | 'video' } & Scope)[] }
    let complete = true
    const current: Projection[] = []
    const addProjection = (model: CompiledModel, snapshot: import('../persistence.js').LifecycleDocumentSnapshot, locale: string | null,
      data: Readonly<Record<string, JsonValue>> | undefined, targetOnly = false) => {
      if (!data) return
      let analysis: ReturnType<typeof inspectReferences> | undefined
      try { analysis = targetOnly ? undefined : inspectReferences(model, data, uploads, referenceFreeFeatures) }
      catch { complete = false }
      if (analysis && (analysis.invalid.length || analysis.unsupported.length)) { complete = false; return }
      const references = (analysis?.references ?? []).flatMap(reference => {
        const target = options.models.find(item => item.id === reference.model)
        if (!target) return [{ ...reference, locale: null }]
        const targetLocales = target.localization === 'none' ? [null] : locale ? [locale] : locales
        return targetLocales.map(targetLocale => ({ ...reference, model: reference.model, id: reference.id, locale: targetLocale }))
      })
      current.push({ model: model.id, id: snapshot.id, locale, references: references.map(reference => ({ ...reference,
        model: reference.model, id: reference.id, locale: reference.locale })) as Projection['references'] })
    }
    for (const { model, snapshot } of snapshots.values()) {
      if (!model.publishing) {
        if (!snapshot.working) continue
        if (model.localization === 'none') addProjection(model, snapshot, null, {}, true)
        else for (const variant of snapshot.locales) if (variant.working) addProjection(model, snapshot, variant.locale, {}, true)
        continue
      }
      if (!snapshot.published) continue
      if (model.localization === 'none') addProjection(model, snapshot, null, snapshot.published.data)
      else for (const variant of snapshot.locales) if (variant.published) {
        addProjection(model, snapshot, variant.locale, overlayFields(snapshot.published.data, variant.published.data, model.fields))
      }
    }
    if (!complete) return 'incomplete' as const
    const siblings = (entry: StoredContentReleaseEntry) => entries.filter(item =>
      item.model === entry.model && item.documentId === entry.documentId)
    const changes: ({ action: 'publish'; source: Projection } | { action: 'withdraw'; source: Scope })[] = []
    for (const entry of entries) {
      const model = modelFor(entry.model)
      const selected = snapshots.get(`${entry.model}\0${entry.documentId}`)?.snapshot
      if (!selected?.working && !checkpointFor(entry)?.snapshot.releaseOnly) return 'incomplete' as const
      const currentPublishedLocales = (selected?.locales ?? []).filter(item => item.published).map(item => item.locale)
      const rows = siblings(entry)
      const sharedSource = rows.find(item => item.operation === 'publish' && item.includeShared)
        ?? (currentPublishedLocales.length === 0 ? rows.find(item => item.operation === 'publish') : undefined)
      const includeShared = sharedSource !== undefined
      const workingShared = !selected?.working ? {} : includeShared ? projectScope(model, selected.working.data, 'document') : selected.published?.data ?? projectScope(model, selected.working.data, 'document')
      const sharedRevisionId = sharedSource?.revisionIds?.[0]
      const sharedRevision = sharedRevisionId ? await database.getRevision({ model: entry.model, id: entry.documentId, revisionId: sharedRevisionId }) : undefined
      const checkpoint = checkpointFor(entry)
      const sharedCheckpoint = sharedSource && sharedCheckpointFor(sharedSource)
      const shared = sharedCheckpoint?.snapshot.values ?? (checkpoint?.scope === 'document' ? checkpoint.snapshot.values
        : sharedRevision?.snapshot ? projectScope(model, sharedRevision.snapshot, 'document') : workingShared)
      const targetLocales = entry.locales.length ? entry.locales : [undefined]
      for (let index = 0; index < targetLocales.length; index++) {
        const locale = targetLocales[index]
        const scope: Scope = { model: entry.model, id: entry.documentId, locale: locale ?? null }
        if (entry.operation === 'unpublish') { changes.push({ action: 'withdraw', source: scope }); continue }
        const selectedRevisionId = entry.revisionIds?.[index]
        const selectedRevision = selectedRevisionId ? await database.getRevision({ model: entry.model, id: entry.documentId, revisionId: selectedRevisionId }) : undefined
        if (selectedRevisionId && !selectedRevision?.snapshot) return 'incomplete' as const
        let localized: Readonly<Record<string, JsonValue>> = {}
        if (locale) {
          const working = selected?.locales.find(item => item.locale === locale)?.working?.data
          if (!working && !checkpoint?.snapshot.releaseOnly) return 'incomplete' as const
          if (checkpoint?.scope === 'shared') {
            const published = selected?.locales.find(item => item.locale === locale)?.published
            if (!published) return 'incomplete' as const
            localized = published.data
          } else localized = checkpoint?.snapshot.values ?? (selectedRevision?.snapshot ? projectScope(model, selectedRevision.snapshot, 'localized') : working!)
        }
        const values = locale ? overlayFields(shared, localized, model.fields) : shared
        let analysis: ReturnType<typeof inspectReferences>
        try { analysis = inspectReferences(model, values, uploads, referenceFreeFeatures) }
        catch { return 'incomplete' as const }
        if (analysis.invalid.length || analysis.unsupported.length) return 'incomplete' as const
        const references = analysis.references.flatMap(reference => {
          const target = options.models.find(item => item.id === reference.model)
          const targetLocales = !target || target.localization === 'none' ? [null] : locale ? [locale] : locales
          return targetLocales.map(targetLocale => ({ ...reference, model: reference.model, id: reference.id, locale: targetLocale }))
        }) as Projection['references']
        changes.push({ action: 'publish', source: { ...scope, references } })
      }
      if (entry === sharedSource && entry.locales.length) {
        const selectedLocales = new Set(rows.flatMap(row => row.locales))
        for (const variant of selected?.locales ?? []) {
          if (!variant.published || selectedLocales.has(variant.locale)) continue
          const values = overlayFields(shared, variant.published.data, model.fields)
          let analysis: ReturnType<typeof inspectReferences>
          try { analysis = inspectReferences(model, values, uploads, referenceFreeFeatures) }
          catch { return 'incomplete' as const }
          if (analysis.invalid.length || analysis.unsupported.length) return 'incomplete' as const
          const references = analysis.references.flatMap(reference => {
            const target = options.models.find(item => item.id === reference.model)
            const targetLocales = !target || target.localization === 'none' ? [null] : [variant.locale]
            return targetLocales.map(targetLocale => ({ ...reference, model: reference.model, id: reference.id, locale: targetLocale }))
          }) as Projection['references']
          changes.push({ action: 'publish', source: { model: entry.model, id: entry.documentId, locale: variant.locale, references } })
        }
      }
    }
    return releaseReferenceBlocker({ complete: true, sources: current }, changes)
  }
  const validationScopes = (entries: readonly StoredContentReleaseEntry[]): ValidatedReleaseScope[] => {
    const scopes: ValidatedReleaseScope[] = []
    for (const entry of entries) {
      const operation = entry.operation
      const locales: (string | null)[] = entry.locales.length ? [...entry.locales] : [null]
      const checkpoint = checkpointFor(entry)
      const sharedCheckpoint = sharedCheckpointFor(entry)
      const translations = checkpoint ? new Map(entries.flatMap(other => {
        const member = checkpointFor(other)
        return member?.scope === 'locale' && other.model === entry.model && other.documentId === entry.documentId
          ? [[member.locale, member] as const] : []
      })) : undefined
      for (const locale of locales) scopes.push({ model: entry.model, id: entry.documentId, locale, operation,
        ...(translations ? { translations } : {}), ...(checkpoint ? { checkpoint } : {}), ...(sharedCheckpoint ? { sharedCheckpoint } : {}) })
    }
    return scopes
  }
  const lockNewPins = async (database: DatabaseTransaction, entries: readonly Pick<StoredContentReleaseEntry, 'model' | 'documentId' | 'revisionIds'>[]) => {
    const integrity = database.integrity
    const permanentDeletion = integrity?.permanentDeletion
    if (!integrity || !permanentDeletion) return

    const documents = new Map<string, Set<string>>()
    const add = (model: string, id: string) => {
      const ids = documents.get(model) ?? new Set<string>()
      ids.add(id)
      documents.set(model, ids)
    }
    const locked = new Map<string, Set<string>>()
    const lockAndCheck = async () => {
      for (const [model, ids] of documents) {
        const previous = locked.get(model) ?? new Set<string>()
        const current = [...ids].filter(id => !previous.has(id))
        if (!current.length) continue
        if (integrity.lockTargets) await integrity.lockTargets(model, current)
        else for (const id of current) await integrity.lock({ model, id }, false)
        for (const id of current) {
          if (await permanentDeletion.wasDeleted({ model, id })) {
            throw new OperationError('RELATIONSHIP_CONFLICT', 'A release entry uses content that is no longer available.')
          }
          previous.add(id)
        }
        locked.set(model, previous)
      }
    }

    // Lock selected documents before reading revisions so revision pruning
    // and permanent deletion cannot pass a concurrent newly created pin.
    for (const entry of entries) add(entry.model, entry.documentId)
    await lockAndCheck()
    for (const entry of entries) {
      for (const revisionId of entry.revisionIds ?? []) {
        const revision = await database.getRevision({ model: entry.model, id: entry.documentId, revisionId })
        if (!revision) continue // Missing or ineligible revisions are handled during release review.
        const { references } = inspectReferences(modelFor(entry.model), revision.snapshot, uploads, new Set())
        for (const reference of references) {
          if (reference.kind !== 'media') add(reference.model, reference.id)
        }
      }
    }
    await lockAndCheck()
  }
  const review = async (record: StoredContentRelease, actor: string) => {
    if (record.campaignCount) {
      try {
        const context = await options.accessManagement.operationContext(actor, `content-release:${record.id}`)
        return await options.api.transaction(async (tx, database) => {
          const entries = await campaignPlan(database, record, modelFor, false,
            (model, id) => tx.assertRecordAccess({ operation: 'read', model, id, context }))
          for (const entry of entries) {
            requireEntry(entry)
            await authorize(actor, entry)
          }
          await options.assertCampaignReviews?.(database, record, entries)
          const graph = await validateFinalGraph(database, entries)
          return { issues: graph ? ['The campaign reference graph is unavailable.'] : [], findings: [] }
        })
      } catch (error) {
        if (!(error instanceof OperationError) || error.code !== 'CONCURRENCY_CONFLICT') throw error
        return { issues: ['Review the changed campaign sources before publication.'], findings: [] }
      }
    }
    const entries = resolveEntries(record.entries)
    if (!entries.length) return { issues: ['Add a content operation before publication.'], findings: [] }
    const context = await options.accessManagement.operationContext(actor, `content-release:${record.id}`)
    const issues: string[] = []
    const findings: ContentReleaseFinding[] = []
    const sharedRevisionByDocument = new Map(entries.flatMap(entry => {
      const revisionId = entry.includeShared ? entry.revisionIds?.[0] : undefined
      return revisionId ? [[`${entry.model}\0${entry.documentId}`, revisionId] as const] : []
    }))
    const addIssue = (entry: StoredContentReleaseEntry, message: string, details?: Partial<ContentReleaseFinding>) => {
      issues.push(message)
      findings.push({ model: entry.model, documentId: entry.documentId, scope: entry.locales.length ? 'localized' : 'shared',
        ...(entry.locales.length === 1 ? { locale: entry.locales[0] } : {}), field: '', code: 'RELEASE_REVIEW_REQUIRED', severity: 'blocking',
        ...details, message })
    }
    const selectedRevision = async (entry: StoredContentReleaseEntry, revisionId: string) => {
      try { return await options.api.findRevision({ model: entry.model, id: entry.documentId, revisionId, context }) }
      catch (error) {
        if (error instanceof OperationError && error.code === 'RECORD_ACCESS_DENIED') return null
        throw error
      }
    }
    const reviewImpact = async (entry: StoredContentReleaseEntry, input: Parameters<LocalAPI['previewImpact']>[0]) => {
      const { locale } = input
      let impact: Awaited<ReturnType<LocalAPI['previewImpact']>>
      try { impact = await options.api.previewImpact(input) }
      catch (error) {
        if (!(error instanceof OperationError) || error.code !== 'INVALID_LOCALIZATION' || !locale) throw error
        addIssue(entry, 'The selected locale is no longer available for this model.', { locale, code: 'INVALID_LOCALIZATION' })
        return
      }
      if (impact.status !== 'blocked' && impact.status !== 'unavailable') return
      const issues = impact.issues.filter(issue => !['REFERENCE_UNAVAILABLE', 'REFERENCE_NOT_PUBLISHED', 'REFERENCE_UNSUPPORTED'].includes(issue.code))
      if (!issues.length) return
      for (const issue of issues) addIssue(entry, `${entry.model}/${entry.documentId}${locale ? ` (${locale})` : ''}: ${issue.message}`,
        { scope: issue.scope, ...(issue.locale ? { locale: issue.locale } : locale ? { locale } : {}), field: issue.field, code: issue.code, severity: issue.severity })
    }
    for (const entry of entries) {
      await authorize(actor, entry)
      requireEntry(entry)
      const state = (await options.api.getLifecycleMetadata({ model: entry.model, ids: [entry.documentId] }))[0]
      if (!state) { addIssue(entry, `${entry.model}/${entry.documentId} no longer exists.`, { code: 'OPERATION_NOT_FOUND' }); continue }
      if (state.version !== entry.expectedVersion) addIssue(entry, `${entry.model}/${entry.documentId} changed from reviewed version ${entry.expectedVersion} to ${state.version}.`, { code: 'CONCURRENCY_CONFLICT' })
      if (entry.operation === 'publish') {
        if (entry.locales.length) for (const locale of entry.locales) {
          if (!state.locales.some(item => item.locale === locale && item.working)) addIssue(entry, `${entry.model}/${entry.documentId} has no working content for ${locale}.`, { locale, code: 'OPERATION_NOT_FOUND' })
          else {
            const revisionId = entry.revisionIds?.[entry.locales.indexOf(locale)]
            let revisionValid = true
            if (revisionId) {
              const revision = await selectedRevision(entry, revisionId)
              if (!revision?.snapshot || revision.locale !== locale || revision.operation === 'unpublish' || revision.version > entry.expectedVersion) {
                addIssue(entry, `${entry.model}/${entry.documentId} has no eligible draft revision ${revisionId} for ${locale}.`, { locale, code: 'INVALID_REVISION' })
                revisionValid = false
              }
            }
            if (revisionValid) {
              const includeShared = entry.includeShared && entry.locales[0] === locale
              const sharedRevisionId = sharedRevisionByDocument.get(`${entry.model}\0${entry.documentId}`)
              await reviewImpact(entry, { model: entry.model, id: entry.documentId, locale, operation: 'publish', includeShared,
                ...(revisionId ? { revisionId } : {}),
                ...(sharedRevisionId && !includeShared ? { sharedRevisionId } : {}), context })
            }
          }
        }
        else {
          const revisionId = entry.revisionIds?.[0]
          let revisionValid = true
          if (revisionId) {
            const revision = await selectedRevision(entry, revisionId)
            if (!revision?.snapshot || revision.locale !== undefined || revision.operation === 'unpublish' || revision.version > entry.expectedVersion) {
              addIssue(entry, `${entry.model}/${entry.documentId} has no eligible document revision ${revisionId}.`, { scope: 'shared', code: 'INVALID_REVISION' })
              revisionValid = false
            }
          }
          if (revisionValid) {
            await reviewImpact(entry, { model: entry.model, id: entry.documentId, operation: 'publish', includeShared: true,
              ...(revisionId ? { revisionId } : {}), context })
          }
        }
      } else {
        const locales = entry.locales.length ? entry.locales : [undefined]
        for (const locale of locales) {
          await reviewImpact(entry, { model: entry.model, id: entry.documentId, ...(locale ? { locale } : {}), operation: 'unpublish', context })
        }
      }
    }
    const graph = await options.api.transaction((_tx, database) => validateFinalGraph(database, entries))
    if (graph) {
      const entry = entries[0]!
      addIssue(entry, graph === 'missing-target' ? 'The final published release would leave a required reference unavailable.' : 'The final published reference graph could not be verified.',
        { code: graph === 'missing-target' ? 'REFERENCE_UNAVAILABLE' : 'REFERENCE_UNSUPPORTED' })
    }
    return { issues, findings }
  }
  const run = async (id: string, expectedVersion: number, actorId: string, executionId?: string, signal?: AbortSignal): Promise<StoredContentRelease | { readonly outcome: string }> => {
    const record = await store().get(id)
    const recoveringExecution = !!executionId && record?.status === 'executing' && record.executionId === executionId && record.version > expectedVersion
    if (!record || record.version !== expectedVersion && !recoveringExecution) throw new JobError('Release definition changed after review.', { code: 'RELEASE_STALE', retryable: false })
    if (!executionId && record.status !== 'draft') throw new OperationError('INVALID_OPERATION', 'Only a draft release can be published immediately.')
    if (record.status !== 'draft' && record.status !== 'scheduled' && record.status !== 'executing') return { outcome: record.status }
    if (!record.entries.length && !record.campaignCount) throw new OperationError('INVALID_OPERATION', 'An empty release cannot execute.')
    const activeExecutionId = executionId ?? randomUUID()
    const previous = record.history ?? []
    const history: readonly ContentReleaseExecutionRecord[] = previous.some(item => item.id === activeExecutionId)
      ? previous
      : [...previous, { id: activeExecutionId, status: 'running', startedAt: new Date().toISOString() }]
    // Permission and content checks happen before the atomic publication transaction.
    // Persist their terminal outcome too, so scheduled failures are visible in release
    // history even when no document operation was attempted.
    try {
      const reviewResult = await review(record, actorId)
      if (reviewResult.issues.length) throw new JobError(`Release requires review: ${reviewResult.issues.slice(0, 5).join(' ')}`, { code: 'RELEASE_REVIEW_REQUIRED', retryable: false })
    } catch (error) {
      if (record.campaignCount && !executionId) throw error
      const code = error instanceof JobError ? error.options.code ?? 'RELEASE_CONFLICT' : error instanceof OperationError ? error.code : 'RELEASE_FAILED'
      const message = (error instanceof Error ? error.message : 'Release review failed.').slice(0, 1000)
      const completedAt = new Date().toISOString()
      const status = error instanceof JobError ? 'conflict' as const : 'failed' as const
      await store().update({
        id,
        expectedVersion: record.version,
        status,
        history: history.map(item => item.id === activeExecutionId ? { ...item, status, completedAt, error: { code, message } } : item),
        failure: { code, message },
      })
      throw error
    }
    const claimVersion = recoveringExecution ? record.version : expectedVersion
    const claimed = executionId ? await store().claim({ id, expectedVersion: claimVersion, executionId }) : await store().update({ id, expectedVersion, status: 'executing', executionId: activeExecutionId, history })
    if (!claimed) throw new JobError('Release changed before execution could claim it.', { code: 'RELEASE_CONFLICT', retryable: false })
    try {
      const completed = await options.api.transaction(async (tx, database) => {
        const access = database.accessControl
        if (!access) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Release execution requires transactional authorization.')
        const publisher = await options.accessManagement.resolveUser(actorId, {
          getUserAuthorization: user => access.getUserAuthorization(user, 'share'),
        })
        if (publisher?.status !== 'active') throw new OperationError('RECORD_ACCESS_DENIED', 'Publication access is no longer available.')
        const operationContext = await activeUserOperationContext({ resolveUser: async () => publisher }, actorId, `content-release:${activeExecutionId}`)
        const entries = claimed.campaignCount
          ? await campaignPlan(database, claimed, modelFor, true,
            (model, id) => tx.assertRecordAccess({ operation: 'read', model, id, context: operationContext }))
          : resolveEntries(claimed.entries)
        const versions = new Map<string, number>()
        // Keep editor order in storage. Apply the shared source before dependent translations.
        entries.sort((a, b) => Number(b.includeShared) - Number(a.includeShared))
        const parents = new Map(entries.map(entry => [`${entry.model}\0${entry.documentId}`, entry]))
        if (!database.lockDocument) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Release execution requires document locks.')
        if (!claimed.campaignCount) for (const key of [...parents.keys()].sort()) {
          const entry = parents.get(key)!
          await database.lockDocument({ model: entry.model, id: entry.documentId })
        }
        for (const entry of entries) {
          await authorize(actorId, entry, publisher)
          if (checkpointFor(entry)?.snapshot.releaseOnly) continue
          const state = (await tx.getLifecycleMetadata({ model: entry.model, ids: [entry.documentId] }))[0]
          if (!state || state.version !== entry.expectedVersion) throw new JobError(`Content ${entry.model}/${entry.documentId} changed after review.`, { code: 'RELEASE_CONTENT_STALE', retryable: false })
          versions.set(`${entry.model}\0${entry.documentId}`, state.version)
        }
        if (claimed.campaignCount) await options.assertCampaignReviews?.(database, claimed, entries)
        const graph = await validateFinalGraph(database, entries, true)
        if (graph) throw new JobError(graph === 'missing-target' ? 'The final published release has an unavailable required reference.' : 'The final published reference graph could not be verified.',
          { code: graph === 'missing-target' ? 'RELEASE_REFERENCE_UNAVAILABLE' : 'RELEASE_REFERENCE_UNSUPPORTED', retryable: false })
        const before = await publishedScopes(database, entries)
        const creationChecks: ((database: DatabaseTransaction) => Promise<void>)[] = []
        const context = withValidatedReleaseGraph(operationContext, database, validationScopes(entries).map(scope =>
          scope.checkpoint?.snapshot.releaseOnly ? { ...scope, creationChecks } : scope))
        // Materialize all reserved identities before validating any published edge.
        for (const entry of entries) {
          const checkpoint = checkpointFor(entry)
          if (!checkpoint?.snapshot.releaseOnly) continue
          signal?.throwIfAborted()
          const { model, documentId: id } = entry
          const key = model + '\0' + id
          const expectedVersion = versions.get(key)
          const locale = entry.locales[0]
          const data = checkpoint.snapshot.values
          const created = expectedVersion === undefined
            ? await tx.create({ model, id, context, ...(locale ? { locale } : {}),
              data: locale ? overlayFields(sharedCheckpointFor(entry)!.snapshot.values, data, modelFor(model).fields) : data })
            : await tx.createLocale({ model, id, context, locale: locale!, data, expectedVersion })
          if (!created.version) throw new OperationError('CONCURRENCY_CONFLICT', 'Campaign creation failed.')
          versions.set(key, created.version)
        }
        for (const check of creationChecks) await check(database)
        for (const entry of entries) {
          signal?.throwIfAborted()
          const locales = entry.locales.length ? entry.locales : [undefined]
          for (let index = 0; index < locales.length; index++) {
            const locale = locales[index]
            const version = versions.get(`${entry.model}\0${entry.documentId}`)!
            await tx.assertRecordAccess({ operation: 'read', model: entry.model, id: entry.documentId, ...(locale ? { locale } : {}),
              stage: entry.operation === 'publish' ? 'draft' : 'published', context })
            if (entry.operation === 'publish') {
              const revisionId = entry.revisionIds?.[index]
              const restored = revisionId ? await tx.restoreRevision({ model: entry.model, id: entry.documentId, revisionId, expectedVersion: version,
                ...(locale ? { locale, ...(index === 0 && entry.includeShared ? { includeShared: true } : {}) } : {}), context }) : undefined
              const publishVersion = restored?.version ?? version
              const published = await tx.publish({ model: entry.model, id: entry.documentId, expectedVersion: publishVersion, ...(locale ? { locale } : {}), includeShared: index === 0 && entry.includeShared, context })
              if (published.version !== undefined) versions.set(`${entry.model}\0${entry.documentId}`, published.version)
            } else {
              await tx.unpublish({ model: entry.model, id: entry.documentId, expectedVersion: version, ...(locale ? { locale } : {}), context })
              const next = (await tx.getLifecycleMetadata({ model: entry.model, ids: [entry.documentId] }))[0]
              if (next?.version !== undefined) versions.set(`${entry.model}\0${entry.documentId}`, next.version)
            }
          }
        }
        // Validate persisted projections after lifecycle hooks and before committing the claim.
        if (await validateFinalGraph(database, [])) throw new JobError('The written release graph is invalid.',
          { code: 'RELEASE_REFERENCE_UNAVAILABLE', retryable: false })
        if (!database.contentReleases) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot coordinate content release state with publication transactions.')
        const completedAt = new Date().toISOString()
        const after = await publishedScopes(database, entries)
        const scopes = [...before].map(([key, { identity, ...scope }]) => ({ ...scope, before: identity, after: after.get(key)!.identity }))
        const completedHistory = (claimed.history ?? history).map(item => item.id === activeExecutionId ? { ...item, status: 'succeeded' as const, completedAt, scopes } : item)
        const saved = await database.contentReleases.update({ id, expectedVersion: claimed.version, status: 'completed', history: completedHistory, result: { outcome: 'published', entries: entries.length } })
        if (!saved) throw new JobError('Release definition changed while publication was being committed.', { code: 'RELEASE_CONFLICT', retryable: false })
        return saved
      })
      return completed
    } catch (error) {
      // A replacement worker or a cancellation may already own a newer version.
      const completedAt = new Date().toISOString()
      const code = error instanceof JobError ? error.options.code ?? 'RELEASE_CONFLICT' : 'RELEASE_FAILED'
      const message = (error instanceof Error ? error.message : 'Release failed.').slice(0, 1000)
      const failedHistory = (claimed.history ?? history).map(item => item.id === activeExecutionId ? { ...item, status: error instanceof JobError ? 'conflict' as const : 'failed' as const, completedAt, error: { code, message } } : item)
      await store().update({ id, expectedVersion: claimed.version, status: error instanceof JobError ? 'conflict' : 'failed', history: failedHistory, failure: { code, message } })
      throw error
    }
  }
  // Keep the worker's terminal job codes while reporting interactive conflicts without internal review details.
  const publishReviewed = async (id: string, version: number, actorId: string) => {
    try {
      const result = await run(id, version, actorId)
      if (!('id' in result)) throw new OperationError('INVALID_OPERATION', `Release is already ${result.outcome}.`)
      return executions(result)
    } catch (error) {
      if (error instanceof JobError && ['RELEASE_STALE', 'RELEASE_CONFLICT', 'RELEASE_CONTENT_STALE', 'RELEASE_REVIEW_REQUIRED'].includes(error.options.code ?? '')) {
        throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the release and review its contents before publishing.')
      }
      throw error
    }
  }
  const job = Job<JobInput, JsonValue>({ name: jobName, input, run: async ({ input: data, ctx: { executionId, signal } }) => {
    const record = await store().get(data.releaseId)
    if (!record) return { outcome: 'missing' }
    if (record.executionId !== executionId) return { outcome: 'superseded' }
    // A worker can lose its lease after committing the release but before acknowledging the job.
    if (record.status === 'completed' && record.history?.some(item => item.id === executionId && item.status === 'succeeded'))
      return record.result ?? { outcome: 'completed' }
    // Jobs queued before publisher binding ran as the release creator.
    const result = await run(data.releaseId, data.version, data.publisherId ?? record.createdBy, executionId, signal)
    return ('id' in result ? result.result ?? { outcome: result.status } : { outcome: result.outcome }) as JsonValue
  } })
  const persistSchedule = async (record: StoredContentRelease, expectedVersion: number, at: Date, timeZone: string, publisherId: string) => options.api.transaction(async (_transaction, database) => {
    if (!database.jobs || !database.contentReleases) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot atomically schedule content releases with native jobs.')
    const generation = expectedVersion + 1
    const executionId = randomUUID()
    const scheduledInput = input.parse({ releaseId: record.id, version: generation, publisherId })
    await database.jobs.enqueue({ id: executionId, name: jobName, input: scheduledInput as JsonValue, scheduledAt: at.toISOString(),
      maxAttempts: job.maxAttempts ?? 3, idempotencyKey: `content-release:${record.id}:${generation}`, actorType: 'system' })
    const updated = await database.contentReleases.update({ id: record.id, expectedVersion, status: 'scheduled', scheduledAt: at.toISOString(), timeZone, executionId })
    if (!updated) throw new OperationError('CONCURRENCY_CONFLICT', 'The release changed before its schedule was saved.')
    return { updated, executionId }
  })
  const api: ContentReleaseAPI = {
    campaign: campaignVersions({ ...options, lockNewPins, canManagePublication, permissionSegment }),
    async create(inputData, actorId) {
      const entries = resolveEntries(inputData.entries)
      if (!entries.length) await requirePlanner(actorId)
      if (!inputData.name.trim() || inputData.name.trim().length > 160 || (inputData.description?.length ?? 0) > 2000) throw new OperationError('INVALID_OPERATION', 'Release name and description exceed their allowed lengths.')
      for (const entry of entries) await authorize(actorId, entry)
      entries.forEach(requireEntry)
      const created = await options.api.transaction(async (_transaction, database) => {
        if (!database.contentReleases) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not provide transactional content releases.')
        await lockNewPins(database, entries)
        return database.contentReleases.create({ id: randomUUID(), name: inputData.name.trim(),
          ...(inputData.description ? { description: inputData.description.trim() } : {}), status: 'draft', entries, createdBy: actorId })
      })
      return executions(created)
    },
    async get(id) { const result = await store().get(id); return result ? executions(result) : null },
    async list({ pagination, actorId, ...filters } = {}) {
      const window = { plan: normalizePagination(pagination, options.contentOptions?.pagination, 100),
        secret: options.contentOptions?.cursorSecret, binding: { operation: 'content-releases', actorId, filters } }
      const page = await store().list({ ...filters, window })
      return { results: await Promise.all(page.results.map(executions)), pagination: page.pagination }
    },
    async update(id, inputData, actorId) {
      const entries = resolveEntries(inputData.entries)
      if (!entries.length) await requirePlanner(actorId)
      for (const entry of entries) await authorize(actorId, entry)
      entries.forEach(requireEntry)
      const current = await store().get(id)
      if (!current || !['draft','failed','conflict'].includes(current.status)) throw new OperationError('INVALID_OPERATION', 'Only draft releases or releases requiring review can be edited.')
      if (current.campaignCount && entries.length) throw new OperationError('INVALID_OPERATION', 'Campaign versions cannot be replaced with working entries.')
      await assertManager(current, actorId)
      const updated = await options.api.transaction(async (_transaction, database) => {
        await lockNewPins(database, entries)
        if (!database.contentReleases) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not provide transactional content releases.')
        return database.contentReleases.update({ id, expectedVersion: inputData.expectedVersion, name: inputData.name.trim(),
          description: inputData.description ?? null, entries, status: 'draft', failure: null })
      })
      if (!updated) throw new OperationError('CONCURRENCY_CONFLICT', 'The release changed. Reload it before saving.')
      return executions(updated)
    },
    async review(id, expectedVersion, actorId) {
      const record = await store().get(id)
      if (!record || record.version !== expectedVersion || record.status !== 'draft') throw new OperationError('CONCURRENCY_CONFLICT', 'The release changed or is not in draft.')
      await assertManager(record, actorId)
      const result = await review(record, actorId)
      return { release: await executions(record), ...result, ready: result.issues.length === 0 }
    },
    async publish(id, expectedVersion, actorId) {
      const current = await store().get(id)
      if (current) await assertManager(current, actorId)
      current?.entries.forEach(requireEntry)
      return publishReviewed(id, expectedVersion, actorId)
    },
    async retry(id, expectedVersion, actorId) {
      const current = await store().get(id)
      if (!current || current.version !== expectedVersion || current.status !== 'failed') throw new OperationError('CONCURRENCY_CONFLICT', 'Only the current failed release can be retried.')
      await assertManager(current, actorId)
      current.entries.forEach(requireEntry)
      const reset = await store().update({ id, expectedVersion, status: 'draft', failure: null })
      if (!reset) throw new OperationError('CONCURRENCY_CONFLICT', 'The release changed before retry.')
      return publishReviewed(id, reset.version, actorId)
    },
    async schedule(id, expectedVersion, at, timeZone, actorId) {
      if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) throw new OperationError('INVALID_OPERATION', 'Scheduled release time must be in the future.')
      try { new Intl.DateTimeFormat('en', { timeZone }) } catch { throw new OperationError('INVALID_OPERATION', `Unknown time zone "${timeZone}".`) }
      const record = await store().get(id)
      if (!record || record.version !== expectedVersion || record.status !== 'draft') throw new OperationError('CONCURRENCY_CONFLICT', 'Only the current draft release can be scheduled.')
      await assertManager(record, actorId)
      const reviewResult = await review(record, actorId)
      if (reviewResult.issues.length) throw new OperationError('INVALID_OPERATION', `Release requires review: ${reviewResult.issues.slice(0, 5).join(' ')}`)
      const { updated } = await persistSchedule(record, expectedVersion, at, timeZone, actorId)
      return executions(updated)
    },
    async reschedule(id, expectedVersion, at, timeZone, actorId) {
      if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) throw new OperationError('INVALID_OPERATION', 'Scheduled release time must be in the future.')
      try { new Intl.DateTimeFormat('en', { timeZone }) } catch { throw new OperationError('INVALID_OPERATION', `Unknown time zone "${timeZone}".`) }
      const record = await store().get(id)
      if (!record || record.version !== expectedVersion || record.status !== 'scheduled') throw new OperationError('CONCURRENCY_CONFLICT', 'Only the current scheduled release can be rescheduled.')
      await assertManager(record, actorId)
      const reviewResult = await review(record, actorId)
      if (reviewResult.issues.length) throw new OperationError('INVALID_OPERATION', `Release requires review: ${reviewResult.issues.slice(0, 5).join(' ')}`)
      const { updated } = await persistSchedule(record, expectedVersion, at, timeZone, actorId)
      if (record.executionId) await options.getJobs().cancel(record.executionId)
      return executions(updated)
    },
    async cancel(id, expectedVersion, actorId) {
      const record = await store().get(id)
      if (!record || record.version !== expectedVersion || !['scheduled', 'executing'].includes(record.status)) throw new OperationError('CONCURRENCY_CONFLICT', 'Only the current scheduled or executing release can be cancelled.')
      await assertManager(record, actorId)
      if (record.executionId) await options.getJobs().cancel(record.executionId)
      const current = await store().get(id)
      if (!current || current.executionId !== record.executionId || !['scheduled', 'executing'].includes(current.status)) throw new OperationError('CONCURRENCY_CONFLICT', 'Release execution completed before cancellation took effect.')
      const history = (current.history ?? []).map(item => item.id === current.executionId && item.status === 'running' ? { ...item, status: 'cancelled' as const, completedAt: new Date().toISOString() } : item)
      const updated = await store().update({ id, expectedVersion: current.version, status: 'cancelled', scheduledAt: null, timeZone: null, history })
      if (!updated) throw new OperationError('CONCURRENCY_CONFLICT', 'The release changed while it was being cancelled.')
      return executions(updated)
    },
    async archive(id, expectedVersion, actorId) {
      const record = await store().get(id)
      if (!record || record.version !== expectedVersion || !['completed', 'failed', 'conflict', 'cancelled'].includes(record.status)) throw new OperationError('INVALID_OPERATION', 'Only a finished release can be archived.')
      await assertManager(record, actorId)
      const updated = await store().update({ id, expectedVersion, status: 'archived' })
      if (!updated) throw new OperationError('CONCURRENCY_CONFLICT', 'The release changed before it could be archived.')
      return executions(updated)
    },
  }
  return { api, job }
}

import { createHash, randomUUID } from 'node:crypto'
import { OperationError } from 'aonida/errors'
import { createDocumentId, isDocumentId } from 'aonida/models/identity'
import type { CompiledField, CompiledModel } from 'aonida/models/schema'
import type { AccessManagementAPI } from '../../auth/access-management.js'
import { assertInputScope, splitAndValidateDocument } from '../validation.js'
import { inspectReferences } from '../references.js'
import type { LocalAPI } from '../types.js'
import type { CampaignMember, CampaignStore } from './persistence.js'

type Values = CampaignMember['snapshot']['values']
type Source = { kind: 'new' | 'published' | 'draft' } | { kind: 'revision'; revisionId: string }
  | { kind: 'checkpoint'; releaseId: string; memberId: string; version: number }
export type CampaignCommand =
  | { action: 'add'; expectedVersion: number; model: string; documentId?: string; scope: CampaignMember['scope']; locale?: string; from?: Source }
  | { action: 'read'; memberId: string; version?: number }
  | { action: 'history'; memberId: string; before?: number }
  | { action: 'patch'; memberId: string; expectedMemberVersion: number; patch: Values; intent?: 'publish' | 'withdraw' }
  | { action: 'discard'; memberId: string; expectedMemberVersion: number; expectedVersion: number }

export interface CampaignResult {
  readonly releaseVersion: number
  readonly member?: CampaignMember
  readonly baseChanged?: boolean
  readonly history?: Awaited<ReturnType<CampaignStore['history']>>
}

function denied(): never {
  throw new OperationError('RECORD_ACCESS_DENIED', 'Campaign content is unavailable.')
}

function supported(field: CompiledField): boolean {
  return !field.encrypted && !field.sensitive && !field.resolveOptions && !field.optionsFrom && !field.validate &&
    !field.initialize && !field.requiredWhen && !field.identifierFrom && !field.dependsOn &&
    !field.readOnly && !field.immutable && !field.writeOperations && !field.filter && !field.opaqueReferences &&
    !field.blocks && !field.rendererModule && !field.expression && !field.nativeUserDirectory &&
    (!field.fields || field.fields.every(supported))
}

export function campaignDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function campaignVersions(options: {
  api: LocalAPI
  canManagePublication: typeof import('../../auth/field-access.js').canManagePublication
  permissionSegment: typeof import('../../auth/field-access.js').permissionSegment
  allowsRecord: (input: Parameters<typeof import('../../auth/record-access.js').recordAccessContext>[0], model: CompiledModel, values: Values) => boolean
  lockNewPins(database: import('aonida/database').DatabaseTransaction, entries: readonly { model: string; documentId: string }[]): Promise<void>
  models: readonly CompiledModel[]
  canonicalLocaleCode(input: unknown): string
  locales(model: CompiledModel): Promise<readonly string[]>
  accessManagement: Pick<AccessManagementAPI, 'resolveUser' | 'operationContext'>
}) {
  return async (releaseId: string, command: CampaignCommand, actorId: string): Promise<CampaignResult> => {
    const user = await options.accessManagement.resolveUser(actorId)
    if (user?.status !== 'active') denied()
    const context = await options.accessManagement.operationContext(actorId, `campaign:${releaseId}`)
    const authorize = async (target: Pick<CampaignMember, 'model' | 'locale' | 'scope'>, fresh: boolean) => {
      const model = options.models.find(item => item.id === target.model)
      if (!model?.publishing || model.system || model.encrypted || model.encryptedPaths?.length ||
          model.validate || model.upload || model.hierarchy || !model.fields.every(supported) || fresh && model.singleton) denied()
      if (!user.superAdmin && (!user.permissions.includes('documents:write') ||
          !user.permissions.includes(`model.${options.permissionSegment(model.id)}:${fresh ? 'create' : 'update'}`) ||
          !options.canManagePublication(model, options.models, user.permissions))) denied()
      if ((model.localization === 'none') !== (target.scope === 'document') ||
          (target.scope === 'locale') !== Boolean(target.locale) ||
          target.locale && !(await options.locales(model)).includes(target.locale)) denied()
      return model
    }

    return options.api.transaction(async (tx, db) => {
      const releases = db.contentReleases
      const store = releases?.campaign
      if (!releases || !store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Campaign storage is unavailable.')
      const release = await releases.get(releaseId)
      if (!release || release.status !== 'draft' || release.entries.length ||
          release.createdBy !== actorId && !user.superAdmin && !user.permissions.includes('documents:write')) denied()
      const current = command.action === 'add' ? undefined :
        await store.read(releaseId, command.memberId, command.action === 'read' ? command.version : undefined) ?? denied()
      const from = command.action === 'add' ? command.from ?? { kind: 'published' as const } : undefined
      const sourceRelease = from?.kind === 'checkpoint' && from.releaseId !== releaseId ? await releases.get(from.releaseId) : undefined
      if (from?.kind === 'checkpoint' && from.releaseId !== releaseId && (!sourceRelease ||
          sourceRelease.createdBy !== actorId && !user.superAdmin && !user.permissions.includes('documents:write'))) denied()
      const copy = from?.kind === 'checkpoint' ? await store.read(from.releaseId, from.memberId, from.version) ?? denied() : undefined
      const origin = (current ?? copy)?.snapshot
      const fresh = from?.kind === 'new' || origin?.source === 'new' || origin?.releaseOnly === true
      const target = command.action === 'add' ? { model: command.model, scope: command.scope,
        locale: command.locale === undefined ? '' : options.canonicalLocaleCode(command.locale) } : current!
      const model = await authorize(target, fresh)
      const schemaVersion = campaignDigest(model.fields)
      if (copy && (copy.model !== target.model || copy.scope !== target.scope || copy.locale !== target.locale ||
          copy.snapshot.schemaVersion !== schemaVersion)) denied()
      const documentId = command.action === 'add' ? command.documentId ?? copy?.documentId ??
        (fresh ? createDocumentId(model.idPrefix) : denied()) : current!.documentId
      if (!isDocumentId(documentId) || copy && copy.documentId !== documentId ||
          from?.kind === 'new' && command.action === 'add' && command.documentId &&
          !await store.hasDocument(releaseId, model.id, documentId)) denied()
      if (command.action === 'add') {
        if (!db.integrity?.permanentDeletion) denied()
        const identity = { model: model.id, id: documentId }
        await db.integrity.lock(identity, false)
        if (await db.integrity.permanentDeletion.wasDeleted(identity)) denied()
      }
      const key = { model: model.id, id: documentId, context }
      const scoped = (data: Values) => {
        const fields = Object.fromEntries(model.fields.filter(field => Object.hasOwn(data, field.name)).map(field => [field.name, data[field.name]]))
        const split = splitAndValidateDocument(model.fields, fields, { complete: false, defaults: false, allowGenerated: true })
        return target.scope === 'locale' ? split.locale : split.document
      }
      const load = async (stage: 'draft' | 'published') => {
        if (target.scope === 'document') {
          const doc = await tx.findById({ ...key, stage })
          return doc && { values: scoped(doc), version: doc.version ?? 0 }
        }
        const workspace = await tx.getLocalization({ ...key, stage })
        const data = target.scope === 'shared' ? workspace?.shared : workspace?.locales.find(item => item.locale === target.locale)?.values
        return data && { values: scoped(data), version: workspace?.version ?? 0 }
      }
      const published = await load('published')
      const lifecycle = published || target.scope === 'locale' ? (await db.getLifecycleSnapshots({ model: model.id, ids: [documentId] }))[0] : undefined
      const projection = target.scope === 'locale'
        ? lifecycle?.locales.find(item => item.locale === target.locale)?.published
        : lifecycle?.published
      if (published && !projection) denied()
      // Ordinary drafts advance the parent version without changing the published scope.
      const baseVersion = current?.snapshot.baseVersion ?? projection?.version
      const base = published ? campaignDigest([projection?.publishedAt, baseVersion, published.values]) : null
      const sharedBase = target.scope === 'locale' && lifecycle?.published
        ? campaignDigest(lifecycle.published.data) : null
      const changed = (snapshot: CampaignMember['snapshot']) => snapshot.base !== base ||
        target.scope === 'locale' && snapshot.sharedBase !== sharedBase
      if (fresh ? published || await load('draft') : !published && !await load('draft')) denied()
      function checkRecord(operation: 'read' | 'create' | 'update', document: Values, data?: Values) {
        if (!options.allowsRecord({
          operation, model: model.id, context, locale: target.locale || undefined, stage: 'draft',
          document: operation === 'create' ? undefined : document, data,
        }, model, document)) denied()
      }
      if (origin) {
        if (origin.schemaVersion !== schemaVersion) denied()
        checkRecord('read', origin.values)
        if (origin.source === 'draft' && !await load('draft')) denied()
        if (origin.source === 'revision') {
          if (!user.superAdmin && !user.permissions.includes('revisions:read')) denied()
          const source = origin.sourceId ? await tx.findRevision({ ...key, revisionId: origin.sourceId }) : undefined
          if (!source?.snapshot || source.unavailablePaths?.length || source.operation === 'unpublish') denied()
        }
        if (origin.source === 'checkpoint') {
          if (!origin.sourceReleaseId || !origin.sourceId) denied()
          const parent = await releases.get(origin.sourceReleaseId)
          if (!parent || parent.createdBy !== actorId && !user.superAdmin && !user.permissions.includes('documents:write') ||
              !await store.read(origin.sourceReleaseId, origin.sourceId, origin.sourceVersion)) denied()
        }
        if (command.action !== 'history' && command.action !== 'read')
          checkRecord(fresh ? 'create' : 'update', origin.values, origin.values)
      }
      if (command.action === 'history') return { releaseVersion: release.version, history: await store.history(releaseId, command.memberId, command.before) }
      if (command.action === 'read') return { releaseVersion: release.version, member: current!, baseChanged: changed(current!.snapshot) }
      if (command.action !== 'add' && command.expectedMemberVersion !== current!.version)
        throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the campaign version before saving.')
      if (command.action === 'discard') {
        const releaseVersion = await store.save({ ...current!, version: current!.version + 1 }, 'discard', command.expectedVersion)
        return { releaseVersion }
      }
      let values: Values = current?.snapshot.values ?? copy?.snapshot.values ?? {}
      let sourceVersion = copy?.version ?? 0
      if (from?.kind === 'draft' || from?.kind === 'published') {
        const selected = (from.kind === 'draft' ? await load('draft') : published) ?? denied()
        values = selected.values
        sourceVersion = selected.version
      } else if (from?.kind === 'revision') {
        if (!user.superAdmin && !user.permissions.includes('revisions:read')) denied()
        const revision = await tx.findRevision({ ...key, revisionId: from.revisionId })
        if (!revision?.snapshot || revision.unavailablePaths?.length || revision.operation === 'unpublish' ||
            target.scope !== 'shared' && (revision.locale ?? '') !== target.locale) denied()
        values = scoped(revision.snapshot)
        sourceVersion = revision.version
      }
      if (command.action === 'patch') {
        assertInputScope(model.fields, command.patch, target.scope === 'locale' ? 'localized' : 'document')
        values = scoped({ ...values, ...command.patch })
      }
      checkRecord('read', values)
      checkRecord(fresh ? 'create' : 'update', values, values)
      if (Buffer.byteLength(JSON.stringify(values)) > 262144) throw new OperationError('INVALID_OPERATION', 'Campaign content exceeds 256 KiB.')
      const uploads = new Set(options.models.filter(item => item.upload).map(item => item.id))
      const analysis = inspectReferences(model, values, uploads, new Set())
      if (analysis.invalid.length || analysis.unsupported.length) denied()
      await options.lockNewPins(db, analysis.references.filter(reference => reference.kind !== 'media')
        .map(reference => ({ model: reference.model, documentId: reference.id })))
      const assets = new Map(analysis.references.filter(ref => ref.kind === 'media').map(ref => [ref.model + '\0' + ref.id, ref]))
      if (assets.size > 100) denied()
      const mediaSources = []
      for (const key of [...assets.keys()].sort()) {
        const { model, id } = assets.get(key)!
        await tx.assertRecordAccess({ operation: 'read', model, id, context })
        const object = await db.media?.findObject({ model, id })
        const sourceVersion = object?.file?.inspection?.sourceVersion
        if (!sourceVersion || object?.state !== 'ready' || object.archived) denied()
        const previous = origin?.mediaSources?.find(asset => asset.model === model && asset.id === id)
        if (previous && previous.sourceVersion !== sourceVersion) denied()
        mediaSources.push({ model, id, sourceVersion })
      }
      const member: CampaignMember = {
        id: current?.id ?? randomUUID(), releaseId, model: model.id, documentId, scope: target.scope, locale: target.locale,
        author: actorId, version: (current?.version ?? 0) + 1,
        snapshot: {
          ...(current?.snapshot ?? { source: from!.kind, sourceVersion, base, schemaVersion, ...(baseVersion !== undefined ? { baseVersion } : {}),
            ...(target.scope === 'locale' ? { sharedBase } : {}),
            ...(fresh ? { releaseOnly: true } : {}),
            ...(copy ? { sourceId: copy.id, ...(from?.kind === 'checkpoint' ? { sourceReleaseId: from.releaseId } : {}) } : from?.kind === 'revision' ? { sourceId: from.revisionId } : {}) }),
          intent: command.action === 'patch' ? command.intent ?? current!.snapshot.intent : 'publish',
          values, references: analysis.references, mediaSources,
        },
      }
      const releaseVersion = await store.save(member, command.action === 'add' ? 'add' : 'edit',
        command.action === 'add' ? command.expectedVersion : undefined)
      return { releaseVersion, member, baseChanged: changed(member.snapshot) }
    })
  }
}

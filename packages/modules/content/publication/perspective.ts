import { predicateFields } from 'aonida/models/predicate-input'
import { OperationError } from 'aonida/errors'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import type { CompiledField, CompiledModel } from 'aonida/models/schema'
import type { DatabaseOperations } from 'aonida/database'
import type { ReleaseRow } from 'aonida/database/postgres/document-source'
import { canManagePublication, permissionSegment } from '../../auth/field-access.js'
import { canonicalLocaleCode, effectiveModelLocales, localeChains } from '../../localization/localization.js'
import type { FindInput, OperationContext, Where } from '../types.js'

function unavailable(): never {
  throw new OperationError('RECORD_ACCESS_DENIED', 'This release perspective is unavailable. Check access and review the current release.')
}

function unsafe(fields: readonly CompiledField[]): boolean {
  return fields.some(field => field.encrypted || field.sensitive || field.type === 'polymorphicRelationship' || field.type === 'computed' || field.type === 'generated' ||
    unsafe(field.fields ?? []) || field.blocks?.some(block => unsafe(block.fields)))
}

export function previewAccess(model: CompiledModel, models: readonly CompiledModel[], context?: OperationContext) {
  const auth = context?.authorization
  if (auth && (auth.locales && auth.locales !== '*' || auth.models && auth.models !== '*')) unavailable()
  if (context?.actor?.type !== 'user' || !context.actor.id || !auth || model.access || unsafe(model.fields) ||
    !auth.superAdmin && (!auth.permissions.includes('documents:write') || !canManagePublication(model, models, auth.permissions))) unavailable()
  const inspectTargets = (fields: readonly CompiledField[]) => {
    for (const field of fields) {
      for (const id of field.relationTo ? [field.relationTo] : field.targets ?? []) {
        const target = models.find(candidate => candidate.id === id)
        if (!target || target.access?.read !== undefined || !auth.superAdmin &&
            !auth.permissions.includes('model.' + permissionSegment(id) + ':read')) unavailable()
      }
      if (field.fields) inspectTargets(field.fields)
      for (const block of field.blocks ?? []) inspectTargets(block.fields)
    }
  }
  inspectTargets(model.fields)
  return auth
}

function hasStatus(model: CompiledModel, where?: Where): boolean {
  return !!where && [...predicateFields(where, model.fields.some(field => field.name === 'not'))].some(([key]) => key.startsWith('$'))
}

const releaseIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export async function previewPlan(db: DatabaseOperations, models: readonly CompiledModel[], input: FindInput, model: CompiledModel) {
  const perspective = input.perspective!
  const layered = perspective?.layers !== undefined
  if (!perspective || Object.keys(perspective).some(key => !(layered
    ? ['layers', 'depth', 'fallback'] : ['release', 'version', 'depth', 'fallback']).includes(key)) ||
    perspective.fallback !== undefined && typeof perspective.fallback !== 'boolean' ||
    !Number.isInteger(perspective.depth ?? 0) || (perspective.depth ?? 0) < 0 || (perspective.depth ?? 0) > 3 ||
    input.search !== undefined || input.stage === 'draft' || input.publication || input.translation || input.allLocales ||
    hasStatus(model, input.where) || !model.publishing)
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Unsupported release perspective query.')
  const layers = layered ? perspective.layers : [{ release: perspective.release, version: perspective.version }]
  if (!Array.isArray(layers) || !layers.length || layers.length > 4 || layers.some(layer =>
    !layer || typeof layer !== 'object' || Object.keys(layer).some(key => !['release', 'version'].includes(key)) ||
    typeof layer.release !== 'string' || !releaseIdPattern.test(layer.release) ||
    (layered || layer.version !== undefined) && (!Number.isSafeInteger(layer.version) || layer.version! < 1)) ||
    new Set(layers.map(layer => layer.release.toLowerCase())).size !== layers.length)
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Unsupported release perspective layers.')
  const auth = previewAccess(model, models, input.context)
  if (!auth.superAdmin && (!auth.permissions.includes('publication:publish') ||
    !auth.permissions.includes('model.' + permissionSegment(model.id) + ':publish'))) unavailable()
  const byModel = new Map<string, ReleaseRow[]>()
  const effective = new Map<string, Set<string>>()
  const versions: number[] = []
  let scopes = 0
  let fallback: Awaited<ReturnType<NonNullable<DatabaseOperations['localization']>['read']>> | undefined
  for (const layer of layers) {
    const release = await db.previewManifest?.(layer.release)
    if (!release || !['draft','scheduled'].includes(release.status) || !release.entries.length || release.entries.length > 100 ||
      layer.version !== undefined && layer.version !== release.version) unavailable()
    const plan = await readPerspectiveLayer(db, models, input, auth, release, layered, 500 - scopes)
    scopes += plan.scopes
    versions.push(release.version)
    fallback ??= plan.state
    for (const [id, rows] of plan.byModel) {
      const current = byModel.get(id) ?? []
      const occupied = effective.get(id) ?? new Set<string>()
      for (const row of rows) {
        const key = JSON.stringify([row.id, row.locale])
        const sharedKey = JSON.stringify([row.id])
        const shared = row.shared && !occupied.has(sharedKey)
        if (shared) occupied.add(sharedKey)
        if (occupied.has(key)) {
          if (shared && row.locale !== null) current.push({ ...row, sharedOnly: true })
          continue
        }
        occupied.add(key)
        current.push({ ...row, shared })
      }
      byModel.set(id, current)
      effective.set(id, occupied)
    }
  }
  const chains = perspective.fallback && fallback ? localeChains(fallback.locales) : undefined
  return { byModel, version: layered ? versions : versions[0]!, chain(target: CompiledModel, code: string | undefined) {
    if (!chains || !fallback || !code) return []
    const allowed = effectiveModelLocales(target, fallback)
    return (chains.get(code) ?? []).filter(item => allowed.includes(item))
  } }
}

async function readPerspectiveLayer(db: DatabaseOperations, models: readonly CompiledModel[], input: FindInput,
  auth: ReturnType<typeof previewAccess>, release: import('./persistence.js').StoredContentRelease, layered: boolean, remaining: number) {
  const byModel = new Map<string, ReleaseRow[]>()
  const visited = new Set<string>()
  const parents = new Set<string>()
  const state = input.perspective?.fallback || release.entries.some(entry => entry.locales.length) ? await db.localization?.read() : undefined
  for (const entry of release.entries) {
    const target = models.find(item => item.id === entry.model)
    if ('source' in entry || !target?.publishing || !['publish','unpublish'].includes(entry.operation)) unavailable()
    if (layered && entry.operation === 'publish' && !entry.revisionIds) unavailable()
    previewAccess(target, models, input.context)
    if (!auth.superAdmin && (!auth.permissions.includes('publication:' + entry.operation) ||
      !auth.permissions.includes('model.' + permissionSegment(target.id) + ':' + entry.operation) ||
      entry.revisionIds && (!auth.permissions.includes('revisions:restore') || !auth.permissions.includes('revisions:read')))) unavailable()
    requireLifecycleAction(target, entry.operation)
    if (entry.revisionIds) requireLifecycleAction(target, 'restore')
    const locales = entry.locales.length ? entry.locales : [null]
    if (entry.revisionIds && (entry.operation !== 'publish' || entry.revisionIds.length !== locales.length || !target.lifecycle.revisions)) unavailable()
    const rows = byModel.get(target.id) ?? []
    const enabled = state && target.localization !== 'none' ? effectiveModelLocales(target, state) : []
    for (const [index, storedLocale] of locales.entries()) {
      let locale: string | null
      try { locale = storedLocale === null ? null : canonicalLocaleCode(storedLocale) }
      catch { unavailable() }
      const key = target.id + '/' + entry.documentId
      const shared = index === 0 && entry.includeShared && entry.operation === 'publish'
      if (visited.has(key + '/' + locale) || shared && parents.has(key) || visited.size >= remaining ||
        (locale === null ? target.localization !== 'none' : !enabled.includes(locale)) ||
        entry.revisionIds && !entry.revisionIds[index]) unavailable()
      visited.add(key + '/' + locale)
      if (shared) parents.add(key)
      rows.push({ id: entry.documentId, locale, pinnedLayer: layered, publish: entry.operation === 'publish', shared, revision: entry.revisionIds?.[index] ?? null })
    }
    byModel.set(target.id, rows)
  }
  if (!db.validatePreview) unavailable()
  for (const [id, rows] of byModel) {
    const versions = new Map(release.entries.filter(entry => entry.model === id).map(entry => [entry.documentId, entry.expectedVersion]))
    if (!await db.validatePreview(id, rows.map(row => ({ ...row, version: versions.get(row.id)! })))) unavailable()
  }
  return { byModel, scopes: visited.size, state }
}

type Document = import('../types.js').LocalDocument
type Json = import('aonida/models').JsonValue

// Replace IDs only on a fresh projection. Each model is fetched in batches at
// each level, under the caller's original snapshot and manifest.
export async function expandPreview(model: CompiledModel, documents: readonly Document[], depth: number,
  budget: { remaining: number },
  read: (model: string, ids: string[], depth: number) => Promise<readonly Document[]>) {
  const links = new Map<string, Map<string, ((value: Json) => void)[]>>()
  const visit = (fields: readonly CompiledField[], value: Json) => {
    if (!value || Array.isArray(value) || typeof value !== 'object') return
    const object = value as Record<string, Json>
    for (const field of fields) {
      const current = object[field.name]
      if (!current) continue
      if (field.type === 'group') visit(field.fields ?? [], current)
      if (field.type === 'array' && Array.isArray(current)) for (const item of current) visit(field.fields ?? [], item)
      if (field.type !== 'relationship' || !field.relationTo) continue
      const group = links.get(field.relationTo) ?? new Map<string, ((value: Json) => void)[]>()
      const many = Array.isArray(current)
      // Count edges before allocating callbacks. Repeated IDs still expand in the response.
      budget.remaining -= many ? current.length : 1
      if (budget.remaining < 0) throw new OperationError('QUERY_VALIDATION_ERROR', 'Release expansion exceeds the relationship budget.')
      const list = many ? [...current] : [current]
      if (many) object[field.name] = list
      for (const [index, id] of list.entries()) {
        if (typeof id !== 'string') continue
        const update = group.get(id) ?? []
        update.push(row => { if (many) list[index] = row; else object[field.name] = row })
        group.set(id, update)
      }
      links.set(field.relationTo, group)
    }
  }
  for (const document of documents) visit(model.fields, document)
  for (const [target, group] of links) {
    const rows = await read(target, [...group.keys()], depth - 1)
    const byId = new Map(rows.map(row => [row.id, row]))
    for (const [id, updates] of group) for (const apply of updates) apply(byId.get(id) ?? null)
  }
}

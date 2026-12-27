import { validateTagFilter } from '../tags.js'
import { OperationError } from "aonida/errors"
import type { DashboardCalendarEvent } from "aonida/contracts/dashboard"
import type { DatabaseAdapter } from "aonida/database"
import type { CompiledSchema } from "aonida/models/schema"
import type { AccessManagementAPI } from "../../auth/index.js"
import type { LocalAPI, OperationContext } from '../types.js'

interface CalendarServices {
  readonly api: Pick<LocalAPI, 'find'>
  readonly accessManagement: Pick<AccessManagementAPI, 'canUser'>
  readonly schema: Pick<CompiledSchema, 'models'>
  readonly database?: DatabaseAdapter
}

export interface CalendarProjectionRequest {
  readonly model: string
  readonly id: string
  readonly locale?: string
}

export interface CalendarProjectionBatch {
  readonly model: string
  readonly locale?: string
  readonly batches: readonly (readonly string[])[]
}

/** Deduplicate document reads and bound each query while preserving model and locale scopes. */
export function groupCalendarProjectionRequests(requests: Iterable<CalendarProjectionRequest>, batchSize = 100): readonly CalendarProjectionBatch[] {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new RangeError('Calendar projection batch size must be between 1 and 100.')
  const groups = new Map<string, { model: string; locale?: string; ids: Set<string> }>()
  for (const request of requests) {
    const key = `${request.model}\0${request.locale ?? ''}`
    const group = groups.get(key) ?? { model: request.model, ...(request.locale ? { locale: request.locale } : {}), ids: new Set<string>() }
    group.ids.add(request.id)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    const ids = [...group.ids]
    const batches = Array.from({ length: Math.ceil(ids.length / batchSize) }, (_, index) => ids.slice(index * batchSize, (index + 1) * batchSize))
    return { model: group.model, ...(group.locale ? { locale: group.locale } : {}), batches }
  })
}

export async function listEditorialCalendar(runtime: CalendarServices, actorId: string, params: URLSearchParams, context: OperationContext): Promise<readonly DashboardCalendarEvent[]> {
  const from = params.get('from'), to = params.get('to')
  const start = from ? Date.parse(from) : NaN, end = to ? Date.parse(to) : NaN
  if (!from || !to || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 62 * 86400000 || new Date(start).toISOString() !== from || new Date(end).toISOString() !== to) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Calendar range must be a canonical UTC interval of at most 62 days.')
  }
  const mine = params.get('mine') === 'true'
  let tags: import('aonida/contracts/dashboard').TagFilter | undefined
  if (params.has('tags')) {
    try { tags = JSON.parse(params.get('tags')!) }
    catch { throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid tag filter.') }
    validateTagFilter(tags, context)
  }
  const type = params.get('type') ?? undefined
  if (type && !['publish', 'unpublish', 'release'].includes(type)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown calendar event type.')
  const requestedStatus = params.get('status') ?? undefined
  if (requestedStatus && !['scheduled', 'publishing', 'active', 'unpublishing', 'completed', 'failed', 'conflict', 'expired', 'cancelled', 'modifying', 'draft', 'executing', 'archived'].includes(requestedStatus)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Unknown calendar status.')
  if ((params.get('model')?.length ?? 0) > 128 || (params.get('locale') && !/^[A-Za-z0-9-]{2,35}$/.test(params.get('locale')!))) throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid calendar model or locale filter.')
  const [schedules, releases] = await Promise.all([
    runtime.database?.publicationSchedules?.listRange({ from, to, limit: 1000 }) ?? [],
    runtime.database?.contentReleases?.listScheduledRange({ from, to, limit: 1000 }) ?? [],
  ])
  const readableModels = new Map<string, Promise<boolean>>()
  const readableFields = new Map<string, Promise<boolean>>()
  const canReadDocument = async (modelId: string, locales: readonly string[]) => {
    if (locales.some(locale => !/^[A-Za-z0-9-]{2,35}$/.test(locale))) return false
    let readable = readableModels.get(modelId)
    if (!readable) {
      const resource = modelId.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
      readable = Promise.all([runtime.accessManagement.canUser(actorId, 'documents:read'), runtime.accessManagement.canUser(actorId, `model.${resource}:read`)]).then(([documents, model]) => documents && model)
      readableModels.set(modelId, readable)
    }
    return readable
  }
  type ProjectionRequest = { readonly model: string; readonly id: string; readonly locale?: string }
  type Projection = { readonly exists: boolean; readonly title?: string }
  const projectionKey = (request: ProjectionRequest) => `${request.model}\0${request.id}\0${request.locale ?? ''}`
  const projectionRequests = new Map<string, ProjectionRequest>()
  const documentProjections = new Map<string, Projection>()
  const requestProjection = (model: string, id: string, locale?: string) => {
    const request = { model, id, ...(locale ? { locale } : {}) }
    projectionRequests.set(projectionKey(request), request)
  }
  const [canManageAny, canManageReleases] = await Promise.all([
    runtime.accessManagement.canUser(actorId, 'publication:schedule-manage-any'),
    runtime.accessManagement.canUser(actorId, 'documents:write'),
  ])
  const scheduleCandidatesPromise = mapLimit(schedules, 24, async schedule => {
    if (schedule.createdBy !== actorId && (mine || !canManageAny)) return undefined
    if (params.get('model') && schedule.model !== params.get('model')) return undefined
    if (requestedStatus && requestedStatus !== schedule.status) return undefined
    const hasMatchingBoundary = (schedule.startsAt >= from && schedule.startsAt < to && (!type || type === schedule.action)) ||
      (schedule.action === 'publish' && Boolean(schedule.endsAt && schedule.endsAt >= from && schedule.endsAt < to && (!type || type === 'unpublish')))
    if (!hasMatchingBoundary) return undefined
    const locales = params.get('locale') ? schedule.locales.filter(locale => locale === params.get('locale')) : schedule.locales
    if (params.get('locale') && !locales.length) return undefined
    if (!await canReadDocument(schedule.model, schedule.locales)) return undefined
    const scopes = schedule.locales.length ? schedule.locales : [undefined]
    for (const locale of scopes) requestProjection(schedule.model, schedule.documentId, locale)
    return { schedule, locales, scopes }
  })
  const releaseCandidatesPromise = mapLimit(releases, 24, async release => {
    if (release.createdBy !== actorId && (mine || !canManageReleases)) return undefined
    if (!release.scheduledAt || !release.timeZone || release.status === 'draft' || !release.entries.length) return undefined
    if (requestedStatus && requestedStatus !== release.status || type && type !== 'release') return undefined
    if (!release.entries.some(entry => (!params.get('model') || entry.model === params.get('model')) &&
      (!params.get('locale') || entry.locales.includes(params.get('locale')!)))) return undefined
    for (const entry of release.entries) {
      if (!await canReadDocument(entry.model, entry.locales)) return undefined
      const scopes = entry.locales.length ? entry.locales : [undefined]
      for (const locale of scopes) requestProjection(entry.model, entry.documentId, locale)
    }
    return release
  })
  const [scheduleCandidates, releaseCandidates] = await Promise.all([scheduleCandidatesPromise, releaseCandidatesPromise])

  const tagged = new Set<string>()
  const projectionGroups = groupCalendarProjectionRequests(projectionRequests.values())
  await mapLimit(projectionGroups, 12, async group => {
    const model = runtime.schema.models.find(candidate => candidate.id === group.model)
    for (const chunk of group.batches) {
      const result = model ? await runtime.api.find({ model: group.model, ...(group.locale ? { locale: group.locale } : {}), stage: 'draft', where: { id: { in: chunk } }, pagination: { limit: chunk.length }, context }) : undefined
      if (model && tags && result?.results.length) {
        const matches = await runtime.api.find({ model: group.model, ...(group.locale ? { locale: group.locale } : {}),
          stage: 'draft', where: { id: { in: result.results.map(document => document.id) } }, tags,
          pagination: { limit: chunk.length }, context })
        for (const document of matches.results) tagged.add(projectionKey({ ...group, id: document.id }))
      }
      const documents = new Map((result?.results ?? []).map(document => [document.id, document]))
      await mapLimit(chunk, 24, async id => {
        const request = projectionRequests.get(projectionKey({ model: group.model, id, ...(group.locale ? { locale: group.locale } : {}) }))!
        const document = documents.get(id)
        if (!model || !document) { documentProjections.set(projectionKey(request), { exists: false }); return }
        const titleField = model.fields.find(field => field.name === (model.useAsTitle ?? model.search?.titleField)) ?? model.fields.find(field => ['title', 'name', 'label'].includes(field.name) && field.dataType === 'string')
        const permission = titleField && `field.${resourceField(group.model)}.${resourceField(titleField.name)}:read`
        if (permission && !readableFields.has(permission)) readableFields.set(permission, runtime.accessManagement.canUser(actorId, permission))
        const title = titleField && permission && await readableFields.get(permission) && typeof document[titleField.name] === 'string'
          ? String(document[titleField.name]) : undefined
        documentProjections.set(projectionKey(request), { exists: true, ...(title ? { title } : {}) })
      })
    }
  })

  const events: DashboardCalendarEvent[] = []
  const scheduleEvents = scheduleCandidates.flatMap(candidate => {
    if (!candidate) return []
    const { schedule, locales, scopes } = candidate
    const projections = scopes.map(locale => documentProjections.get(projectionKey({ model: schedule.model, id: schedule.documentId, ...(locale ? { locale } : {}) })))
    if (projections.some(projection => !projection?.exists)) return []
    if (tags && !scopes.some(locale => tagged.has(projectionKey({ model: schedule.model, id: schedule.documentId, ...(locale && { locale }) })))) return []
    const titleIndex = schedule.locales.length ? scopes.findIndex(locale => locale === (locales[0] ?? schedule.locales[0])) : 0
    const documentTitle = projections[titleIndex]?.title
    const title = documentTitle || `${schedule.model} · ${schedule.documentId}`
    const phases = [{ at: schedule.startsAt, type: schedule.action, boundary: 'start' as const }, ...(schedule.action === 'publish' && schedule.endsAt ? [{ at: schedule.endsAt, type: 'unpublish' as const, boundary: 'end' as const }] : [])]
    return phases.filter(phase => phase.at >= from && phase.at < to && (!type || type === phase.type) && (!requestedStatus || requestedStatus === schedule.status))
      .map(phase => ({ id: `schedule:${schedule.id}:${phase.boundary}`, type: phase.type, title, at: phase.at, timeZone: schedule.timeZone, status: schedule.status,
        models: [schedule.model], locales, scheduleId: schedule.id, version: schedule.version, model: schedule.model, documentId: schedule.documentId, ...(documentTitle ? { documentTitle } : {}), boundary: phase.boundary }))
  })
  events.push(...scheduleEvents)
  const releaseEvents = releaseCandidates.flatMap(release => {
    if (!release) return []
    const visibleEntries = release.entries.filter(entry => {
      const scopes = entry.locales.length ? entry.locales : [undefined]
      return scopes.every(locale => documentProjections.get(projectionKey({ model: entry.model, id: entry.documentId, ...(locale ? { locale } : {}) }))?.exists)
    })
    // Release metadata is visible only when every underlying operation is readable.
    if (visibleEntries.length !== release.entries.length) return []
    if (tags && !visibleEntries.some(entry => (!params.get('model') || entry.model === params.get('model')) &&
      (entry.locales.length ? entry.locales : [undefined]).some(locale => (!params.get('locale') || params.get('locale') === locale) &&
        tagged.has(projectionKey({ model: entry.model, id: entry.documentId, ...(locale && { locale }) }))))) return []
    return [{ id: `release:${release.id}`, type: 'release' as const, title: release.name, at: release.scheduledAt!, timeZone: release.timeZone!,
      status: release.status, version: release.version, models: [...new Set(visibleEntries.map(entry => entry.model))], locales: [...new Set(visibleEntries.flatMap(entry => entry.locales))], releaseId: release.id }
    ]
  })
  events.push(...releaseEvents)
  events.sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id))
  return events
}

function resourceField(value: string): string { return value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-') }
async function mapLimit<T, R>(values: readonly T[], limit: number, map: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      results[index] = await map(values[index]!)
    }
  }))
  return results
}

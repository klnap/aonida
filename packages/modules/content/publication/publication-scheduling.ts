import { normalizePagination } from 'aonida/models/pagination'
import type { Paginated, PaginationConfig, PaginationInput } from '@aonida/sdk/contracts'
import type { PublicationScheduleFilters } from './persistence.js'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { canManagePublication } from '../../auth/field-access.js'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Job, JobError } from '../../jobs/jobs.js'
import type { JobDefinition, JobExecution, JobsAPI } from '../../jobs/jobs.js'
import type { AccessManagementAPI } from "../../auth/access-management.js"
import type { DatabaseAdapter } from "aonida/database"
import type { DatabaseTransaction } from "aonida/database"
import type { PublicationScheduleStatus, StoredPublicationSchedule } from './persistence.js'
import type { CompiledModel } from "aonida/models/schema"
import type { LocalAPI, OperationContext } from '../types.js'
import { OperationError } from "aonida/errors"
import type { JsonValue } from 'aonida/models'

const jobName = 'cms.publication.execute'
const retention = 90 * 24 * 60 * 60 * 1000
const finalStatuses = new Set<PublicationScheduleStatus>(['completed', 'conflict', 'expired', 'cancelled'])

export interface PublicationScheduleInput {
  readonly model: string
  readonly documentId: string
  readonly action: 'publish' | 'unpublish'
  /** Empty for models without localization; otherwise freeze the selected applicable locales. */
  readonly locales: readonly string[]
  readonly startsAt: string
  readonly endsAt?: string
  readonly timeZone: string
  readonly expectedVersion: number
  readonly includeShared: boolean
  readonly impactTokens: readonly { readonly locale?: string; readonly token: string }[]
}
export interface PublicationSchedule extends Omit<StoredPublicationSchedule, 'contentHash' | 'publishedHash' | 'impactTokens' | 'endImpactTokens'> {
  readonly startExecution?: JobExecution
  readonly endExecution?: JobExecution
}
export interface PublicationScheduleAPI {
  create(input: PublicationScheduleInput, actorId: string): Promise<PublicationSchedule>
  get(id: string): Promise<PublicationSchedule | null>
  list(input?: PublicationScheduleFilters & { readonly pagination?: PaginationInput; readonly actorId?: string }): Promise<Paginated<PublicationSchedule, PaginationInput>>
  update(id: string, input: { readonly expectedVersion: number; readonly startsAt?: string; readonly endsAt?: string | null }, actorId: string): Promise<PublicationSchedule>
  cancel(id: string, expectedVersion: number, actorId: string): Promise<PublicationSchedule>
  retry(id: string, expectedVersion: number, actorId: string): Promise<PublicationSchedule>
}

type JobInput = { readonly scheduleId: string; readonly phase: 'publish' | 'unpublish'; readonly generation: number }
const inputSchema = z.object({ scheduleId: z.string().regex(/^[0-9a-f-]{36}$/i), phase: z.enum(['publish', 'unpublish']), generation: z.number().int().positive() })

export function createPublicationScheduling(options: {
  readonly contentOptions?: { readonly pagination?: PaginationConfig; readonly cursorSecret?: string }
  readonly api: LocalAPI
  readonly database: DatabaseAdapter | undefined
  readonly accessManagement: Pick<AccessManagementAPI, 'resolveUser' | 'canUser' | 'operationContext'>
  readonly models: readonly CompiledModel[]
  readonly getJobs: () => JobsAPI
}): { readonly api: PublicationScheduleAPI; readonly job: JobDefinition<JobInput, JsonValue> } {
  const store = () => {
    const result = options.database?.publicationSchedules
    if (!result) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not provide durable publication scheduling.')
    return result
  }
  const modelFor = (id: string) => {
    const model = options.models.find(item => item.id === id)
    if (!model?.publishing) throw new OperationError('PUBLISHING_DISABLED', `Model "${id}" does not support scheduled publication.`)
    return model
  }
  const requirePermission = async (actorId: string, action: 'publish' | 'unpublish', modelId: string): Promise<void> => {
    const user = await options.accessManagement.resolveUser(actorId)
    if (user?.status !== 'active' || !user.superAdmin && !canManagePublication(modelFor(modelId), options.models, user.permissions))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Publication access is no longer available.')
    const suffix = action === 'publish' ? 'publish' : 'unpublish'
    const checks = [`publication:schedule${action === 'unpublish' ? '-unpublish' : ''}`, `model.${modelResource(modelId)}:${suffix}`]
    for (const permission of checks) if (!await options.accessManagement.canUser(actorId, permission)) {
      throw new OperationError('INVALID_OPERATION', `The schedule owner no longer has ${permission}.`)
    }
  }
  const getJobs = options.getJobs
  const enqueue = async (database: DatabaseTransaction, scheduleId: string, phase: JobInput['phase'], generation: number, runAt: string, key: string, executionId = randomUUID()): Promise<string> => {
    if (!database.jobs) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot enqueue publication schedule executions.')
    await database.jobs.enqueue({ id: executionId, name: jobName, input: inputSchema.parse({ scheduleId, phase, generation }) as JsonValue,
      scheduledAt: runAt, maxAttempts: job.maxAttempts ?? 3, idempotencyKey: key, actorType: 'system' })
    return executionId
  }
  const withExecutions = async (record: StoredPublicationSchedule): Promise<PublicationSchedule> => {
    const [startExecution, endExecution] = await Promise.all([
      record.startExecutionId ? getJobs().get(record.startExecutionId) : undefined,
      record.endExecutionId ? getJobs().get(record.endExecutionId) : undefined,
    ])
    const { contentHash: _contentHash, publishedHash: _publishedHash, impactTokens: _impactTokens, endImpactTokens: _endImpactTokens, ...safe } = record
    return { ...safe, ...(startExecution ? { startExecution } : {}), ...(endExecution ? { endExecution } : {}) }
  }
  const checkEditor = async (record: StoredPublicationSchedule, actorId: string, action: 'manage' | 'retry') => {
    const required = action === 'manage' ? 'publication:schedule-manage' : 'publication:schedule-retry'
    if (!await options.accessManagement.canUser(actorId, required)) throw new OperationError('INVALID_OPERATION', `The current user does not have ${required}.`)
    if (record.createdBy !== actorId && !await options.accessManagement.canUser(actorId, 'publication:schedule-manage-any')) {
      throw new OperationError('INVALID_OPERATION', 'Only the schedule owner or a publication schedule administrator can manage this schedule.')
    }
  }
  const validateTime = (value: string, timeZone: string, label: string) => {
    const time = Date.parse(value)
    if (!Number.isFinite(time) || new Date(time).toISOString() !== value) throw new OperationError('INVALID_OPERATION', `${label} must be an ISO 8601 timestamp with an explicit UTC offset.`)
    try { new Intl.DateTimeFormat('en', { timeZone }) } catch { throw new OperationError('INVALID_OPERATION', `Unknown time zone "${timeZone}".`) }
    return new Date(time).toISOString()
  }
  const hashDocument = async (model: CompiledModel, documentId: string, locale: string | undefined, stage: 'draft' | 'published',
    context: OperationContext, reader: Pick<LocalAPI, 'findById'>): Promise<string> => {
    const document = await reader.findById({ model: model.id, id: documentId, ...(locale ? { locale } : {}), stage, context })
    if (!document) throw new OperationError('OPERATION_NOT_FOUND', `Document "${documentId}" is unavailable in the ${stage} perspective.`)
    const data: Record<string, unknown> = {}
    for (const field of model.fields) if (Object.hasOwn(document, field.name)) data[field.name] = document[field.name]
    return createHash('sha256').update(stableJson({ ...(locale ? { locale } : {}), data })).digest('hex')
  }
  const contentHash = async (model: CompiledModel, id: string, locales: readonly string[], stage: 'draft' | 'published',
    context: OperationContext, reader: Pick<LocalAPI, 'findById'> = options.api) =>
    createHash('sha256').update(stableJson(await Promise.all((locales.length ? locales : [undefined]).map(locale => hashDocument(model, id, locale, stage, context, reader))))).digest('hex')
  const lifecycle = async (model: string, documentId: string) => (await options.api.getLifecycleMetadata({ model, ids: [documentId] }))[0]
  const hasPublished = async (record: StoredPublicationSchedule) => {
    const published = await options.database!.documents.listPublishedLocales({ model: record.model, id: record.documentId })
    return (record.locales.length ? record.locales : ['']).some(locale => published.includes(locale))
  }
  const activityConflict = async (record: StoredPublicationSchedule, from: string): Promise<boolean> => {
    const actions = ['content.publish', 'content.unpublish', 'content.trash', 'content.restoreTrash']
    const scopes = record.locales.length ? record.locales : [undefined]
    for (const locale of scopes) for (const action of actions) {
      const result = await options.api.findActivity({ resourceType: 'document', resourceModel: record.model, resourceId: record.documentId,
        action, from, ...(locale ? { locale } : {}), pagination: { limit: 100 } })
      if (result.pagination && result.pagination.nav.has.next || result.results.some(item => item.correlationId !== `publication-schedule:${record.id}`)) return true
    }
    return false
  }
  const captureEndImpact = async (record: StoredPublicationSchedule) => options.api.transaction(async transaction => {
    const tokens: { locale?: string; token: string }[] = []
    for (const locale of (record.locales.length ? record.locales : [undefined])) {
      const impact = await transaction.previewImpact({ model: record.model, id: record.documentId, operation: 'unpublish', ...(locale ? { locale } : {}) })
      tokens.push({ ...(locale ? { locale } : {}), token: impact.token })
    }
    return tokens
  })

  async function execute(input: JobInput, context: Parameters<NonNullable<JobDefinition<JobInput, JsonValue>['run']>>[0]['ctx']): Promise<JsonValue> {
    const database = store()
    await database.prune({ before: new Date(Date.now() - retention).toISOString(), limit: 100 })
    let record = await database.get(input.scheduleId)
    if (!record) return { outcome: 'missing' }
    if (input.generation !== record.generation) return { outcome: 'superseded' }
    const dueAt = input.phase === 'publish' ? record.startsAt : record.action === 'unpublish' ? record.startsAt : record.endsAt
    if (dueAt && Date.now() < Date.parse(dueAt)) return { outcome: 'not-due' }
    if (input.phase === 'unpublish' && record.action === 'publish' && ['scheduled', 'publishing'].includes(record.status)) {
      if (record.endsAt && Date.now() >= Date.parse(record.endsAt) && record.status === 'publishing') {
        const deadline = Date.now() + 30_000
        while (Date.now() < deadline && !context.signal.aborted) {
          await new Promise(resolve => setTimeout(resolve, 250))
          record = await database.get(input.scheduleId)
          if (!record || record.status !== 'publishing') break
        }
        if (context.signal.aborted) throw context.signal.reason
      }
      record = await database.get(input.scheduleId)
      if (record && ['scheduled', 'publishing'].includes(record.status)) throw new JobError('The scheduled publication has not completed yet.', { code: 'PUBLICATION_START_PENDING', retryable: true })
    }
    if (!record) return { outcome: 'missing' }
    if (record.status === 'modifying') throw new JobError('Schedule changes are being saved.', { code: 'SCHEDULE_MODIFYING', retryable: true })
    if (finalStatuses.has(record.status)) return { outcome: record.status }
    if (input.phase === 'unpublish' && record.status !== 'active' && record.status !== 'unpublishing' && !(record.action === 'unpublish' && record.status === 'scheduled')) return { outcome: record.status }
    if (input.phase === 'publish' && record.status !== 'scheduled' && record.status !== 'publishing') return { outcome: record.status }
    if (input.phase === 'publish' && record.endsAt && Date.now() >= Date.parse(record.endsAt)) {
      const expired = await database.update({ id: record.id, expectedVersion: record.version, status: 'expired', failure: { code: 'WINDOW_ELAPSED', message: 'The full availability window elapsed before the publication worker ran.' } })
      return { outcome: expired?.status ?? 'changed' }
    }
    const claimed = await database.claim({ id: record.id, phase: input.phase, executionId: context.executionId, now: new Date().toISOString() })
    if (!claimed) return { outcome: (await database.get(record.id))?.status ?? 'missing' }
    record = claimed
    try {
      const model = modelFor(record.model)
      await requirePermission(record.createdBy, record.action, model.id)
      if (record.endsAt) await requirePermission(record.createdBy, 'unpublish', model.id)
      const actorContext = await options.accessManagement.operationContext(record.createdBy, `publication-schedule:${record.id}`)
      if (await activityConflict(record, record.createdAt)) throw new JobError('A newer manual or scheduled publication operation changed this document after the schedule was reviewed.', { code: 'PUBLICATION_INTENT_CHANGED', retryable: false })
      if (input.phase === 'publish' && record.status === 'publishing') {
        const alreadyPublished = await contentHash(model, record.documentId, record.locales, 'published', actorContext).catch(() => '')
        if (alreadyPublished && alreadyPublished === record.contentHash) {
          const nextState = record.endsAt ? 'active' : 'completed'
          const endImpactTokens = record.endsAt ? await captureEndImpact(record) : undefined
          const result = await database.update({ id: record.id, expectedVersion: record.version, status: nextState, publishedHash: alreadyPublished,
            ...(endImpactTokens ? { endImpactTokens } : {}),
            result: { outcome: 'published', locales: record.locales } })
          return { outcome: result?.status ?? 'changed', publishedHash: alreadyPublished }
        }
      }
      if (input.phase === 'unpublish' && record.status === 'unpublishing' && !await hasPublished(record)) {
        const result = await database.update({ id: record.id, expectedVersion: record.version, status: 'completed', result: { outcome: 'already-unpublished', locales: record.locales } })
        return { outcome: result?.status ?? 'changed' }
      }
      requireLifecycleAction(model, input.phase)
      if (input.phase === 'publish' && record.endsAt) requireLifecycleAction(model, 'unpublish')
      const currentLifecycle = await lifecycle(model.id, record.documentId)
      if (!currentLifecycle || input.phase === 'publish' && currentLifecycle.version !== record.expectedVersion) {
        throw new JobError('The document version changed after this publication was reviewed. Review the current content and reschedule.', { code: 'PUBLICATION_CONTENT_CHANGED', retryable: false })
      }
      const stage = input.phase === 'publish' ? 'draft' : 'published'
      const expectedHash = input.phase === 'publish' ? record.contentHash : record.publishedHash ?? record.contentHash
      const actualHash = await contentHash(model, record.documentId, record.locales, stage, actorContext)
      if (actualHash !== expectedHash) throw new JobError('The reviewed content changed after scheduling. Review the current draft and create a new schedule.', { code: 'PUBLICATION_CONTENT_CHANGED', retryable: false })
      if (input.phase === 'unpublish' && record.endsAt) {
        // A later editorial publication must remain live; only remove the version this window published.
        if (await activityConflict(record, record.startsAt)) throw new JobError('A later publication operation superseded this window. The newer publication was left untouched.', { code: 'PUBLICATION_SUPERSEDED', retryable: false })
      }
      if (input.phase === 'publish') {
        let endImpactTokens: { locale?: string; token: string }[] | undefined
        const publishedHash = await options.api.transaction(async transaction => {
          const states = await transaction.getLifecycleMetadata({ model: model.id, ids: [record.documentId] })
          if (states[0]?.version !== record.expectedVersion) throw new JobError('The document version changed after this publication was reviewed. Review the current content and reschedule.', { code: 'PUBLICATION_CONTENT_CHANGED', retryable: false })
          for (let index = 0; index < (record.locales.length || 1); index++) {
            const locale = record.locales[index]
            if (record.locales.length && !states[0]?.locales.some(item => item.locale === locale && item.working)) throw new OperationError('INVALID_LOCALIZATION', `The scheduled locale "${locale}" is no longer available.`)
            const latest = await transaction.findById({ model: model.id, id: record.documentId, ...(locale ? { locale } : {}), context: actorContext })
            if (!latest?.version) throw new OperationError('OPERATION_NOT_FOUND', 'The scheduled document draft is unavailable.')
            const includeShared = index === 0 && record.includeShared
            const impact = await transaction.previewImpact({ model: model.id, id: record.documentId, operation: 'publish', ...(locale ? { locale } : {}), includeShared })
            if (record.impactTokens[index]?.locale !== locale || record.impactTokens[index]?.token !== impact.token) {
              throw new JobError('Publication impact changed after scheduling. Review the current impact and create a new schedule.', { code: 'PUBLICATION_IMPACT_CHANGED', retryable: false })
            }
            await transaction.publish({ model: model.id, id: record.documentId, ...(locale ? { locale } : {}), expectedVersion: latest.version, includeShared,
              impactToken: impact.token, context: actorContext })
          }
          if (record.endsAt) {
            endImpactTokens = []
            for (const locale of (record.locales.length ? record.locales : [undefined])) {
              const impact = await transaction.previewImpact({ model: model.id, id: record.documentId, operation: 'unpublish', ...(locale ? { locale } : {}) })
              endImpactTokens.push({ ...(locale ? { locale } : {}), token: impact.token })
            }
          }
          return contentHash(model, record.documentId, record.locales, 'published', actorContext, transaction)
        })
        const nextState = record.endsAt ? 'active' : 'completed'
        const result = await database.update({ id: record.id, expectedVersion: record.version, status: nextState, publishedHash,
          ...(endImpactTokens ? { endImpactTokens } : {}),
          result: { outcome: 'published', locales: record.locales } })
        if (!result) throw new JobError('Publication succeeded but schedule state changed while recording the result.', { code: 'PUBLICATION_STATE_RACE', retryable: true })
        return { outcome: result.status, publishedHash }
      }
      if (record.endsAt && record.publishedHash) {
        const currentPublishedHash = await contentHash(model, record.documentId, record.locales, 'published', actorContext)
        if (currentPublishedHash !== record.publishedHash) throw new JobError('The published content changed after this window began. The newer publication was left untouched.', { code: 'PUBLICATION_SUPERSEDED', retryable: false })
      }
      await options.api.transaction(async transaction => {
        for (const [index, locale] of (record.locales.length ? record.locales : [undefined]).entries()) {
          await transaction.assertRecordAccess({ operation: 'read', model: model.id, id: record.documentId, ...(locale ? { locale } : {}), stage: 'published', context: actorContext })
          const latest = await transaction.findById({ model: model.id, id: record.documentId, ...(locale ? { locale } : {}), context: actorContext })
          if (!latest?.version) throw new OperationError('OPERATION_NOT_FOUND', `The document is unavailable in locale "${locale ?? '(unlocalized)'}".`)
          const impact = await transaction.previewImpact({ model: model.id, id: record.documentId, operation: 'unpublish', ...(locale ? { locale } : {}) })
          const reviewedImpact = record.endsAt ? record.endImpactTokens?.[index] : record.impactTokens[index]
          if (reviewedImpact?.locale !== locale || reviewedImpact?.token !== impact.token) {
            throw new JobError('Unpublication impact changed after scheduling. Review the current impact and create a new schedule.', { code: 'PUBLICATION_IMPACT_CHANGED', retryable: false })
          }
          await transaction.unpublish({ model: model.id, id: record.documentId, ...(locale ? { locale } : {}), expectedVersion: latest.version,
            impactToken: impact.token, context: actorContext })
        }
      })
      const result = await database.update({ id: record.id, expectedVersion: record.version, status: 'completed', result: { outcome: 'unpublished', locales: record.locales } })
      if (!result) throw new JobError('Unpublication succeeded but schedule state changed while recording the result.', { code: 'PUBLICATION_STATE_RACE', retryable: true })
      return { outcome: result.status }
    } catch (error) {
      // Jobs requeues only explicitly retryable handler failures.
      if (!(error instanceof JobError && error.options.retryable) || context.attempt >= 10) {
        const conflict = error instanceof JobError && ['PUBLICATION_CONTENT_CHANGED', 'PUBLICATION_INTENT_CHANGED', 'PUBLICATION_SUPERSEDED', 'PUBLICATION_IMPACT_CHANGED'].includes(error.options.code ?? '')
        const failure = { code: error instanceof JobError ? error.options.code ?? 'PUBLICATION_FAILED' : error instanceof OperationError ? error.code : 'PUBLICATION_FAILED',
          message: safeMessage(error) }
        await database.update({ id: record.id, expectedVersion: record.version, status: conflict ? 'conflict' : 'failed', failure })
        throw new JobError(failure.message, { code: failure.code, retryable: false })
      }
      throw error
    }
  }

  const job = Job<JobInput, JsonValue>({ name: jobName, maxAttempts: 10, input: inputSchema, async run(context) { return execute(context.input, context.ctx) } })
  const api: PublicationScheduleAPI = {
    async create(input, actorId) {
      const model = modelFor(input.model)
      if (!actorId) throw new OperationError('INVALID_OPERATION', 'A signed-in schedule owner is required.')
      await requirePermission(actorId, input.action, model.id)
      if (input.endsAt) await requirePermission(actorId, 'unpublish', model.id)
      requireLifecycleAction(model, input.action)
      if (input.endsAt) requireLifecycleAction(model, 'unpublish')
      const startsAt = validateTime(input.startsAt, input.timeZone, 'startsAt')
      const endsAt = input.endsAt === undefined ? undefined : validateTime(input.endsAt, input.timeZone, 'endsAt')
      if (Date.parse(startsAt) <= Date.now() || endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) throw new OperationError('INVALID_OPERATION', 'Schedule times must be future instants, and a window end must follow its start.')
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new OperationError('CONCURRENCY_CONFLICT', 'Review the latest document version before scheduling publication.')
      let locales: string[]
      if (model.localization === 'none') {
        if (input.locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Unlocalized content must use an empty locale selection.')
        locales = []
      } else {
        locales = [...new Set(input.locales.map(locale => new Intl.Locale(locale).toString()))].sort()
        if (!locales.length || locales.length !== input.locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Choose one or more distinct locales for publication scheduling.')
      }
      const metadata = await lifecycle(model.id, input.documentId)
      if (!metadata?.version || metadata.version !== input.expectedVersion) throw new OperationError('CONCURRENCY_CONFLICT', 'The document changed. Review the current version before scheduling.')
      if (model.localization !== 'none') for (const locale of locales) {
        const state = metadata.locales.find(item => item.locale === locale)
        if (!state || input.action === 'publish' && !state.working || input.action === 'unpublish' && !state.published) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not available for the requested operation.`)
      }
      if (endsAt && input.action !== 'publish') throw new OperationError('INVALID_OPERATION', 'Only a publication can start a publication window.')
      if (input.impactTokens.length !== (locales.length || 1)) throw new OperationError('INVALID_OPERATION', 'Review the publication impact for every selected locale before scheduling.')
      const tokens = input.impactTokens
      const id = randomUUID()
      const actorContext = await options.accessManagement.operationContext(actorId, `publication-schedule:${id}`)
      for (let index = 0; index < (locales.length || 1); index++) {
        const locale = locales[index]
        const includeShared = input.action === 'publish' && index === 0 && input.includeShared
        const impact = await options.api.previewImpact({ model: model.id, id: input.documentId, operation: input.action, ...(locale ? { locale } : {}), ...(input.action === 'publish' ? { includeShared } : {}), context: actorContext })
        if (impact.status === 'blocked' || impact.status === 'unavailable' || !tokens[index] || tokens[index]!.locale !== locale || tokens[index]!.token !== impact.token) throw new OperationError('IMPACT_CHANGED', 'Review the current publication impact before scheduling.')
      }
      const scheduledContentHash = await contentHash(model, input.documentId, locales, input.action === 'publish' ? 'draft' : 'published', actorContext)
      const generation = 1
      const startExecutionId = randomUUID()
      const endExecutionId = endsAt ? randomUUID() : undefined
      const record = await options.api.transaction(async (transaction, database) => {
        const schedules = database.publicationSchedules
        if (!schedules) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot persist publication schedules.')
        if (database.integrity?.permanentDeletion) {
          await database.integrity.lock({ model: model.id, id: input.documentId }, false)
          const [current] = await transaction.getLifecycleMetadata({ model: model.id, ids: [input.documentId] })
          if (current?.version !== input.expectedVersion) throw new OperationError('CONCURRENCY_CONFLICT', 'The document changed. Review the current version before scheduling.')
        }
        const created = await schedules.create({ id, model: model.id, documentId: input.documentId, locales, action: input.action, startsAt,
          ...(endsAt ? { endsAt } : {}), timeZone: input.timeZone, expectedVersion: input.expectedVersion, includeShared: input.includeShared,
          contentHash: scheduledContentHash,
          impactTokens: tokens, status: 'scheduled', createdBy: actorId, generation, startExecutionId, ...(endExecutionId ? { endExecutionId } : {}) })
        await enqueue(database, id, input.action, generation, startsAt, `publication:${id}:start:${generation}`, startExecutionId)
        if (endsAt) await enqueue(database, id, 'unpublish', generation, endsAt, `publication:${id}:end:${generation}`, endExecutionId)
        return created
      })
      return withExecutions(record)
    },
    async get(id) { const result = await store().get(id); return result ? withExecutions(result) : null },
    async list({ pagination, actorId, ...filters } = {}) {
      const window = { plan: normalizePagination(pagination, options.contentOptions?.pagination, 100),
        secret: options.contentOptions?.cursorSecret, binding: { operation: 'publication-schedules', actorId, filters } }
      const page = await store().list({ ...filters, window })
      return { results: await Promise.all(page.results.map(withExecutions)), pagination: page.pagination }
    },
    async update(id, input, actorId) {
      const record = await store().get(id)
      if (!record) throw new OperationError('OPERATION_NOT_FOUND', 'No such publication schedule.')
      await checkEditor(record, actorId, 'manage')
      if (record.createdBy === actorId) {
        await requirePermission(actorId, record.action, record.model)
        if (record.endsAt || input.endsAt) await requirePermission(actorId, 'unpublish', record.model)
      }
      if (record.status !== 'active') requireLifecycleAction(modelFor(record.model), record.action)
      if (input.endsAt === undefined ? record.endsAt : input.endsAt) requireLifecycleAction(modelFor(record.model), 'unpublish')
      if (input.startsAt === undefined && input.endsAt === undefined) throw new OperationError('INVALID_OPERATION', 'Change the publication or window end time.')
      if (record.status === 'active' && input.startsAt !== undefined) throw new OperationError('INVALID_OPERATION', 'An active publication window can only have its unpublication time changed.')
      const startsAt = input.startsAt !== undefined ? validateTime(input.startsAt, record.timeZone, 'startsAt') : record.startsAt
      const endsAt = input.endsAt === null ? undefined : input.endsAt !== undefined ? validateTime(input.endsAt, record.timeZone, 'endsAt') : record.endsAt
      if (endsAt && record.action !== 'publish') throw new OperationError('INVALID_OPERATION', 'Only a publication can start a publication window.')
      if (record.status === 'scheduled' && Date.parse(startsAt) <= Date.now() || record.status === 'active' && endsAt && Date.parse(endsAt) <= Date.now() || endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) throw new OperationError('INVALID_OPERATION', 'Updated times must remain in the future and a window end must follow its start.')
      const generation = record.generation + 1
      const updated = await options.api.transaction(async (_transaction, database) => {
        const schedules = database.publicationSchedules
        if (!schedules || !database.jobs) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot atomically update publication schedule executions.')
        const current = await schedules.get(id)
        if (!current || current.version !== input.expectedVersion || !['scheduled', 'active'].includes(current.status)) throw new OperationError('CONCURRENCY_CONFLICT', 'This schedule has started or changed. Reload it before editing.')
        const startExecutionId = current.status === 'scheduled' ? randomUUID() : undefined
        const endExecutionId = endsAt ? randomUUID() : undefined
        if (startExecutionId) await enqueue(database, id, record.action, generation, startsAt, `publication:${id}:start:${generation}`, startExecutionId)
        if (endExecutionId) await enqueue(database, id, 'unpublish', generation, endsAt!, `publication:${id}:end:${generation}`, endExecutionId)
        const finishWindow = current.status === 'active' && input.endsAt === null
        const saved = await schedules.update({ id, expectedVersion: input.expectedVersion, status: finishWindow ? 'completed' : current.status,
          ...(finishWindow ? { endImpactTokens: null } : {}),
          ...(input.startsAt !== undefined ? { startsAt } : {}), ...(input.endsAt !== undefined ? { endsAt: endsAt ?? null } : {}), generation,
          ...(startExecutionId ? { startExecutionId } : {}), ...(current.status === 'active' || current.endsAt || input.endsAt !== undefined ? { endExecutionId: endExecutionId ?? null } : {}) })
        if (!saved) throw new OperationError('CONCURRENCY_CONFLICT', 'This schedule changed during the update.')
        if (current.startExecutionId) await database.jobs.requestCancel(current.startExecutionId)
        if (current.endExecutionId) await database.jobs.requestCancel(current.endExecutionId)
        return saved
      })
      return withExecutions(updated)
    },
    async cancel(id, expectedVersion, actorId) {
      const record = await store().get(id)
      if (!record) throw new OperationError('OPERATION_NOT_FOUND', 'No such publication schedule.')
      await checkEditor(record, actorId, 'manage')
      const cancelled = await options.api.transaction(async (_transaction, database) => {
        if (!database.publicationSchedules || !database.jobs) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot atomically cancel publication schedule executions.')
        const updated = await database.publicationSchedules.cancel({ id, expectedVersion })
        if (!updated) throw new OperationError('CONCURRENCY_CONFLICT', 'Only a pending publication schedule can be cancelled. Active windows must be rescheduled or unpublished.')
        if (record.startExecutionId) await database.jobs.requestCancel(record.startExecutionId)
        if (record.endExecutionId) await database.jobs.requestCancel(record.endExecutionId)
        return updated
      })
      return withExecutions(cancelled)
    },
    async retry(id, expectedVersion, actorId) {
      const record = await store().get(id)
      if (!record || record.status !== 'failed' || !record.lastExecutionId || !record.lastPhase) throw new OperationError('INVALID_OPERATION', 'Only failed publication operations can be retried.')
      if (record.version !== expectedVersion) throw new OperationError('CONCURRENCY_CONFLICT', 'This publication schedule changed. Reload it before retrying.')
      await checkEditor(record, actorId, 'retry')
      await requirePermission(record.createdBy, record.action, record.model)
      if (record.endsAt) await requirePermission(record.createdBy, 'unpublish', record.model)
      requireLifecycleAction(modelFor(record.model), record.lastPhase)
      if (record.endsAt) requireLifecycleAction(modelFor(record.model), 'unpublish')
      const status = record.lastPhase === 'publish' ? 'publishing' : 'unpublishing'
      await options.api.transaction(async (_transaction, database) => {
        const schedules = database.publicationSchedules
        if (!schedules || !database.jobs) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot atomically retry publication schedules.')
        const current = await schedules.get(id)
        if (!current || current.version !== expectedVersion || current.status !== 'failed') throw new OperationError('CONCURRENCY_CONFLICT', 'This schedule changed before retry.')
        const staged = await schedules.update({ id, expectedVersion, status, failure: null })
        if (!staged) throw new OperationError('CONCURRENCY_CONFLICT', 'This schedule changed before retry.')
        const executionId = await enqueue(database, id, record.lastPhase!, record.generation, new Date().toISOString(), `publication:${id}:retry:${record.version}`)
        const executionSlot = record.action === 'unpublish' || record.lastPhase === 'publish' ? { startExecutionId: executionId } : { endExecutionId: executionId }
        if (!await schedules.update({ id, expectedVersion: staged.version, status, ...executionSlot })) throw new OperationError('CONCURRENCY_CONFLICT', 'This schedule changed while retry was queued.')
      })
      const retried = await api.get(id)
      if (!retried) throw new OperationError('OPERATION_NOT_FOUND', 'No such publication schedule.')
      return retried
    },
  }
  return { api, job }
}

function safeMessage(error: unknown): string {
  const message = error instanceof JobError || error instanceof OperationError ? error.message : 'The publication operation failed. See the server log for a correlation ID.'
  return message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 1000)
}
function modelResource(value: string): string {
  const segment = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  return /^[a-z]/.test(segment) ? segment : `x-${segment}`
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}

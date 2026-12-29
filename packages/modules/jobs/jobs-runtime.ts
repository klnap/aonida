import { randomUUID } from 'node:crypto'
import type { DatabaseAdapter } from "aonida/database"
import type { StoredJobExecution } from './persistence.js'
import { JobError } from './jobs.js'
import type { JobDefinition, JobExecution, JobProgress, JobRecurrence, JobsAPI } from './jobs.js'
import type { JobTransactionAPI } from './jobs.js'
import { parseJobInput } from './jobs.js'
import type { JsonValue } from 'aonida/models'
import type { App } from 'aonida/internal'
import { OperationError } from "aonida/errors"
import type { Logger } from 'aonida/logging'
import { normalizePagination } from 'aonida/models/pagination'
import type { Pagination, PaginationConfig, PaginationResult, Paginated } from '@aonida/sdk/contracts'
import { CronExpressionParser } from 'cron-parser'

const maxInputBytes = 64 * 1024
const maxProgressBytes = 8 * 1024
const maxResultBytes = 32 * 1024

function jobPriority(value: number = 0) {
  if (!Number.isInteger(value) || value < 0 || value > 10) throw new RangeError('Job priority must be an integer from 0 to 10.')
  return value
}

function canRetry(record: StoredJobExecution, registry: ReadonlyMap<string, JobDefinition>) {
  const definition = registry.get(record.name)
  return record.status === 'failed' && record.error?.code !== 'JOB_RESULT_VALIDATION_ERROR' && record.attempts < 100 && !!definition && definition.manualRetry !== false
}

function executionResult(record: StoredJobExecution, registry: ReadonlyMap<string, JobDefinition>): JobExecution {
  return {
    id: record.id, name: record.name, status: record.status, scheduledAt: record.scheduledAt, priority: record.priority ?? 0,
    ...(record.startedAt ? { startedAt: record.startedAt } : {}), ...(record.completedAt ? { completedAt: record.completedAt } : {}),
    attempts: record.attempts, ...(record.progress !== undefined ? { progress: record.progress as JobProgress } : {}),
    ...(record.result !== undefined ? { result: record.result } : {}), ...(record.error ? { error: record.error } : {}),
    retryAvailable: canRetry(record, registry),
    ...(record.actorType ? { actor: { type: record.actorType, ...(record.actorId ? { id: record.actorId } : {}) } } : {}),
  }
}

export function createJobTransactionAPI(definitions: readonly JobDefinition[], jobs: Pick<NonNullable<DatabaseAdapter['jobs']>, 'enqueue'> | undefined, admitted?: (executionId: string) => void): JobTransactionAPI | undefined {
  if (!jobs) return undefined
  const registry = new Map(definitions.map(definition => [definition.name, definition]))
  return {
    async enqueue(name, value, options = {}) {
      const definition = registry.get(name)
      if (!definition) throw new OperationError('OPERATION_NOT_FOUND', `Job "${name}" is not registered by this runtime.`)
      const input = JSON.parse(encodeJson(parseJobInput(definition, value), maxInputBytes, 'Job input')) as JsonValue
      const scheduled = options.runAt ?? new Date()
      if (!Number.isFinite(scheduled.getTime())) throw new TypeError('Job scheduled time must be a valid Date.')
      if (options.idempotencyKey !== undefined && (options.idempotencyKey.length < 1 || options.idempotencyKey.length > 200)) throw new RangeError('Job idempotency keys must be 1-200 characters.')
      const id = randomUUID()
      const record = await jobs.enqueue({ id, name, input, scheduledAt: scheduled.toISOString(), priority: jobPriority(options?.priority), maxAttempts: definition.maxAttempts ?? 3,
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}), actorType: 'system' })
      if (record.id === id) admitted?.(id)
      return executionResult(record, registry)
    },
  }
}

export function createJobsAPI(definitions: readonly JobDefinition[], database: DatabaseAdapter | undefined, signal: AbortSignal, logger: Logger,
  execute: <Result>(record: StoredJobExecution, actor: { readonly type: 'user' | 'system'; readonly id?: string }, run: () => Promise<Result>) => Promise<Result>,
  onTerminal?: (record: StoredJobExecution, status: 'succeeded' | 'failed') => Promise<void>,
  onMaintenance?: () => Promise<void>,
  getApp?: () => App,
  contentOptions: { readonly pagination?: PaginationConfig; readonly cursorSecret?: string } = {},
  operator?: () => string | undefined,
): JobsAPI {
  const jobs = database?.jobs
  const store = () => {
    if (!jobs) throw new OperationError('QUEUE_NOT_CONFIGURED', 'Configure a durable Jobs database capability before enqueueing or managing jobs.')
    return jobs
  }
  // Unscoped server calls are trusted. A request must retain its live administrator grant
  // until the execution transition commits, even when called without HTTP.
  const manage = async <T>(work: (store: Pick<NonNullable<DatabaseAdapter['jobs']>, 'get' | 'attempts' | 'retry' | 'requestCancel'>) => Promise<T>) => {
    const user = operator?.()
    if (user === undefined) return work(store())
    if (!database) return work(store())
    return database.transaction(async tx => {
      const current = await tx.accessControl?.getUserAuthorization(user, 'share')
      if (!current?.superAdmin || current.status !== 'active' || !tx.jobs)
        throw new OperationError('RECORD_ACCESS_DENIED', 'Job administration requires an active administrator.')
      return work(tx.jobs)
    })
  }
  const notifyTerminal = async (record: StoredJobExecution, status: 'succeeded' | 'failed') => {
    try { await onTerminal?.(record, status) }
    catch { logger({ level: 'warn', component: 'jobs', event: 'notification.failed', jobId: record.id }) }
  }
  const registry = new Map(definitions.map(definition => [definition.name, definition]))
  const activeJobNames = [...registry.keys()]
  const activeBatches = new Set<ReturnType<JobsAPI['processBatch']>>()
  const toExecution = (record: StoredJobExecution) => executionResult(record, registry)
  const validate = (name: string, value: unknown) => {
    const definition = registry.get(name)
    if (!definition) throw new OperationError('OPERATION_NOT_FOUND', `Job "${name}" is not registered by this runtime.`)
    const parsed = parseJobInput(definition, value)
    return { definition, input: JSON.parse(encodeJson(parsed, maxInputBytes, 'Job input')) as JsonValue }
  }
  const enqueue = async (name: string, value: unknown, runAt?: Date, options?: { priority?: number; executionId?: string; idempotencyKey?: string; actor?: { type: 'user' | 'system'; id?: string } }) => {
    const { definition, input } = validate(name, value)
    if (options?.actor?.type === 'user' && (!options.actor.id || !definition.authorize)) {
      throw new OperationError('INVALID_OPERATION', 'User initiated jobs require a registered authorization check for execution time.')
    }
    const scheduled = runAt ?? new Date()
    if (!Number.isFinite(scheduled.getTime())) throw new TypeError('Job scheduled time must be a valid Date.')
    if (options?.idempotencyKey !== undefined && (options.idempotencyKey.length < 1 || options.idempotencyKey.length > 200)) throw new RangeError('Job idempotency keys must be 1-200 characters.')
    const id = options?.executionId ?? randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new TypeError('Job execution IDs must be UUID v4 values.')
    const accepted = await store().enqueue({ id, name, input, scheduledAt: scheduled.toISOString(), priority: jobPriority(options?.priority), maxAttempts: definition.maxAttempts ?? 3,
      ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}), ...(options?.actor ? { actorType: options.actor.type, ...(options.actor.id ? { actorId: options.actor.id } : {}) } : {}) })
    logger({ level: 'info', component: 'jobs', event: 'enqueued', executionId: accepted.id })
    return toExecution(accepted)
  }
  const createGroup = async (kind: 'batch' | 'chain', items: readonly { name: string; input: unknown }[]) => {
    if (!Array.isArray(items) || items.length < 1 || items.length > 100) throw new RangeError('Job groups require between 1 and 100 jobs.')
    const id = randomUUID(), scheduledAt = new Date().toISOString()
    const records = items.map(item => {
      const { definition, input } = validate(item.name, item.input)
      return { id: randomUUID(), name: definition.name, input, scheduledAt, maxAttempts: definition.maxAttempts ?? 3 }
    })
    await store().createGroup({ id, kind, jobs: records })
    return (await store().getGroup(id))!
  }
  const publicGroup = (group: NonNullable<Awaited<ReturnType<ReturnType<typeof store>['getGroup']>>>) => ({
    id: group.id, status: group.status, total: group.total, queued: group.queued, running: group.running,
    succeeded: group.succeeded, failed: group.failed, cancelled: group.cancelled,
    ...(group.kind === 'chain' ? { completedSteps: group.completedSteps, currentStep: group.currentStep } : {}),
  })
  const runBatch: JobsAPI['processBatch'] = async options => {
    if (signal.aborted || options?.signal?.aborted) return { claimed: 0, completed: 0, failed: 0, leaseLost: 0, schedules: 0 }
    const limit = options?.limit ?? 10, leaseMs = options?.leaseMs ?? 30_000
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Job batch limit must be between 1 and 100.')
    if (!Number.isInteger(leaseMs) || leaseMs < 5000 || leaseMs > 300_000) throw new RangeError('Job lease must be between 5000 and 300000 milliseconds.')
    const databaseJobs = store()
    try { await onMaintenance?.() }
    catch { logger({ level: 'warn', component: 'jobs', event: 'maintenance.failed' }) }
    const schedules = await databaseJobs.processSchedules({ activeNames: activeJobNames, now: new Date().toISOString(), limit, nextRun: (schedule, now) => nextAfter(schedule.recurrence, schedule.timeZone, schedule.dueAt, now) })
    await databaseJobs.pruneExecutions({ before: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(), limit: 100 })
    if (signal.aborted || options?.signal?.aborted) return { claimed: 0, completed: 0, failed: 0, leaseLost: 0, schedules }
    const owner = randomUUID()
    const claimed = await databaseJobs.claim({ owner, limit, leaseMs, activeNames: activeJobNames })
    const executionPromises = claimed.map(async record => {
      const started = performance.now()
      const finish = <T extends 'completed' | 'failed' | 'leaseLost'>(outcome: T, retry = false, code?: string): T => {
        logger({ level: outcome === 'completed' ? 'info' : 'warn', component: 'jobs', event: 'attempt.finished',
          executionId: record.id, attempt: record.attempts, outcome, durationMs: performance.now() - started,
          retryClass: retry ? 'scheduled' : 'none',
          // Handler codes are arbitrary strings. Only publish known failure classes.
          ...(code && { code: ['PROVIDER_TIMEOUT', 'DATABASE_TIMEOUT', 'JOB_TIMEOUT', 'SHUTDOWN', 'CANCELLED', 'DEFINITION_MISSING'].includes(code) ? code : 'JOB_FAILED' }) })
        return outcome
      }
      const definition = registry.get(record.name)
      if (!definition) {
        if (!await databaseJobs.fail({ id: record.id, owner, code: 'DEFINITION_MISSING', message: `Registered handler "${record.name}" is not available in this runtime.` })) return finish('leaseLost')
        return finish('failed', false, 'DEFINITION_MISSING')
      }
      const controller = new AbortController()
      const abort = () => controller.abort(signal.reason)
      const externalAbort = () => controller.abort(options?.signal?.reason)
      signal.addEventListener('abort', abort, { once: true })
      options?.signal?.addEventListener('abort', externalAbort, { once: true })
      if (signal.aborted) abort()
      if (options?.signal?.aborted) externalAbort()
      let lost = false, lastProgressAt = 0, reportedCompletion = false
      let renewing = false
      const heartbeat = setInterval(async () => {
        if (renewing || controller.signal.aborted) return
        renewing = true
        try {
          const ownership = await databaseJobs.heartbeat({ id: record.id, owner, leaseMs })
          if (!ownership.owned) { lost = true; controller.abort(new Error('Job lease ownership was lost.')) }
          else if (ownership.cancelRequested) controller.abort(new Error('Job cancellation was requested.'))
        } catch { logger({ level: 'warn', component: 'jobs', event: 'lease.heartbeat_failed', jobId: record.id }) }
        finally { renewing = false }
      }, Math.min(5000, Math.max(1000, Math.floor(leaseMs / 3))))
      heartbeat.unref?.()
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        const parsedInput = parseJobInput(definition, record.input)
        if (record.actorType === 'user' && !record.actorId) throw new OperationError('RECORD_ACCESS_DENIED', 'The job has no initiating user.')
        const actor = record.actorType === 'user' ? { type: 'user' as const, id: record.actorId! } : { type: 'system' as const }
        const handlerResult = await execute(record, actor, async () => {
          if (actor.type === 'user' && (!definition.authorize || !(await definition.authorize({ input: parsedInput, actor })))) {
            throw new OperationError('INVALID_OPERATION', 'The initiating user is no longer authorized to run this job.')
          }
          if (controller.signal.aborted) throw controller.signal.reason
          const handlerRun = definition.run({
            input: parsedInput,
            get app() {
              if (!getApp) throw new OperationError('INVALID_CONFIG', 'Job requires an application worker.')
              return getApp()
            },
            ctx: {
              executionId: record.id, attempt: record.attempts,
              signal: controller.signal, idempotencyKey: record.id, actor,
              async reportProgress(progress) {
                  if (controller.signal.aborted) throw controller.signal.reason
                  validateProgress(progress)
                  const now = Date.now()
                  // Admit one completion report even when a short job finishes inside the throttle window.
                  if (now - lastProgressAt < 1000 && (progress.percent !== 100 || reportedCompletion)) return
                  if (progress.percent === 100) reportedCompletion = true
                  lastProgressAt = now
                  if (!(await databaseJobs.progress({ id: record.id, owner, progress: JSON.parse(encodeJson(progress, maxProgressBytes, 'Job progress')) as JsonValue }))) {
                    lost = true; controller.abort(new Error('Job lease ownership was lost.')); throw controller.signal.reason
                  }
              },
            },
          })
          return definition.timeoutMs === undefined ? handlerRun : Promise.race([
            handlerRun,
            new Promise<never>((_resolve, reject) => {
              timeout = setTimeout(() => {
                const error = new JobError('The job exceeded its configured execution time limit.', { code: 'JOB_TIMEOUT', retryable: false })
                controller.abort(error)
                reject(error)
              }, definition.timeoutMs)
              timeout.unref?.()
            }),
          ])
        })
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Job cancelled.')
        let result = handlerResult
        if (definition.result) {
          try { result = definition.result.parse(handlerResult) }
          catch (cause) { throw new OperationError('JOB_RESULT_VALIDATION_ERROR', 'The handler result did not pass its registered schema.', { cause }) }
        }
        const resultJson = JSON.parse(encodeJson(result ?? null, maxResultBytes, 'Job result')) as JsonValue
        if (lost) return finish('leaseLost')
        if (!await databaseJobs.complete({ id: record.id, owner, result: resultJson })) return finish('leaseLost')
        await notifyTerminal(record, 'succeeded')
        return finish('completed')
      } catch (error) {
        if (lost) return finish('leaseLost')
        const message = safeError(error)
        const partial: { result?: JsonValue } = {}
        if (error instanceof JobError && error.options.result !== undefined) {
          try { partial.result = JSON.parse(encodeJson(error.options.result, maxResultBytes, 'Job result')) as JsonValue }
          catch { logger({ level: 'warn', component: 'jobs', event: 'result.invalid' }) }
        }
        // A concurrent shutdown must not reclassify a handler error or deadline as an interruption.
        if (controller.signal.aborted && error === controller.signal.reason &&
            ((signal.aborted && error === signal.reason) || (options?.signal?.aborted && error === options.signal.reason))) {
          const retryAt = record.attemptsInBudget < record.maxAttempts && record.attempts < 100 ? new Date(Date.now() + 1000).toISOString() : undefined
          if (!await databaseJobs.fail({ id: record.id, owner, code: 'SHUTDOWN', message: 'Execution stopped during runner shutdown.', ...(retryAt ? { retryAt } : partial) })) return finish('leaseLost')
          return finish('failed', !!retryAt, 'SHUTDOWN')
        }
        if (controller.signal.aborted && String(controller.signal.reason).includes('cancellation was requested')) {
          if (!await databaseJobs.fail({ id: record.id, owner, code: 'CANCELLED', message: 'Job cancelled cooperatively.', ...partial })) return finish('leaseLost')
          return finish('failed', false, 'CANCELLED')
        }
        // Handler authors opt in only after considering idempotency and external side effects.
        const retryable = error instanceof JobError && error.options.retryable === true
        const retryAt = retryable && record.attemptsInBudget < record.maxAttempts && record.attempts < 100 ? new Date(Date.now() + Math.min(300_000, 1000 * (2 ** (record.attemptsInBudget - 1)))).toISOString() : undefined
        const reported = error instanceof JobError ? error.options.code : error instanceof OperationError ? error.code : undefined
        const code = reported && /^[a-zA-Z][\w.-]{0,79}$/.test(reported) ? reported : 'JOB_FAILED'
        if (!await databaseJobs.fail({ id: record.id, owner, code, message, ...(retryAt ? { retryAt } : partial) })) return finish('leaseLost')
        if (!retryAt) await notifyTerminal(record, 'failed')
        return finish('failed', !!retryAt, code)
      } finally {
        if (timeout) clearTimeout(timeout)
        clearInterval(heartbeat)
        signal.removeEventListener('abort', abort)
        options?.signal?.removeEventListener('abort', externalAbort)
      }
    })
    const settled = await Promise.allSettled(executionPromises)
    const outcomes = settled.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    return { claimed: claimed.length, completed: outcomes.filter(item => item === 'completed').length,
      failed: outcomes.filter(item => item === 'failed').length, leaseLost: outcomes.filter(item => item === 'leaseLost').length, schedules }
  }
  return {
    enqueue: (name, input, options) => enqueue(name, input, options?.runAt, options),
    async batch(items) { return publicGroup(await createGroup('batch', items)) },
    async chain(items) { return publicGroup(await createGroup('chain', items)) as import('./jobs.js').JobChain },
    async getBatch(id) { const group = await store().getGroup(id); return group?.kind === 'batch' ? publicGroup(group) : null },
    async getChain(id) { const group = await store().getGroup(id); return group?.kind === 'chain' ? publicGroup(group) as import('./jobs.js').JobChain : null },
    schedule: (name, input, runAt, options) => enqueue(name, input, runAt, options),
    async get(id) {
      const databaseJobs = store()
      const record = await databaseJobs.get(id)
      return record ? { ...toExecution(record), attemptHistory: await databaseJobs.attempts(id) } : null
    },
    async list<const P extends Pagination | undefined = undefined>(options?: { readonly pagination?: P; readonly status?: import('./jobs.js').JobStatus }): Promise<Paginated<JobExecution, P>> {
      const plan = normalizePagination(options?.pagination, contentOptions.pagination)
      const result = await store().list({ pagination: plan, ...(contentOptions.cursorSecret ? { cursorSecret: contentOptions.cursorSecret } : {}), ...(options?.status ? { status: options.status } : {}) })
      return { results: result.rows.map(toExecution), pagination: result.pagination as PaginationResult<P> }
    },
    cancel: id => manage(db => db.requestCancel(id)),
    retry: id => manage(async db => {
      const current = await db.get(id)
      if (!current || !canRetry(current, registry)) {
        throw new OperationError('INVALID_OPERATION', 'This job cannot be retried. Reconcile any uncertain content operation before starting another transfer.')
      }
      const record = await db.retry(id, current.attempts)
      if (!record) throw new OperationError('INVALID_OPERATION', 'Only failed jobs can be retried.')
      return { ...toExecution(record), attemptHistory: await db.attempts(id) }
    }),
    async createSchedule(input) {
      const { definition, input: payload } = validate(input.name, input.input)
      const timeZone = input.timeZone ?? (await database?.localization?.read())?.defaultSchedulingTimeZone ?? 'UTC'
      validateTimeZone(timeZone)
      const recurrence = normalizeRecurrence(input)
      const now = new Date().toISOString()
      const schedule = await store().createSchedule({ id: randomUUID(), name: definition.name, input: payload, recurrence, timeZone, overlap: input.overlap ?? 'skip', maxAttempts: definition.maxAttempts ?? 3, nextRunAt: nextOccurrence(recurrence, timeZone, now) })
      return { ...schedule, recurrence, ...(recurrence.kind === 'interval' ? { everyMs: recurrence.everyMs } : { cron: recurrence.cron }), active: true as const }
    },
    setScheduleActive: (id, active) => store().setScheduleActive(id, active),
    async updateSchedule(id, input) {
      const current = (await store().listSchedules()).find(item => item.id === id)
      if (!current) return false
      const definition = registry.get(current.name)
      if (!definition) throw new OperationError('OPERATION_NOT_FOUND', `Scheduled job "${current.name}" is not registered by this runtime.`)
      const timeZone = input.timeZone ?? current.timeZone
      if (input.timeZone !== undefined) validateTimeZone(input.timeZone)
      const payload = input.input === undefined ? undefined : validate(current.name, input.input).input
      const recurrence = input.everyMs !== undefined || input.cron !== undefined
        ? normalizeRecurrence(input)
        : input.timeZone !== undefined && current.recurrence.kind === 'calendar' ? current.recurrence : undefined
      const nextRunAt = recurrence ? nextOccurrence(recurrence, timeZone, new Date().toISOString()) : undefined
      return store().updateSchedule(id, { ...(payload === undefined ? {} : { input: payload }), ...(recurrence && nextRunAt ? { recurrence, nextRunAt } : {}),
        ...(input.timeZone === undefined ? {} : { timeZone }), ...(input.overlap === undefined ? {} : { overlap: input.overlap }), ...(recurrence ? { maxAttempts: definition.maxAttempts ?? 3 } : {}) })
    },
    cancelSchedule: id => store().cancelSchedule(id),
    listSchedules: () => store().listSchedules(),
    async processBatch(options) {
      // Shutdown can begin while the store is still acquiring a lease.
      const batch = runBatch(options)
      activeBatches.add(batch)
      try { return await batch }
      finally { activeBatches.delete(batch) }
    },
    async drain(timeoutMs = 5000) {
      if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30_000) throw new RangeError('Job drain timeout must be between 0 and 30000 milliseconds.')
      if (!activeBatches.size || timeoutMs === 0) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([Promise.allSettled([...activeBatches]), new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs) })])
      } finally { clearTimeout(timer) }
    },
  }
}

function encodeJson(value: unknown, limit: number, label: string): string {
  let encoded: string | undefined
  try { encoded = JSON.stringify(value) } catch { throw new TypeError(`${label} must be JSON serializable.`) }
  if (encoded === undefined || new TextEncoder().encode(encoded).byteLength > limit) throw new RangeError(`${label} must fit within ${limit} bytes.`)
  return encoded
}

function validateTimeZone(timeZone: string): void {
  try { new Intl.DateTimeFormat('en', { timeZone }) }
  catch { throw new RangeError(`Unknown schedule time zone "${timeZone}".`) }
}

function normalizeRecurrence(input: { readonly everyMs?: number; readonly cron?: string }): JobRecurrence {
  if ((input.everyMs === undefined) === (input.cron === undefined)) throw new TypeError('Choose exactly one schedule recurrence: everyMs or cron.')
  if (input.everyMs !== undefined) {
    if (!Number.isInteger(input.everyMs) || input.everyMs < 1000 || input.everyMs > 31_536_000_000) throw new RangeError('Job schedules must recur every 1 second to 365 days.')
    return { kind: 'interval', everyMs: input.everyMs }
  }
  const cron = input.cron!.trim()
  if (!cron || cron.length > 120) throw new RangeError('Calendar recurrence must be a non-empty cron expression of at most 120 characters.')
  return { kind: 'calendar', cron }
}

function nextOccurrence(recurrence: JobRecurrence, timeZone: string, after: string): string {
  if (recurrence.kind === 'interval') return new Date(Date.parse(after) + recurrence.everyMs).toISOString()
  try { return CronExpressionParser.parse(recurrence.cron, { currentDate: after, tz: timeZone }).next().toDate().toISOString() }
  catch (error) { throw new RangeError(`Invalid calendar recurrence: ${error instanceof Error ? error.message : 'expression could not be parsed.'}`) }
}

function nextAfter(recurrence: JobRecurrence, timeZone: string, dueAt: string, now: string): string {
  if (recurrence.kind === 'interval') {
    const due = Date.parse(dueAt), observed = Date.parse(now)
    const ticks = Math.max(1, Math.floor((observed - due) / recurrence.everyMs) + 1)
    return new Date(due + ticks * recurrence.everyMs).toISOString()
  }
  return nextOccurrence(recurrence, timeZone, now)
}

function validateProgress(value: JobProgress): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Job progress must be an object.')
  if (value.percent !== undefined && (!Number.isFinite(value.percent) || value.percent < 0 || value.percent > 100)) throw new RangeError('Job progress percent must be between 0 and 100.')
  if (value.phase !== undefined && (typeof value.phase !== 'string' || value.phase.length > 160)) throw new RangeError('Job progress phase must be at most 160 characters.')
  encodeJson(value, maxProgressBytes, 'Job progress')
}

function safeError(error: unknown): string {
  if (error instanceof JobError) return error.message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 1000)
  if (error instanceof OperationError) return `${error.code}: The operation could not be completed.`
  return 'The job handler failed. Detailed error text was omitted.'
}

import { randomUUID } from 'node:crypto'
import type { DatabaseAdapter } from '../../../runtime/src/database/types.js'
import type { StoredJobExecution } from './persistence.js'
import { JobError } from './jobs.js'
import type { JobDefinition, JobExecution, JobProgress, JobRecurrence, JobsAPI } from './jobs.js'
import type { JobTransactionAPI } from './jobs.js'
import { parseJobInput } from './jobs.js'
import type { JsonValue } from '../../../runtime/src/types.js'
import { OperationError } from '../../../runtime/src/errors.js'
import type { Logger } from '../../../runtime/src/logging.js'
import { CronExpressionParser } from 'cron-parser'

const maxInputBytes = 64 * 1024
const maxProgressBytes = 8 * 1024
const maxResultBytes = 32 * 1024

export function createJobTransactionAPI(definitions: readonly JobDefinition[], jobs: Pick<NonNullable<DatabaseAdapter['jobs']>, 'enqueue'> | undefined): JobTransactionAPI | undefined {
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
      const record = await jobs.enqueue({ id: randomUUID(), name, input, scheduledAt: scheduled.toISOString(), maxAttempts: definition.maxAttempts ?? 3,
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}), actorType: 'system' })
      return { id: record.id, name: record.name, status: record.status, scheduledAt: record.scheduledAt, attempts: record.attempts,
        ...(record.progress !== undefined ? { progress: record.progress as JobProgress } : {}), ...(record.actorType ? { actor: { type: record.actorType } } : {}) }
    },
  }
}

export function createJobsAPI(definitions: readonly JobDefinition[], database: DatabaseAdapter | undefined, signal: AbortSignal, logger: Logger,
  execute: <Result>(record: StoredJobExecution, actor: { readonly type: 'user' | 'system'; readonly id?: string }, run: () => Promise<Result>) => Promise<Result>,
  onTerminal?: (record: StoredJobExecution, status: 'succeeded' | 'failed') => Promise<void>,
  onMaintenance?: () => Promise<void>,
): JobsAPI {
  const jobs = database?.jobs
  const store = () => {
    if (!jobs) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This runtime has no durable job store.')
    return jobs
  }
  const notifyTerminal = async (record: StoredJobExecution, status: 'succeeded' | 'failed') => {
    try { await onTerminal?.(record, status) }
    catch { logger({ level: 'warn', component: 'jobs', event: 'notification.failed', jobId: record.id }) }
  }
  const registry = new Map(definitions.map(definition => [definition.name, definition]))
  const activeExecutions = new Set<Promise<string>>()
  const toExecution = (record: StoredJobExecution): JobExecution => ({
    id: record.id, name: record.name, status: record.status, scheduledAt: record.scheduledAt,
    ...(record.startedAt ? { startedAt: record.startedAt } : {}), ...(record.completedAt ? { completedAt: record.completedAt } : {}),
    attempts: record.attempts, ...(record.progress !== undefined ? { progress: record.progress as JobProgress } : {}),
    ...(record.result !== undefined ? { result: record.result } : {}), ...(record.error ? { error: record.error } : {}),
    retryAvailable: registry.get(record.name)?.manualRetry !== false,
    ...(record.actorType ? { actor: { type: record.actorType, ...(record.actorId ? { id: record.actorId } : {}) } } : {}),
  })
  const validate = (name: string, value: unknown) => {
    const definition = registry.get(name)
    if (!definition) throw new OperationError('OPERATION_NOT_FOUND', `Job "${name}" is not registered by this runtime.`)
    const parsed = parseJobInput(definition, value)
    return { definition, input: JSON.parse(encodeJson(parsed, maxInputBytes, 'Job input')) as JsonValue }
  }
  const enqueue = async (name: string, value: unknown, runAt?: Date, options?: { executionId?: string; idempotencyKey?: string; actor?: { type: 'user' | 'system'; id?: string } }) => {
    const { definition, input } = validate(name, value)
    if (options?.actor?.type === 'user' && (!options.actor.id || !definition.authorize)) {
      throw new OperationError('INVALID_OPERATION', 'User initiated jobs require a registered authorization check for execution time.')
    }
    const scheduled = runAt ?? new Date()
    if (!Number.isFinite(scheduled.getTime())) throw new TypeError('Job scheduled time must be a valid Date.')
    if (options?.idempotencyKey !== undefined && (options.idempotencyKey.length < 1 || options.idempotencyKey.length > 200)) throw new RangeError('Job idempotency keys must be 1-200 characters.')
    const id = options?.executionId ?? randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new TypeError('Job execution IDs must be UUID v4 values.')
    return toExecution(await store().enqueue({ id, name, input, scheduledAt: scheduled.toISOString(), maxAttempts: definition.maxAttempts ?? 3,
      ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}), ...(options?.actor ? { actorType: options.actor.type, ...(options.actor.id ? { actorId: options.actor.id } : {}) } : {}) }))
  }
  const processBatch: JobsAPI['processBatch'] = async options => {
    if (signal.aborted || options?.signal?.aborted) return { claimed: 0, completed: 0, failed: 0, leaseLost: 0, schedules: 0 }
    const limit = options?.limit ?? 10, leaseMs = options?.leaseMs ?? 30_000
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Job batch limit must be between 1 and 100.')
    if (!Number.isInteger(leaseMs) || leaseMs < 3000 || leaseMs > 300_000) throw new RangeError('Job lease must be between 3000 and 300000 milliseconds.')
    const databaseJobs = store()
    try { await onMaintenance?.() }
    catch { logger({ level: 'warn', component: 'jobs', event: 'maintenance.failed' }) }
    const schedules = await databaseJobs.processSchedules({ now: new Date().toISOString(), limit, nextRun: (schedule, now) => nextAfter(schedule.recurrence, schedule.timeZone, schedule.dueAt, now) })
    await databaseJobs.pruneExecutions({ before: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(), limit: 100 })
    if (signal.aborted || options?.signal?.aborted) return { claimed: 0, completed: 0, failed: 0, leaseLost: 0, schedules }
    const owner = randomUUID()
    const claimed = await databaseJobs.claim({ owner, limit, leaseMs })
    const executionPromises = claimed.map(async record => {
      const definition = registry.get(record.name)
      if (!definition) {
        await databaseJobs.fail({ id: record.id, owner, code: 'DEFINITION_MISSING', message: `Registered handler "${record.name}" is not available in this runtime.` })
        return 'failed' as const
      }
      const controller = new AbortController()
      const abort = () => controller.abort(signal.reason)
      const externalAbort = () => controller.abort(options?.signal?.reason)
      signal.addEventListener('abort', abort, { once: true })
      options?.signal?.addEventListener('abort', externalAbort, { once: true })
      if (signal.aborted) abort()
      if (options?.signal?.aborted) externalAbort()
      let lost = false, lastProgressAt = 0
      const heartbeat = setInterval(async () => {
        try {
          const ownership = await databaseJobs.heartbeat({ id: record.id, owner, leaseMs })
          if (!ownership.owned) { lost = true; controller.abort(new Error('Job lease ownership was lost.')) }
          else if (ownership.cancelRequested) controller.abort(new Error('Job cancellation was requested.'))
        } catch { /* The lease will expire and another runner will recover this attempt. */ }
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
          const handlerRun = definition.run({ input: parsedInput, executionId: record.id, attempt: record.attempts,
            signal: controller.signal, idempotencyKey: record.id, actor, async reportProgress(progress) {
              if (controller.signal.aborted) throw controller.signal.reason
              validateProgress(progress)
              const now = Date.now()
              if (now - lastProgressAt < 1000) return
              lastProgressAt = now
              if (!(await databaseJobs.progress({ id: record.id, owner, progress: JSON.parse(encodeJson(progress, maxProgressBytes, 'Job progress')) as JsonValue }))) {
                lost = true; controller.abort(new Error('Job lease ownership was lost.')); throw controller.signal.reason
              }
            },
          })
          return definition.timeoutMs === undefined ? handlerRun : Promise.race([
            handlerRun,
            new Promise<never>((_resolve, reject) => {
              timeout = setTimeout(() => {
                const error = new JobError('The job exceeded its configured execution time limit.', { code: 'JOB_TIMEOUT', retryable: true })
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
          catch { throw new OperationError('JOB_RESULT_VALIDATION_ERROR', 'The handler result did not pass its registered schema.') }
        }
        const resultJson = JSON.parse(encodeJson(result ?? null, maxResultBytes, 'Job result')) as JsonValue
        if (lost) return 'leaseLost' as const
        if (!await databaseJobs.complete({ id: record.id, owner, result: resultJson })) return 'leaseLost' as const
        await notifyTerminal(record, 'succeeded')
        return 'completed' as const
      } catch (error) {
        if (lost) return 'leaseLost' as const
        const message = safeError(error)
        const partial: { result?: JsonValue } = {}
        if (error instanceof JobError && error.options.result !== undefined) {
          try { partial.result = JSON.parse(encodeJson(error.options.result, maxResultBytes, 'Job result')) as JsonValue }
          catch { logger({ level: 'warn', component: 'jobs', event: 'result.invalid' }) }
        }
        if (controller.signal.aborted && (signal.aborted || options?.signal?.aborted)) {
          const retryAt = record.attemptsInBudget < record.maxAttempts && record.attempts < 100 ? new Date(Date.now() + 1000).toISOString() : undefined
          await databaseJobs.fail({ id: record.id, owner, code: 'SHUTDOWN', message: 'Execution stopped during runner shutdown.', ...(retryAt ? { retryAt } : partial) })
          return 'failed' as const
        }
        if (controller.signal.aborted && String(controller.signal.reason).includes('cancellation was requested')) {
          await databaseJobs.fail({ id: record.id, owner, code: 'CANCELLED', message: 'Job cancelled cooperatively.', ...partial })
          return 'failed' as const
        }
        const retryable = error instanceof JobError ? error.options.retryable : !(error instanceof OperationError)
        const retryAt = retryable && record.attemptsInBudget < record.maxAttempts && record.attempts < 100 ? new Date(Date.now() + Math.min(300_000, 1000 * (2 ** (record.attemptsInBudget - 1)))).toISOString() : undefined
        const code = error instanceof JobError ? error.options.code ?? 'JOB_FAILED' : error instanceof OperationError ? error.code : 'JOB_FAILED'
        if (!await databaseJobs.fail({ id: record.id, owner, code, message, ...(retryAt ? { retryAt } : partial) })) return 'leaseLost' as const
        if (!retryAt) await notifyTerminal(record, 'failed')
        return 'failed' as const
      } finally {
        if (timeout) clearTimeout(timeout)
        clearInterval(heartbeat)
        signal.removeEventListener('abort', abort)
        options?.signal?.removeEventListener('abort', externalAbort)
      }
    })
    for (const promise of executionPromises) activeExecutions.add(promise)
    const settled = await Promise.allSettled(executionPromises)
    for (const promise of executionPromises) activeExecutions.delete(promise)
    const outcomes = settled.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    return { claimed: claimed.length, completed: outcomes.filter(item => item === 'completed').length,
      failed: outcomes.filter(item => item === 'failed').length, leaseLost: outcomes.filter(item => item === 'leaseLost').length, schedules }
  }
  return {
    enqueue: (name, input, options) => enqueue(name, input, undefined, options),
    schedule: (name, input, runAt, options) => enqueue(name, input, runAt, options),
    async get(id) {
      const databaseJobs = store()
      const record = await databaseJobs.get(id)
      return record ? { ...toExecution(record), attemptHistory: await databaseJobs.attempts(id) } : null
    },
    async list(options) {
      const limit = options?.limit ?? 50
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Job history page limit must be between 1 and 100.')
      return (await store().list({ limit, ...(options?.before ? { before: options.before } : {}), ...(options?.status ? { status: options.status } : {}) })).map(toExecution)
    },
    cancel: id => store().requestCancel(id),
    async retry(id) {
      const current = await store().get(id)
      const definition = current ? registry.get(current.name) : undefined
      if (!current || current.status !== 'failed' || !definition || definition.manualRetry === false) {
        throw new OperationError('INVALID_OPERATION', 'This job cannot be retried. Reconcile any uncertain content operation before starting another transfer.')
      }
      const record = await store().retry(id)
      if (!record) throw new OperationError('INVALID_OPERATION', 'Only failed jobs can be retried.')
      return toExecution(record)
    },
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
    processBatch,
    async drain(timeoutMs = 5000) {
      if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30_000) throw new RangeError('Job drain timeout must be between 0 and 30000 milliseconds.')
      if (!activeExecutions.size || timeoutMs === 0) return
      await Promise.race([Promise.allSettled([...activeExecutions]).then(() => undefined), new Promise<void>(resolve => setTimeout(resolve, timeoutMs))])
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

import type { JobDefinition, JobProgress } from '../../../runtime/src/types.js'
import { OperationError } from '../../../runtime/src/errors.js'

/** Defines a trusted background handler. Definitions contain server code and must never be supplied by an editor. */
export function defineJob<Input, Result = import('../../../runtime/src/types.js').JsonValue>(definition: JobDefinition<Input, Result>): JobDefinition<Input, Result> {
  if (!/^[a-z][a-z0-9._-]{1,119}$/.test(definition.name)) {
    throw new TypeError('Job names must be stable lowercase identifiers of 2-120 characters.')
  }
  if (definition.maxAttempts !== undefined && (!Number.isInteger(definition.maxAttempts) || definition.maxAttempts < 1 || definition.maxAttempts > 10)) {
    throw new RangeError('Job maxAttempts must be between 1 and 10.')
  }
  if (definition.timeoutMs !== undefined && (!Number.isInteger(definition.timeoutMs) || definition.timeoutMs < 10 || definition.timeoutMs > 86_400_000)) {
    throw new RangeError('Job timeoutMs must be between 10 milliseconds and 24 hours.')
  }
  if (typeof definition.input?.parse !== 'function' || definition.result !== undefined && typeof definition.result.parse !== 'function' || typeof definition.run !== 'function') {
    throw new TypeError('A job requires an input parser and a trusted run handler.')
  }
  return Object.freeze({ ...definition, maxAttempts: definition.maxAttempts ?? 3 })
}

export type { JobDefinition, JobHandlerContext, JobInputSchema, JobProgress } from '../../../runtime/src/types.js'

/** Use this error to choose whether a handler failure is retried or becomes terminal immediately. */
export class JobError extends Error {
  constructor(message: string, readonly options: { readonly code?: string; readonly retryable: boolean; readonly result?: import('../../../runtime/src/types.js').JsonValue }) {
    super(message)
    this.name = 'JobError'
  }
}

export interface JobEnqueueOptions {
  /** Stable execution identity supplied by trusted server integrations that pre-register private artifacts. */
  readonly executionId?: string
  readonly runAt?: Date
  readonly idempotencyKey?: string
  readonly actor?: { readonly type: 'user' | 'system'; readonly id?: string }
}

/** Transaction-bound job writes for trusted lifecycle hooks. Enqueue is committed or rolled back with the surrounding operation. */
export interface JobTransactionAPI {
  enqueue(name: string, input: unknown, options?: { readonly runAt?: Date; readonly idempotencyKey?: string }): Promise<JobExecution>
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface JobExecution {
  readonly id: string
  readonly name: string
  readonly status: JobStatus
  readonly scheduledAt: string
  readonly startedAt?: string
  readonly completedAt?: string
  readonly attempts: number
  readonly progress?: JobProgress
  readonly result?: import('../../../runtime/src/types.js').JsonValue
  readonly error?: { readonly code: string; readonly message: string }
  readonly actor?: { readonly type: 'user' | 'system'; readonly id?: string }
  /** False when the registered operation cannot be replayed safely after failure. */
  readonly retryAvailable?: boolean
  readonly attemptHistory?: readonly JobAttempt[]
}

export interface JobAttempt {
  readonly attempt: number
  readonly startedAt: string
  readonly finishedAt?: string
  readonly status: 'running' | 'succeeded' | 'retrying' | 'failed' | 'cancelled' | 'lease_lost'
  readonly error?: { readonly code: string; readonly message: string }
}

export interface JobScheduleInput {
  readonly name: string
  readonly input: unknown
  /** Elapsed-time recurrence. Missed intervals coalesce to one invocation and retain the original cadence. */
  readonly everyMs?: number
  /** Wall-clock recurrence. Uses cron-parser's timezone-aware calendar iteration. */
  readonly cron?: string
  readonly timeZone?: string
  readonly overlap?: 'allow' | 'skip'
}

export type JobRecurrence =
  | { readonly kind: 'interval'; readonly everyMs: number }
  | { readonly kind: 'calendar'; readonly cron: string }

export interface JobsAPI {
  enqueue(name: string, input: unknown, options?: JobEnqueueOptions): Promise<JobExecution>
  schedule(name: string, input: unknown, runAt: Date, options?: Omit<JobEnqueueOptions, 'runAt'>): Promise<JobExecution>
  get(executionId: string): Promise<JobExecution | null>
  list(options?: { readonly limit?: number; readonly before?: string; readonly status?: JobStatus }): Promise<readonly JobExecution[]>
  cancel(executionId: string): Promise<boolean>
  retry(executionId: string): Promise<JobExecution>
  createSchedule(input: JobScheduleInput): Promise<{ readonly id: string; readonly nextRunAt: string; readonly active: true }>
  setScheduleActive(scheduleId: string, active: boolean): Promise<boolean>
  updateSchedule(scheduleId: string, input: { readonly input?: unknown; readonly everyMs?: number; readonly cron?: string; readonly timeZone?: string; readonly overlap?: 'allow' | 'skip' }): Promise<boolean>
  cancelSchedule(scheduleId: string): Promise<boolean>
  listSchedules(): Promise<readonly JobSchedule[]>
  processBatch(options?: { readonly limit?: number; readonly leaseMs?: number; readonly signal?: AbortSignal }): Promise<{ readonly claimed: number; readonly completed: number; readonly failed: number; readonly leaseLost: number; readonly schedules: number }>
  drain(timeoutMs?: number): Promise<void>
}

export interface JobSchedule {
  readonly id: string
  readonly name: string
  readonly recurrence: JobRecurrence
  /** Present for elapsed-time schedules; retained for existing interval consumers. */
  readonly everyMs?: number
  readonly cron?: string
  readonly timeZone: string
  readonly overlap: 'allow' | 'skip'
  readonly active: boolean
  readonly nextRunAt: string
  readonly lastRunAt?: string
}

export function jobInputError(name: string, error: unknown): OperationError {
  return new OperationError('QUERY_VALIDATION_ERROR', `Input for job "${name}" is invalid${error instanceof Error ? `: ${error.message}` : '.'}`)
}

export function parseJobInput<Input>(definition: JobDefinition<Input>, value: unknown): Input {
  try { return definition.input.parse(value) }
  catch (error) { throw jobInputError(definition.name, error) }
}

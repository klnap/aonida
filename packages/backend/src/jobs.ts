import type { JobDefinition, JobProgress } from './types.js'
import { OperationError } from './errors.js'

/** Defines a trusted background handler. Definitions contain server code and must never be supplied by an editor. */
export function defineJob<Input, Result = import('./types.js').JsonValue>(definition: JobDefinition<Input, Result>): JobDefinition<Input, Result> {
  if (!/^[a-z][a-z0-9._-]{1,119}$/.test(definition.name)) {
    throw new TypeError('Job names must be stable lowercase identifiers of 2-120 characters.')
  }
  if (definition.maxAttempts !== undefined && (!Number.isInteger(definition.maxAttempts) || definition.maxAttempts < 1 || definition.maxAttempts > 10)) {
    throw new RangeError('Job maxAttempts must be between 1 and 10.')
  }
  if (typeof definition.input?.parse !== 'function' || typeof definition.run !== 'function') {
    throw new TypeError('A job requires an input parser and a trusted run handler.')
  }
  return Object.freeze({ ...definition, maxAttempts: definition.maxAttempts ?? 3 })
}

export type { JobDefinition, JobHandlerContext, JobInputSchema, JobProgress } from './types.js'

/** Use this error to choose whether a handler failure is retried or becomes terminal immediately. */
export class JobError extends Error {
  constructor(message: string, readonly options: { readonly code?: string; readonly retryable: boolean }) {
    super(message)
    this.name = 'JobError'
  }
}

export interface JobEnqueueOptions {
  readonly runAt?: Date
  readonly idempotencyKey?: string
  readonly actor?: { readonly type: 'user' | 'system'; readonly id?: string }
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
  readonly result?: import('./types.js').JsonValue
  readonly error?: { readonly code: string; readonly message: string }
  readonly actor?: { readonly type: 'user' | 'system'; readonly id?: string }
}

export interface JobScheduleInput {
  readonly name: string
  readonly input: unknown
  /** Fixed interval in milliseconds. Ticks are anchored to createdAt in UTC; missed ticks are skipped. */
  readonly everyMs: number
  readonly timeZone?: string
  readonly overlap?: 'allow' | 'skip'
}

export interface JobsAPI {
  enqueue(name: string, input: unknown, options?: JobEnqueueOptions): Promise<JobExecution>
  schedule(name: string, input: unknown, runAt: Date, options?: Omit<JobEnqueueOptions, 'runAt'>): Promise<JobExecution>
  get(executionId: string): Promise<JobExecution | null>
  list(options?: { readonly limit?: number; readonly before?: string; readonly status?: JobStatus }): Promise<readonly JobExecution[]>
  cancel(executionId: string): Promise<boolean>
  retry(executionId: string): Promise<JobExecution>
  createSchedule(input: JobScheduleInput): Promise<{ readonly id: string; readonly nextRunAt: string; readonly active: true }>
  setScheduleActive(scheduleId: string, active: boolean): Promise<boolean>
  updateSchedule(scheduleId: string, input: { readonly input?: unknown; readonly everyMs?: number; readonly timeZone?: string; readonly overlap?: 'allow' | 'skip' }): Promise<boolean>
  cancelSchedule(scheduleId: string): Promise<boolean>
  listSchedules(): Promise<readonly JobSchedule[]>
  processBatch(options?: { readonly limit?: number; readonly leaseMs?: number; readonly signal?: AbortSignal }): Promise<{ readonly claimed: number; readonly completed: number; readonly failed: number; readonly leaseLost: number; readonly schedules: number }>
  drain(timeoutMs?: number): Promise<void>
}

export interface JobSchedule {
  readonly id: string
  readonly name: string
  readonly everyMs: number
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

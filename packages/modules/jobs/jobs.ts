import type { JsonValue } from 'aonida/models'
import { ValidationError, validationIssuesFrom } from "aonida/errors"
import type { Pagination, Paginated } from '@aonida/sdk/contracts'

/** Defines a trusted background handler. Definitions contain server code and must never be supplied by an editor. */
export function Job<Input, Result = JsonValue, const Name extends string = string>(
  definition: JobDefinition<Input, Result> & { readonly name: Name },
) {
  // These durable native names predate dotted camelCase and identify existing queued work.
  const persisted = ['content-transfer.import', 'content-transfer.export', 'cms.content-release.execute']
  if (typeof definition.name !== 'string' || definition.name.length > 120 ||
      (!persisted.includes(definition.name) && !/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(definition.name))) {
    throw new TypeError('Job names must be dotted camelCase identifiers of at most 120 characters.')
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

/** Job input and optional result contracts use Zod schemas. */
export type JobInputSchema<Output> = import('zod').ZodType<Output>

export interface JobProgress {
  readonly percent?: number
  readonly phase?: string
  readonly metadata?: Readonly<Record<string, JsonValue>>
}

export interface JobHandlerContext {
  readonly executionId: string
  readonly attempt: number
  readonly signal: AbortSignal
  /** Stable across automatic retries. Handlers should pass this to external systems that support idempotency. */
  readonly idempotencyKey: string
  readonly actor: { readonly type: 'user' | 'system'; readonly id?: string }
  reportProgress(progress: JobProgress): Promise<void>
}

export type Job<Input = unknown, Result = JsonValue | void> = JobDefinition<Input, Result>
export interface JobDefinition<Input = unknown, Result = JsonValue | void> {
  readonly name: string
  readonly input: JobInputSchema<Input>
  /** Optional result parser. Without it, the runtime still enforces JSON serialization and size bounds. */
  readonly result?: JobInputSchema<Result>
  readonly maxAttempts?: number
  /** Failed executions marked false require a fresh execution instead of manual retry. */
  readonly manualRetry?: boolean
  /** Cooperative handler deadline. A timed-out handler is abandoned by the runner after its signal is aborted. */
  readonly timeoutMs?: number
  /** Opt a registered handler into administrator supplied schedule inputs. */
  readonly dashboard?: { readonly input?: boolean }
  /** Recheck a user actor's current authority immediately before execution. */
  readonly authorize?: (context: { readonly input: Input; readonly actor: { readonly type: 'user'; readonly id: string } }) => Promise<boolean>
  readonly run: (context: { readonly input: Input; readonly app: import('aonida/internal').App; readonly ctx: JobHandlerContext }) => Promise<Result>
}

/** Use this error to choose whether a handler failure is retried or becomes terminal immediately. */
export class JobError extends Error {
  constructor(message: string, readonly options: ErrorOptions & { readonly code?: string; readonly retryable: boolean; readonly result?: import("aonida/models").JsonValue }) {
    super(message, options)
    this.name = 'JobError'
  }
}

export interface JobEnqueueOptions {
  /** Stable execution identity supplied by trusted server integrations that pre-register private artifacts. */
  readonly executionId?: string
  /** Integer from 0 to 10. Each point gives due work a one-minute ordering advantage. */
  readonly priority?: number
  readonly runAt?: Date
  readonly idempotencyKey?: string
  readonly actor?: { readonly type: 'user' | 'system'; readonly id?: string }
}

/** Transaction-bound job writes for trusted lifecycle hooks. Enqueue is committed or rolled back with the surrounding operation. */
export interface JobTransactionAPI {
  enqueue(name: string, input: unknown, options?: Pick<JobEnqueueOptions, 'runAt' | 'priority' | 'idempotencyKey'>): Promise<JobExecution>
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface JobExecution {
  readonly id: string
  readonly name: string
  readonly status: JobStatus
  readonly scheduledAt: string
  readonly priority?: number
  readonly startedAt?: string
  readonly completedAt?: string
  readonly attempts: number
  readonly progress?: JobProgress
  readonly result?: import("aonida/models").JsonValue
  readonly error?: { readonly code: string; readonly message: string }
  readonly actor?: { readonly type: 'user' | 'system'; readonly id?: string }
  /** Whether a manual retry is currently permitted. Reconcile external effects before replay. */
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
  batch(items: readonly { readonly name: string; readonly input: unknown }[]): Promise<JobBatch>
  chain(items: readonly { readonly name: string; readonly input: unknown }[]): Promise<JobChain>
  getBatch(id: string): Promise<JobBatch | null>
  getChain(id: string): Promise<JobChain | null>
  schedule(name: string, input: unknown, runAt: Date, options?: Omit<JobEnqueueOptions, 'runAt'>): Promise<JobExecution>
  get(executionId: string): Promise<JobExecution | null>
  list<const P extends Pagination | undefined = undefined>(options?: { readonly pagination?: P; readonly status?: JobStatus }): Promise<Paginated<JobExecution, P>>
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

export interface JobBatch { readonly id: string; readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'; readonly total: number; readonly queued: number; readonly running: number; readonly succeeded: number; readonly failed: number; readonly cancelled: number }
export interface JobChain extends JobBatch { readonly completedSteps: number; readonly currentStep: number }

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

export function jobInputError(name: string, error: unknown): ValidationError {
  const validationIssues = validationIssuesFrom(error)
  const first = validationIssues[0]
  return new ValidationError(`Input for job "${name}" is invalid.`, {
    cause: error, validationIssues,
    ...(first ? { validation: { path: first.path, reason: 'invalid', literalMessage: first.message } } : {}),
  })
}

export function parseJobInput<Input>(definition: JobDefinition<Input>, value: unknown): Input {
  try { return definition.input.parse(value) }
  catch (error) { throw jobInputError(definition.name, error) }
}

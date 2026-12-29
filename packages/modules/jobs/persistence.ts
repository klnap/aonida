import type { JsonValue } from 'aonida/models'
import type { JobRecurrence } from './jobs.js'
import type { NormalizedPagination } from 'aonida/models/pagination'

export interface StoredJobExecution {
  readonly id: string
  readonly name: string
  readonly input: JsonValue
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  readonly scheduledAt: string
  readonly priority?: number
  readonly startedAt?: string
  readonly completedAt?: string
  readonly attempts: number
  readonly attemptsInBudget: number
  readonly maxAttempts: number
  readonly progress?: JsonValue
  readonly result?: JsonValue
  readonly error?: { readonly code: string; readonly message: string }
  readonly actorType?: 'user' | 'system'
  readonly actorId?: string
}

export interface StoredJobAttempt {
  readonly attempt: number
  readonly startedAt: string
  readonly finishedAt?: string
  readonly status: 'running' | 'succeeded' | 'retrying' | 'failed' | 'cancelled' | 'lease_lost'
  readonly error?: { readonly code: string; readonly message: string }
}

export interface JobsDatabaseOperations {
  /** Persistent-process evidence. `expiresAt` is the lease boundary used by Doctor to detect stale workers. */
  registerWorker(input: { id: string; leaseMs: number }): Promise<void>
  unregisterWorker(id: string): Promise<void>
  probeQueue?(): Promise<void>
  queueProgress?(activeNames: readonly string[], thresholdSeconds: number): Promise<{
    oldestDueSeconds: number | null
    overdueCount: number
    capped: boolean
    lastSuccess: string | null
  }>
  workerStatus(): Promise<{ readonly active: number; readonly stale: number }>
  createGroup(input: { id: string; kind: 'batch' | 'chain'; jobs: readonly { id: string; name: string; input: JsonValue; scheduledAt: string; maxAttempts: number }[] }): Promise<void>
  getGroup(id: string): Promise<{ id: string; kind: 'batch' | 'chain'; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'; total: number; queued: number; running: number; succeeded: number; failed: number; cancelled: number; completedSteps: number; currentStep: number } | null>
  enqueue(input: { id: string; name: string; input: JsonValue; scheduledAt: string; priority?: number; maxAttempts: number; idempotencyKey?: string; actorType?: 'user' | 'system'; actorId?: string }): Promise<StoredJobExecution>
  get(id: string): Promise<StoredJobExecution | null>
  getByIdempotencyKey?(name: string, key: string): Promise<StoredJobExecution | null>
  attempts(id: string): Promise<readonly StoredJobAttempt[]>
  list(input: { pagination: NormalizedPagination; cursorSecret?: string; status?: StoredJobExecution['status'] }): Promise<{ readonly rows: readonly StoredJobExecution[]; readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput> }>
  requestCancel(id: string): Promise<boolean>
  retry(id: string, expectedAttempts?: number): Promise<StoredJobExecution | null>
  claim(input: { activeNames?: readonly string[]; owner: string; limit: number; leaseMs: number }): Promise<readonly (StoredJobExecution & { readonly leaseOwner: string })[]>
  /** Lock the current delivery until its transaction commits. Attempts increase on every claim. */
  fence?(id: string, attempt: number): Promise<boolean>
  heartbeat(input: { id: string; owner: string; leaseMs: number }): Promise<{ readonly owned: boolean; readonly cancelRequested: boolean }>
  progress(input: { id: string; owner: string; progress: JsonValue }): Promise<boolean>
  complete(input: { id: string; owner: string; result: JsonValue | null }): Promise<boolean>
  fail(input: { id: string; owner: string; code: string; message: string; retryAt?: string; result?: JsonValue }): Promise<boolean>
  createSchedule(input: { id: string; name: string; input: JsonValue; recurrence: JobRecurrence; timeZone: string; overlap: 'allow' | 'skip'; maxAttempts: number; nextRunAt: string }): Promise<{ id: string; nextRunAt: string }>
  setScheduleActive(id: string, active: boolean): Promise<boolean>
  updateSchedule(id: string, input: { input?: JsonValue; recurrence?: JobRecurrence; timeZone?: string; overlap?: 'allow' | 'skip'; maxAttempts?: number; nextRunAt?: string }): Promise<boolean>
  cancelSchedule(id: string): Promise<boolean>
  listSchedules(): Promise<readonly { id: string; name: string; recurrence: JobRecurrence; timeZone: string; overlap: 'allow' | 'skip'; active: boolean; nextRunAt: string; lastRunAt?: string }[]>
  processSchedules(input: { activeNames?: readonly string[]; now: string; limit: number; nextRun(schedule: { recurrence: JobRecurrence; timeZone: string; dueAt: string }, now: string): string }): Promise<number>
  pruneExecutions(input: { before: string; limit: number }): Promise<number>
}

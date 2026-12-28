import { z } from 'zod'
import { describe, expect, test, vi } from 'vite-plus/test'
import { Job, JobError } from './jobs.js'
import { createJobsAPI } from './jobs-runtime.js'
import type { Logger } from 'aonida/logging'
import type { DatabaseAdapter } from "aonida/database"

const logger: Logger = () => undefined

describe('Jobs API without a durable store', () => {
  test('keeps composition optional and rejects dispatch with QUEUE_NOT_CONFIGURED', async () => {
    const job = Job<unknown>({
      name: 'test.noStore',
      input: z.object({ value: z.string() }),
      async run() { return { ok: true } },
    })
    const jobs = createJobsAPI([job], undefined, new AbortController().signal, logger, async (_record, _actor, run) => run())

    await expect(jobs.enqueue('test.noStore', { value: 'ok' })).rejects.toMatchObject({ code: 'QUEUE_NOT_CONFIGURED' })
  })
})

test('calculates schedule dates from a fixed clock and validates before storing', async () => {
  const createSchedule = vi.fn(async (input: { id: string; nextRunAt: string }) => ({
    id: input.id, nextRunAt: input.nextRunAt,
  }))
  const job = Job<unknown>({
    name: 'test.schedule',
    input: z.string().trim(),
    async run() { return null },
  })
  // Only the persistence port is simulated. Recurrence, clock and parser handling use the runtime.
  const database = { jobs: { createSchedule } } as unknown as DatabaseAdapter
  const jobs = createJobsAPI([job], database, new AbortController().signal, logger, async (_record, _actor, run) => run())
  const schedule = { name: job.name, input: ' report ' }
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-01-15T07:30:00Z'))
    await expect(jobs.createSchedule({ ...schedule, everyMs: 1000 })).resolves.toMatchObject({
      active: true, everyMs: 1000, nextRunAt: '2026-01-15T07:30:01.000Z',
    })
    await expect(jobs.createSchedule({ ...schedule, cron: '0 9 * * *', timeZone: 'Europe/Warsaw' })).resolves.toMatchObject({
      nextRunAt: '2026-01-15T08:00:00.000Z', cron: '0 9 * * *',
    })
    expect(createSchedule).toHaveBeenNthCalledWith(1, expect.objectContaining({ input: 'report', overlap: 'skip', timeZone: 'UTC' }))
    await expect(jobs.createSchedule({ ...schedule, everyMs: 999 })).rejects.toThrow('1 second to 365 days')
    await expect(jobs.createSchedule({ ...schedule, cron: 'not cron' })).rejects.toThrow('Invalid calendar recurrence')
    await expect(jobs.createSchedule({ ...schedule, everyMs: 1000, timeZone: 'Not/A_Timezone' })).rejects.toThrow('Unknown schedule time zone')
    await expect(jobs.createSchedule({ ...schedule, everyMs: 1000, cron: '0 9 * * *' })).rejects.toThrow('exactly one')
    await expect(jobs.createSchedule({ ...schedule, input: null, everyMs: 1000 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    const maxLengthCron = '0' + ' '.repeat(112) + '9 * * *'
    expect(maxLengthCron).toHaveLength(120)
    await expect(jobs.createSchedule({ ...schedule, cron: maxLengthCron })).resolves.toMatchObject({
      nextRunAt: '2026-01-15T09:00:00.000Z',
    })
    await expect(jobs.createSchedule({ ...schedule, cron: maxLengthCron.replace('  ', '   ') })).rejects.toThrow('at most 120 characters')
    await expect(jobs.createSchedule({ ...schedule, cron: '   ' })).rejects.toThrow('non-empty cron expression')
    expect(createSchedule).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

test('shutdown cannot turn an independent handler failure into permission to retry', async () => {
  const shutdown = new AbortController()
  const fail = vi.fn(async (_failure: unknown) => true)
  const job = Job<unknown>({
    name: 'test.provider', input: z.null(),
    async run() {
      shutdown.abort()
      throw new Error('Uncertain provider response')
    },
  })
  const database = { jobs: {
    processSchedules: async () => 0, pruneExecutions: async () => 0, fail,
    claim: async () => [{ id: 'execution', name: job.name, input: null, attempts: 1, attemptsInBudget: 1, maxAttempts: 3 }],
  } } as unknown as DatabaseAdapter
  const jobs = createJobsAPI([job], database, shutdown.signal, logger, async (_record, _actor, run) => run())
  expect(await jobs.processBatch()).toMatchObject({ failed: 1 })
  expect(fail).toHaveBeenCalledWith(expect.objectContaining({ code: 'JOB_FAILED' }))
  expect(fail.mock.calls[0]?.[0]).not.toHaveProperty('retryAt')
})

test('short jobs persist one completion update without disabling progress throttling or lease fencing', async () => {
  const events: number[] = []
  const complete = vi.fn(async () => true)
  const job = Job<unknown>({
    name: 'test.progress', input: z.null(),
    async run({ ctx }) {
      for (const percent of [0, 25, 50, 100, 100, 100]) await ctx.reportProgress({ percent })
      return null
    },
  })
  let ownsLease = true
  const database = { jobs: {
    processSchedules: async () => 0, pruneExecutions: async () => 0, complete,
    claim: async () => [{ id: 'execution', name: job.name, input: null, attempts: 1, attemptsInBudget: 1, maxAttempts: 1 }],
    progress: async ({ progress: { percent } }: { progress: { percent: number } }) => {
      events.push(percent)
      return ownsLease || percent !== 100
    },
  } } as unknown as DatabaseAdapter
  const jobs = createJobsAPI([job], database, new AbortController().signal, logger, async (_record, _actor, run) => run())
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    expect(await jobs.processBatch()).toMatchObject({ completed: 1 })
    expect(events).toEqual([0, 100])
    ownsLease = false
    expect(await jobs.processBatch()).toMatchObject({ completed: 0, leaseLost: 1 })
    expect(events).toEqual([0, 100, 0, 100])
    expect(complete).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

test.each([
  ['PROVIDER_TIMEOUT', 'PROVIDER_TIMEOUT'],
  ['DATABASE_TIMEOUT', 'DATABASE_TIMEOUT'],
  ['PRIVATE_TOKEN_MARKER', 'JOB_FAILED'],
])('job admission and attempts expose only a bounded failure class for %s', async (code, expected) => {
  const events: Parameters<Logger>[0][] = []
  const id = crypto.randomUUID()
  let attempts = 0
  const job = Job<unknown>({ name: 'test.retry', input: z.string(),
    async run() {
      if (attempts === 1) throw new JobError('private-marker', { code, retryable: true, cause: Error('private-marker') })
      return null
    } })
  const database = { jobs: {
    enqueue: async () => ({ id, name: job.name, status: 'queued', attempts: 0 }),
    processSchedules: async () => 0, pruneExecutions: async () => 0,
    claim: async () => [{ id, name: job.name, input: 'private-marker', attempts: ++attempts, attemptsInBudget: attempts, maxAttempts: 2 }],
    fail: async () => true, complete: async () => true,
  } } as unknown as DatabaseAdapter
  const jobs = createJobsAPI([job], database, new AbortController().signal, entry => events.push(entry),
    async (_record, _actor, run) => run())
  await jobs.enqueue(job.name, 'private-marker')
  expect(await jobs.processBatch()).toMatchObject({ failed: 1 })
  expect(await jobs.processBatch()).toMatchObject({ completed: 1 })
  expect(events).toMatchObject([
    { event: 'enqueued', executionId: id },
    { event: 'attempt.finished', executionId: id, attempt: 1, outcome: 'failed', retryClass: 'scheduled', code: expected },
    { event: 'attempt.finished', executionId: id, attempt: 2, outcome: 'completed', retryClass: 'none' },
  ])
  expect(JSON.stringify(events)).not.toMatch(/private-marker|PRIVATE_TOKEN_MARKER/)
})

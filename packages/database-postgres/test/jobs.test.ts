import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { createRuntime, defineJob } from '@aonida/backend'
import { postgres } from '../src/index.js'
import { postgresJobs } from '../src/jobs.js'
import { jobsSchemaStatements } from '../src/jobs-schema.js'
import { createOrm, databaseOf } from '../src/orm/index.js'
import { migrate } from '../src/migrations.js'
import { playgroundMigrations, withDatabase } from './support.js'

async function withJobs<T>(run: (jobs: ReturnType<typeof postgresJobs>, sql: import('bun').SQL) => Promise<T>): Promise<T> {
  return withDatabase(async (url, sql) => {
    for (const statement of jobsSchemaStatements) await sql.unsafe(statement)
    const orm = await createOrm({ url, maxConnections: 8 })
    const db = databaseOf(orm.em)
    try { return await run(postgresJobs(query => db.execute(query), callback => db.transaction(tx => callback(query => tx.execute(query))), sql), sql) }
    finally { await orm.close() }
  })
}

const row = (jobs: ReturnType<typeof postgresJobs>, id = randomUUID()) => jobs.enqueue({ id, name: 'test.rebuild', input: { value: 1 }, scheduledAt: new Date().toISOString(), maxAttempts: 3 })

describe('PostgreSQL jobs', () => {
  test('applies the app-owned forward migration on a fresh isolated database', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const tables = await sql.unsafe(`SELECT to_regclass('public.cms_job_execution') AS executions,
        to_regclass('public.cms_job_attempt') AS attempts, to_regclass('public.cms_job_schedule') AS schedules`) as { executions: string | null; attempts: string | null; schedules: string | null }[]
      expect(tables[0]?.executions).toBe('cms_job_execution')
      expect(tables[0]?.attempts).toBe('cms_job_attempt')
      expect(tables[0]?.schedules).toBe('cms_job_schedule')
    })
  })

  test('public runtime validates input, executes a registered handler, and reports progress', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const job = defineJob({
        name: 'test.runtime', maxAttempts: 1,
        input: { parse(value: unknown) { if (!value || typeof value !== 'object' || !('amount' in value) || typeof value.amount !== 'number') throw new TypeError('amount must be numeric'); return value as { amount: number } } },
        async run({ input, reportProgress }) { await reportProgress({ percent: 50, phase: 'processing' }); return { total: input.amount * 2 } },
      })
      const runtime = await createRuntime({ models: [], modules: [{ id: 'jobs-test', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        await expect(runtime.jobs.enqueue('test.runtime', { amount: 'invalid' })).rejects.toThrow('amount must be numeric')
        const queued = await runtime.jobs.enqueue('test.runtime', { amount: 21 })
        expect(queued.status).toBe('queued')
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1 })
        expect(await runtime.jobs.get(queued.id)).toMatchObject({ status: 'succeeded', result: { total: 42 }, progress: { percent: 50, phase: 'processing' } })
        const history = await runtime.jobs.list({ status: 'succeeded' })
        expect(history.map(item => item.id)).toContain(queued.id)
      } finally { await runtime.close() }
    })
  })

  test('terminal failures can be retried explicitly and queued work can be cancelled', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      let runs = 0
      const job = defineJob({ name: 'test.retry', maxAttempts: 1, input: { parse: value => value as {} }, async run() { runs++; if (runs === 1) throw new Error('first attempt fails'); return { ok: true } } })
      const runtime = await createRuntime({ models: [], modules: [{ id: 'retry-test', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        const failed = await runtime.jobs.enqueue('test.retry', {})
        await runtime.jobs.processBatch({ limit: 1 })
        expect((await runtime.jobs.get(failed.id))?.status).toBe('failed')
        await runtime.jobs.retry(failed.id)
        await runtime.jobs.processBatch({ limit: 1 })
        expect(await runtime.jobs.get(failed.id)).toMatchObject({ status: 'succeeded', attempts: 2 })
        const cancelled = await runtime.jobs.enqueue('test.retry', {})
        expect(await runtime.jobs.cancel(cancelled.id)).toBe(true)
        expect((await runtime.jobs.get(cancelled.id))?.status).toBe('cancelled')
      } finally { await runtime.close() }
    })
  })

  test('running handlers receive cooperative cancellation', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const job = defineJob({ name: 'test.cooperative-cancel', maxAttempts: 2, input: { parse: value => value as {} },
        async run({ signal }) { await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); return { ended: 'cooperatively' } },
      })
      const runtime = await createRuntime({ models: [], modules: [{ id: 'cancel-test', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        const queued = await runtime.jobs.enqueue('test.cooperative-cancel', {})
        const processing = runtime.jobs.processBatch({ limit: 1, leaseMs: 5000 })
        const deadline = Date.now() + 3000
        while ((await runtime.jobs.get(queued.id))?.status !== 'running' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
        expect((await runtime.jobs.get(queued.id))?.status).toBe('running')
        expect(await runtime.jobs.cancel(queued.id)).toBe(true)
        await processing
        expect((await runtime.jobs.get(queued.id))?.status).toBe('cancelled')
      } finally { await runtime.close() }
    })
  })

  test('claims due work once across independent concurrent runners', async () => {
    await withJobs(async jobs => {
      await Promise.all(Array.from({ length: 10 }, () => row(jobs)))
      const [left, right] = await Promise.all([
        jobs.claim({ owner: 'worker-a', limit: 6, leaseMs: 30_000 }),
        jobs.claim({ owner: 'worker-b', limit: 6, leaseMs: 30_000 }),
      ])
      expect(left.length + right.length).toBe(10)
      expect(new Set([...left, ...right].map(item => item.id)).size).toBe(10)
    })
  })

  test('rejects stale worker writes and recovers an expired lease as a new attempt', async () => {
    await withJobs(async (jobs, sql) => {
      const created = await row(jobs)
      await jobs.claim({ owner: 'worker-old', limit: 1, leaseMs: 5000 })
      expect(await jobs.progress({ id: created.id, owner: 'worker-old', progress: { percent: 5 } })).toBe(true)
      await sql.unsafe('UPDATE cms_job_execution SET lease_until = clock_timestamp() - interval \'1 second\' WHERE id = $1', [created.id])
      const [recovered] = await jobs.claim({ owner: 'worker-new', limit: 1, leaseMs: 5000 })
      expect(recovered?.attempts).toBe(2)
      expect(await jobs.complete({ id: created.id, owner: 'worker-old', result: null })).toBe(false)
      expect(await jobs.progress({ id: created.id, owner: 'worker-old', progress: { percent: 99 } })).toBe(false)
      const attempts = await sql.unsafe('SELECT status FROM cms_job_attempt WHERE execution_id = $1 ORDER BY attempt', [created.id]) as { status: string }[]
      expect(attempts.map(item => item.status)).toEqual(['lease_lost', 'running'])
    })
  })

  test('deduplicates idempotency keys and supports cooperative cancellation', async () => {
    await withJobs(async jobs => {
      const id = randomUUID()
      const first = await jobs.enqueue({ id, name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 2, idempotencyKey: 'same-request' })
      const duplicate = await jobs.enqueue({ id: randomUUID(), name: 'test.rebuild', input: { ignored: true }, scheduledAt: new Date().toISOString(), maxAttempts: 2, idempotencyKey: 'same-request' })
      expect(duplicate.id).toBe(first.id)
      expect(await jobs.requestCancel(first.id)).toBe(true)
      expect((await jobs.get(first.id))?.status).toBe('cancelled')
    })
  })

  test('recurring scheduling skips missed ticks and never duplicates a tick', async () => {
    await withJobs(async (jobs, sql) => {
      const schedule = await jobs.createSchedule({ id: randomUUID(), name: 'test.rebuild', input: {}, everyMs: 1000, timeZone: 'UTC', overlap: 'skip', maxAttempts: 2 })
      expect(await jobs.updateSchedule(schedule.id, { everyMs: 2000, timeZone: 'America/New_York', overlap: 'allow' })).toBe(true)
      expect((await jobs.listSchedules()).find(item => item.id === schedule.id)).toMatchObject({ everyMs: 2000, timeZone: 'America/New_York', overlap: 'allow' })
      await sql.unsafe('UPDATE cms_job_schedule SET next_run_at = clock_timestamp() - interval \'1 hour\' WHERE id = $1', [schedule.id])
      expect(await jobs.processSchedules({ now: new Date().toISOString(), limit: 10 })).toBe(1)
      expect(await jobs.processSchedules({ now: new Date().toISOString(), limit: 10 })).toBe(0)
      const executions = await sql.unsafe('SELECT id FROM cms_job_execution WHERE schedule_id = $1', [schedule.id]) as { id: string }[]
      expect(executions).toHaveLength(1)
      const [stored] = await sql.unsafe('SELECT next_run_at FROM cms_job_schedule WHERE id = $1', [schedule.id]) as { next_run_at: Date }[]
      expect(new Date(stored!.next_run_at).getTime()).toBeGreaterThan(Date.now() - 1000)
    })
  })
})

import { createAppServices, normalizePagination, Job, JobError } from 'aonida/internal'
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vite-plus/test'
import { jobContracts } from '../../packages/aonida/postgres-test/testing/job-contracts.js'
import type { JobRecurrence } from 'aonida/internal'
import { postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { postgresJobs } from "../../packages/modules/jobs/postgres/jobs.js"
import { jobsSchemaStatements } from "../../packages/modules/jobs/postgres/jobs-schema.js"
import { createOrm, databaseOf } from '../../packages/aonida/src/database/postgres/orm/index.js'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { playgroundMigrations, pruneDuringRetry, withDatabase } from '../../tooling/testing/postgres/support.js'
import type { TestSQL } from '../../tooling/testing/postgres/support.js'

async function withJobs<T>(run: (jobs: ReturnType<typeof postgresJobs>, sql: TestSQL, queryCount: () => number) => Promise<T>): Promise<T> {
  return withDatabase(async (url, sql) => {
    for (const statement of jobsSchemaStatements) await sql.unsafe(statement)
    const orm = await createOrm({ url, maxConnections: 8 })
    const db = databaseOf(orm.em)
    let queries = 0
    const jobs = postgresJobs(query => db.execute(query), callback => db.transaction(tx => callback(query => {
      queries++
      return tx.execute(query)
    })))
    try { return await run(jobs, sql, () => queries) }
    finally { await orm.close() }
  })
}

const row = (jobs: ReturnType<typeof postgresJobs>, id = randomUUID()) => jobs.enqueue({ id, name: 'test.rebuild', input: { value: 1 }, scheduledAt: new Date().toISOString(), maxAttempts: 3 })

describe('PostgreSQL jobs', () => {
  test('progress counts only due registered attempts independently of worker liveness and success', async () => {
    await withJobs(async (jobs, sql) => {
      const probe = () => jobs.queueProgress!(['test.rebuild'], 600)
      expect(await probe()).toEqual({ oldestDueSeconds: null, overdueCount: 0, capped: false, lastSuccess: null })
      await jobs.registerWorker({ id: randomUUID(), leaseMs: 30000 })
      const group = randomUUID()
      await sql`INSERT INTO public.cms_job_group (id, kind, total, queued) VALUES (${group}, 'chain', 2, 2)`
      await sql`INSERT INTO public.cms_job_execution
          (id, job_name, input, status, scheduled_at, max_attempts, attempts_in_budget, cancel_requested, lease_until, group_kind, group_id, group_step)
        SELECT gen_random_uuid(), CASE WHEN n = 8 THEN 'unregistered' ELSE 'test.rebuild' END, '{}',
          CASE WHEN n IN (2,3) THEN 'running' WHEN n = 4 THEN 'cancelled' ELSE 'queued' END,
          now() + CASE WHEN n IN (5,6) THEN interval '1 hour' ELSE interval '-2 hours' END,
          3, CASE WHEN n = 6 THEN 1 WHEN n = 9 THEN 3 ELSE 0 END, n = 7,
          CASE WHEN n = 2 THEN now() - interval '1 hour' WHEN n = 3 THEN now() + interval '1 hour' END,
          CASE WHEN n = 1 THEN 'chain' END, CASE WHEN n = 1 THEN ${group}::uuid END, CASE WHEN n = 1 THEN 1 END
        FROM generate_series(1,9) n`
      const late = await probe()
      expect(late).toMatchObject({ overdueCount: 1, capped: false, lastSuccess: null })
      expect(late.oldestDueSeconds).toBeGreaterThanOrEqual(3600)
      expect(late.oldestDueSeconds).toBeLessThan(3610)
      expect(await jobs.workerStatus()).toMatchObject({ active: 1 })
      await sql`INSERT INTO public.cms_job_execution (id, job_name, input, status, scheduled_at, completed_at, max_attempts)
        VALUES (gen_random_uuid(), 'test.rebuild', '{}', 'succeeded', now(), now(), 3)`
      expect(await probe()).toMatchObject({ overdueCount: 1, lastSuccess: expect.any(String) })
      expect(await sql`SELECT count(*)::int AS count FROM public.cms_job_attempt`).toEqual([{ count: 0 }])
      await sql`UPDATE public.cms_job_execution SET status = 'succeeded', completed_at = now()
        WHERE status = 'running' AND lease_until < now()`
      await row(jobs)
      expect(await probe()).toMatchObject({ overdueCount: 0, oldestDueSeconds: expect.any(Number), lastSuccess: expect.any(String) })
      await sql`INSERT INTO public.cms_job_execution (id, job_name, input, status, scheduled_at, max_attempts)
        SELECT gen_random_uuid(), 'test.rebuild', '{}', 'queued', now() - interval '1 hour', 3 FROM generate_series(1,1001)`
      expect(await probe()).toMatchObject({ overdueCount: 1000, capped: true })
    })
  })

  test('a restarted chain retries only preview and commits one notification', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const calls: string[] = []
      const job = Job({
        name: 'test.pipeline', maxAttempts: 1, input: jobContracts.pipeline,
        async run({ input, ctx }) {
          calls.push(input.step)
          if (input.step === 'preview' && ctx.attempt === 1) throw new Error('forced failure')
          return { step: input.step, key: ctx.idempotencyKey }
        },
      })
      const open = () => createAppServices({ models: [], modules: [{ name: 'pipeline', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const first = await open()
      const steps = ['metadata', 'thumbnail', 'preview', 'notify']
      const chain = await first.jobs.chain(steps.map(step => ({ name: job.name, input: { step } })))
      const members = () => sql`SELECT id, result, attempts FROM cms_job_execution WHERE group_id = ${chain.id} ORDER BY group_step`
      try {
        for (let i = 0; i < 3; i++) await first.jobs.processBatch()
        expect(await first.jobs.getChain(chain.id)).toMatchObject({ status: 'failed', completedSteps: 2, currentStep: 2 })
      } finally { await first.close() }
      const before = await members()
      const restarted = await open()
      try {
        const failed = String(before[2]!.id)
        const retries = await Promise.allSettled([restarted.jobs.retry(failed), restarted.jobs.retry(failed)])
        expect(retries.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        for (let i = 0; i < 3; i++) await restarted.jobs.processBatch()
        expect(await restarted.jobs.getChain(chain.id)).toMatchObject({ status: 'succeeded', completedSteps: 4, currentStep: 4 })
        const after = await members()
        expect(after.slice(0, 2)).toEqual(before.slice(0, 2))
        expect(after.map(row => row.id)).toEqual(before.map(row => row.id))
        expect(after.map(row => row.attempts)).toEqual([1, 1, 2, 1])
        expect(after[2]!.result).toEqual({ step: 'preview', key: failed })
        expect(calls).toEqual(['metadata', 'thumbnail', 'preview', 'preview', 'notify'])
      } finally { await restarted.close() }
    })
  })

  test('selects due work by bounded priority before limiting, with stable ties and ageing', async () => {
    await withJobs(async (jobs, sql) => {
      const [clock] = await sql.unsafe('SELECT statement_timestamp() AS now')
      const now = new Date(String(clock!.now)).getTime()
      const enqueue = (id: string, priority: number, offset: number) => jobs.enqueue({
        id, priority, name: 'test.rebuild', input: {}, maxAttempts: 1, scheduledAt: new Date(now + offset).toISOString(),
      })
      const ids = Array.from({ length: 5 }, () => randomUUID()).sort()
      await enqueue(ids[1]!, 1, -1000)
      await enqueue(ids[0]!, 1, -1000)
      await enqueue(ids[2]!, 10, 60000)
      await enqueue(ids[3]!, 3, 0)
      await enqueue(ids[4]!, 0, -660000)
      for (const id of [ids[4], ids[3], ids[0], ids[1]]) {
        const picked = await jobs.claim({ owner: 'priority', limit: 1, leaseMs: 30000 })
        expect(picked.map(item => item.id)).toEqual([id])
      }
      expect(await jobs.claim({ owner: 'priority', limit: 1, leaseMs: 30000 })).toEqual([])
      expect(await jobs.get(ids[2]!)).toMatchObject({ priority: 10, status: 'queued' })
    })
  })

  test('retry restores only failure-blocked successors and preserves failed attempts', async () => {
    await withJobs(async jobs => {
      const ids = Array.from({ length: 4 }, () => randomUUID())
      const group = randomUUID()
      await jobs.createGroup({ id: group, kind: 'chain', jobs: ids.map(id => ({
        id, name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1,
      })) })
      const owner = 'chain'
      const claim = () => jobs.claim({ owner, limit: 1, leaseMs: 30000 })
      await claim()
      await jobs.complete({ id: ids[0]!, owner, result: { stored: true } })
      await claim()
      expect(await jobs.requestCancel(ids[3]!)).toBe(true)
      await jobs.fail({ id: ids[1]!, owner, code: 'FAILED', message: 'failed' })
      const attempts = await jobs.attempts(ids[1]!)
      expect(await jobs.retry(ids[1]!, 0)).toBeNull()
      const retries = await Promise.all([jobs.retry(ids[1]!, 1), jobs.retry(ids[1]!, 1)])
      expect(retries.filter(Boolean)).toHaveLength(1)
      expect(await jobs.attempts(ids[1]!)).toEqual(attempts)
      expect(await jobs.get(ids[0]!)).toMatchObject({ status: 'succeeded', result: { stored: true } })
      expect(await jobs.get(ids[2]!)).toMatchObject({ status: 'queued' })
      expect(await jobs.get(ids[3]!)).toMatchObject({ status: 'cancelled' })
      expect(await claim()).toMatchObject([{ id: ids[1], attempts: 2 }])
    })
  })
  test('applies the app-owned forward migration on a fresh isolated database', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const tables = await sql.unsafe(`SELECT to_regclass('public.cms_job_execution') AS executions,
        to_regclass('public.cms_job_attempt') AS attempts, to_regclass('public.cms_job_schedule') AS schedules,
        to_regclass('public.cms_job_worker') AS workers`) as { executions: string | null; attempts: string | null; schedules: string | null; workers: string | null }[]
      expect(tables[0]?.executions).toBe('cms_job_execution')
      expect(tables[0]?.attempts).toBe('cms_job_attempt')
      expect(tables[0]?.schedules).toBe('cms_job_schedule')
      expect(tables[0]?.workers).toBe('cms_job_worker')
    })
  })

  test('tracks worker heartbeat, expiry and graceful unregister independently of job execution', async () => {
    await withJobs(async (jobs, sql) => {
      const activeId = randomUUID(), staleId = randomUUID()
      expect(await jobs.workerStatus()).toEqual({ active: 0, stale: 0 })
      await jobs.registerWorker({ id: activeId, leaseMs: 30_000 })
      expect(await jobs.workerStatus()).toEqual({ active: 1, stale: 0 })
      await jobs.registerWorker({ id: staleId, leaseMs: 30_000 })
      await sql.unsafe(`UPDATE public.cms_job_worker SET started_at = clock_timestamp() - interval '3 minutes', heartbeat_at = clock_timestamp() - interval '2 minutes', expires_at = clock_timestamp() - interval '1 minute' WHERE id = $1`, [staleId])
      expect(await jobs.workerStatus()).toEqual({ active: 1, stale: 1 })
      await jobs.unregisterWorker(activeId)
      expect(await jobs.workerStatus()).toEqual({ active: 0, stale: 1 })
      await jobs.registerWorker({ id: staleId, leaseMs: 30_000 })
      expect(await jobs.workerStatus()).toEqual({ active: 1, stale: 0 })
      await jobs.unregisterWorker(staleId)
      expect(await jobs.workerStatus()).toEqual({ active: 0, stale: 0 })
    })
  })

  test('transaction-bound job registration rolls back with its content transaction', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const runtime = await createAppServices({ models: [], database: postgres({ url, maxConnections: 4 }) })
      const id = randomUUID()
      try {
        await expect(runtime.database!.transaction(async transaction => {
          if (!transaction.jobs) throw new Error('transactional job store is unavailable')
          await transaction.jobs.enqueue({ id, name: 'test.transactional', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1 })
          throw new Error('force operation rollback')
        })).rejects.toThrow('force operation rollback')
        const rows = await sql.unsafe('SELECT id FROM public.cms_job_execution WHERE id = $1', [id])
        expect(rows).toHaveLength(0)
      } finally { await runtime.close() }
    })
  })

  test('public runtime validates input, executes a registered handler, and reports progress', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const job = Job({
        name: 'test.runtime', maxAttempts: 1,
        input: jobContracts.amount,
        async run({ input, ctx: { reportProgress } }) { await reportProgress({ percent: 50, phase: 'processing' }); return { total: input.amount * 2 } },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'jobsTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        await expect(runtime.jobs.enqueue('test.runtime', { amount: 'invalid' })).rejects.toMatchObject({ validationIssues: [{ path: 'amount', code: 'invalid_type' }] })
        const runAt = new Date(Date.now() + 60_000)
        const deferred = await runtime.jobs.enqueue('test.runtime', { amount: 7 }, { runAt })
        expect(deferred.scheduledAt).toBe(runAt.toISOString())
        expect(await runtime.jobs.processBatch()).toMatchObject({ claimed: 0 })
        expect(await runtime.jobs.get(deferred.id)).toMatchObject({ status: 'queued', retryAvailable: false, attempts: 0 })
        const queued = await runtime.jobs.enqueue('test.runtime', { amount: 21 })
        expect(queued.status).toBe('queued')
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1 })
        expect(await runtime.jobs.get(queued.id)).toMatchObject({ status: 'succeeded', retryAvailable: false, result: { total: 42 }, progress: { percent: 50, phase: 'processing' } })
        const history = await runtime.jobs.list({ status: 'succeeded' })
        expect(history.results.map(item => item.id)).toContain(queued.id)
      } finally { await runtime.close() }
    })
  })

  test('restarts with an explicit legacy conversion and rejects unknown versions before invoking a handler', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const name = 'test.settle'
      const effects: number[] = []
      const open = <Input>(job: ReturnType<typeof Job<Input>>) => createAppServices({
        models: [], modules: [{ name: 'settlement', jobs: [job] }], database: postgres({ url, maxConnections: 4 }),
      })
      const old = await open(Job({ name, input: jobContracts.legacy, async run() { throw Error('producer only') } }))
      let first: string
      let delayed: string
      try {
        first = (await old.jobs.enqueue(name, { amount: 25 })).id
        delayed = (await old.jobs.schedule(name, { amount: 40 }, new Date(Date.now() + 60_000))).id
      } finally { await old.close() }
      const future = Job({ name, input: jobContracts.future, async run({ input }) {
        effects.push(input.cents)
        return null
      } })
      const producer = await open(future)
      let unsupported: string
      try {
        unsupported = (await producer.jobs.enqueue(name, { version: 3, cents: 100 })).id
      } finally { await producer.close() }
      await sql.unsafe(`UPDATE public.cms_job_execution SET scheduled_at = clock_timestamp() - interval '1 second' WHERE id = $1`, [delayed!])
      const absent = await createAppServices({ models: [], modules: [], database: postgres({ url, maxConnections: 4 }) })
      try {
        expect(await absent.jobs.processBatch({ limit: 3 })).toMatchObject({ claimed: 0, completed: 0, failed: 0 })
        expect(await absent.jobs.get(first!)).toMatchObject({ status: 'queued', attempts: 0, name, attemptHistory: [] })
        expect(await absent.jobs.get(delayed!)).toMatchObject({ status: 'queued', attempts: 0, name, attemptHistory: [] })
      } finally { await absent.close() }
      const worker = await open(Job({ name, input: jobContracts.compatible, async run({ input }) {
        effects.push(input.cents)
        return { cents: input.cents }
      } }))
      try {
        const current = await worker.jobs.enqueue(name, { version: 2, cents: 50 })
        expect(await worker.jobs.processBatch({ limit: 4 })).toMatchObject({ claimed: 4, completed: 3, failed: 1 })
        expect(await worker.jobs.get(first!)).toMatchObject({ status: 'succeeded', result: { cents: 25 } })
        expect(await worker.jobs.get(delayed!)).toMatchObject({ status: 'succeeded', result: { cents: 40 } })
        expect(await worker.jobs.get(current.id)).toMatchObject({ status: 'succeeded', result: { cents: 50 } })
        expect(await worker.jobs.get(unsupported!)).toMatchObject({ status: 'failed', attempts: 1, error: { code: 'VALIDATION_FAILED' } })
        expect(await worker.jobs.processBatch()).toMatchObject({ claimed: 0 })
        expect([...effects].sort((a, b) => a - b)).toEqual([25, 40, 50])
      } finally { await worker.close() }
      const restored = await open(future)
      const peer = await open(future)
      try {
        expect(await restored.jobs.processBatch()).toMatchObject({ claimed: 0 })
        const retries = await Promise.allSettled([restored.jobs.retry(unsupported!), peer.jobs.retry(unsupported!)])
        expect(retries.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        const batches = await Promise.all([restored.jobs.processBatch(), peer.jobs.processBatch()])
        expect(batches.reduce((sum, batch) => sum + batch.completed, 0)).toBe(1)
        expect(await restored.jobs.get(unsupported!)).toMatchObject({ status: 'succeeded', attempts: 2 })
        expect(effects.filter(value => value === 100)).toHaveLength(1)
      } finally { await Promise.all([restored.close(), peer.close()]) }
    })
  })

  test('registered result schemas reject invalid handler output before persistence', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      let runs = 0
      const job = Job({ name: 'test.resultSchema', maxAttempts: 1,
        input: jobContracts.empty,
        result: jobContracts.total,
        async run() { runs++; return { total: 'not numeric' } as unknown as { total: number } },
      })
      const open = () => createAppServices({ models: [], modules: [{ name: 'resultSchemaTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const runtime = await open()
      let id: string
      try {
        const queued = await runtime.jobs.enqueue('test.resultSchema', {})
        id = queued.id
        await runtime.jobs.processBatch({ limit: 1 })
      } finally { await runtime.close() }

      const restarted = await open()
      try {
        const failed = await restarted.jobs.get(id!)
        expect(failed).toMatchObject({ status: 'failed', retryAvailable: false, error: { code: 'JOB_RESULT_VALIDATION_ERROR' },
          attemptHistory: [{ attempt: 1, status: 'failed', error: { code: 'JOB_RESULT_VALIDATION_ERROR' } }] })
        await expect(restarted.jobs.retry(id!)).rejects.toThrow('This job cannot be retried.')
        const orm = await createOrm({ url, maxConnections: 4 })
        try {
          const db = databaseOf(orm.em)
          const persistence = postgresJobs(query => db.execute(query), callback => db.transaction(tx => callback(query => tx.execute(query))))
          expect(await persistence.retry(id!, 1)).toBeNull()
        } finally { await orm.close() }
        expect(await restarted.jobs.get(id!)).toMatchObject({ status: 'failed', attempts: 1, retryAvailable: false,
          attemptHistory: [{ attempt: 1, status: 'failed', error: { code: 'JOB_RESULT_VALIDATION_ERROR' } }] })
        expect(await restarted.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 0 })
        expect(runs).toBe(1)
      } finally { await restarted.close() }
    })
  })

  test('configured timeouts abort cooperative handlers and record a bounded failure', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const job = Job({ name: 'test.timeout', maxAttempts: 1, timeoutMs: 50,
        input: jobContracts.empty,
        async run({ ctx: { signal } }) { await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); return { late: true } },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'timeoutTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        const queued = await runtime.jobs.enqueue('test.timeout', {})
        await runtime.jobs.processBatch({ limit: 1 })
        expect(await runtime.jobs.get(queued.id)).toMatchObject({ status: 'failed', error: { code: 'JOB_TIMEOUT' } })
      } finally { await runtime.close() }
    })
  })

  test('an automatic retry keeps the original failure only in attempt history after success', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const keys: string[] = []
      const job = Job({
        name: 'test.transient', maxAttempts: 2, input: jobContracts.empty,
        async run({ ctx }) {
          keys.push(ctx.idempotencyKey)
          if (ctx.attempt === 1) throw new JobError('Try later', { code: 'BUSY', retryable: true })
          return { accepted: true }
        },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'retryTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        const { id } = await runtime.jobs.enqueue(job.name, {})
        expect(await runtime.jobs.processBatch()).toMatchObject({ failed: 1 })
        expect(await runtime.jobs.get(id)).toMatchObject({ status: 'queued', attempts: 1, retryAvailable: false })
        await sql.unsafe('UPDATE public.cms_job_execution SET scheduled_at = clock_timestamp() WHERE id = $1', [id])
        expect(await runtime.jobs.processBatch()).toMatchObject({ completed: 1 })
        expect(keys).toEqual([id, id])
        const done = await runtime.jobs.get(id)
        expect(done).toMatchObject({
          status: 'succeeded', result: { accepted: true }, attempts: 2,
          attemptHistory: [{ status: 'retrying', error: { code: 'BUSY' } }, { status: 'succeeded' }],
        })
        expect(done).not.toHaveProperty('error')
        const listed = (await runtime.jobs.list({ status: 'succeeded' })).results.find(item => item.id === id)
        expect(listed).toMatchObject({ result: { accepted: true } })
        expect(listed).not.toHaveProperty('error')
        expect(await runtime.jobs.processBatch()).toMatchObject({ claimed: 0 })
      } finally { await runtime.close() }
    })
  })

  test('terminal failures can be retried explicitly and queued work can be cancelled', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      let runs = 0
      const job = Job({ name: 'test.retry', maxAttempts: 1, input: jobContracts.empty, async run() { runs++; if (runs === 1) throw new Error('first attempt fails'); return { ok: true } } })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'retryTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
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
      const job = Job({ name: 'test.cooperativeCancel', maxAttempts: 2, input: jobContracts.empty,
        async run({ ctx: { signal } }) { await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); return { ended: 'cooperatively' } },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'cancelTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        const queued = await runtime.jobs.enqueue('test.cooperativeCancel', {})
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

  test('retention cannot delete an execution while a manual retry is being committed', async () => {
    await withJobs(async (jobs, sql) => {
      const id = randomUUID()
      await row(jobs, id)
      await sql`UPDATE cms_job_execution SET status = 'failed', completed_at = now() - interval '31 days' WHERE id = ${id}`
      const removed = await pruneDuringRetry(sql,
        tx => tx`UPDATE cms_job_execution SET status = 'queued', completed_at = NULL WHERE id = ${id}`,
        () => jobs.pruneExecutions({ before: new Date().toISOString(), limit: 1 }))
      expect(removed).toBe(0)
      const expired = randomUUID()
      await row(jobs, expired)
      await sql`UPDATE cms_job_execution SET status = 'succeeded', completed_at = now() - interval '31 days' WHERE id = ${expired}`
      expect(await jobs.pruneExecutions({ before: new Date().toISOString(), limit: 1 })).toBe(1)
      expect(await sql`SELECT status FROM cms_job_execution WHERE id = ${id}`).toEqual([{ status: 'queued' }])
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

  test('persists batch summaries and gates chain steps until predecessor success', async () => {
    await withJobs(async (jobs, sql) => {
      const batchId = randomUUID()
      await jobs.createGroup({ id: batchId, kind: 'batch', jobs: [0, 1].map(() => ({ id: randomUUID(), name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1 })) })
      const batchClaim = await jobs.claim({ owner: 'batch-worker', limit: 2, leaseMs: 5000 })
      for (const item of batchClaim) await jobs.complete({ id: item.id, owner: 'batch-worker', result: null })
      expect(await jobs.getGroup(batchId)).toMatchObject({ status: 'succeeded', total: 2, succeeded: 2, queued: 0 })

      const chainId = randomUUID(), ids = [randomUUID(), randomUUID()]
      await jobs.createGroup({ id: chainId, kind: 'chain', jobs: ids.map(id => ({ id, name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1 })) })
      const first = await jobs.claim({ owner: 'chain-worker', limit: 2, leaseMs: 5000 })
      expect(first.map(item => item.id)).toEqual([ids[0]])
      expect(await jobs.getGroup(chainId)).toMatchObject({ currentStep: 0, queued: 1, running: 1 })
      await jobs.complete({ id: ids[0]!, owner: 'chain-worker', result: null })
      const second = await jobs.claim({ owner: 'chain-worker', limit: 2, leaseMs: 5000 })
      expect(second.map(item => item.id)).toEqual([ids[1]])
      await jobs.complete({ id: ids[1]!, owner: 'chain-worker', result: null })
      expect(await jobs.getGroup(chainId)).toMatchObject({ status: 'succeeded', completedSteps: 2, currentStep: 2 })

      const retryChain = randomUUID(), retryIds = [randomUUID(), randomUUID()]
      await jobs.createGroup({ id: retryChain, kind: 'chain', jobs: retryIds.map(id => ({ id, name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1 })) })
      await jobs.claim({ owner: 'failure-worker', limit: 1, leaseMs: 5000 })
      await jobs.fail({ id: retryIds[0]!, owner: 'failure-worker', code: 'FAILED', message: 'failed' })
      expect(await jobs.getGroup(retryChain)).toMatchObject({ status: 'failed', failed: 1, cancelled: 1 })
      await jobs.retry(retryIds[0]!)
      const retried = await jobs.claim({ owner: 'retry-worker', limit: 2, leaseMs: 5000 })
      expect(retried.map(item => item.id)).toEqual([retryIds[0]])

      const expiredChain = randomUUID(), expiredIds = [randomUUID(), randomUUID()]
      await jobs.createGroup({ id: expiredChain, kind: 'chain', jobs: expiredIds.map(id => ({ id, name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1 })) })
      await jobs.claim({ owner: 'expired-worker', limit: 1, leaseMs: 5000 })
      await sql.unsafe("UPDATE public.cms_job_execution SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1", [expiredIds[0]])
      expect(await jobs.claim({ owner: 'recovery-worker', limit: 2, leaseMs: 5000 })).toHaveLength(0)
      expect(await jobs.getGroup(expiredChain)).toMatchObject({ status: 'failed', failed: 1, cancelled: 1, queued: 0 })
      expect((await jobs.get(expiredIds[1]!))?.status).toBe('cancelled')
      await jobs.retry(expiredIds[0]!)
      const resumed = await jobs.claim({ owner: 'retry-expired-worker', limit: 2, leaseMs: 5000 })
      expect(resumed.map(item => item.id)).toEqual([expiredIds[0]])
      await jobs.complete({ id: expiredIds[0]!, owner: 'retry-expired-worker', result: null })
      const resumedSuccessor = await jobs.claim({ owner: 'retry-expired-worker', limit: 2, leaseMs: 5000 })
      expect(resumedSuccessor.map(item => item.id)).toEqual([expiredIds[1]])
    })
  })

  test('keeps mixed batch outcomes coherent across concurrent settlements, retry and retention', async () => {
    await withJobs(async (jobs, sql) => {
      const id = randomUUID()
      const members = [0, 1, 2].map(() => ({
        id: randomUUID(), name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1,
      }))
      const persisted = async () => (await sql`SELECT status, queued, running, failed, succeeded, cancelled,
        completed_at IS NOT NULL AS finished FROM cms_job_group WHERE id = ${id}`)[0]
      await jobs.createGroup({ id, kind: 'batch', jobs: members })
      const owner = 'batch-worker'
      const [a, b, c] = await jobs.claim({ owner, limit: 3, leaseMs: 30000 })
      expect(await persisted()).toMatchObject({ status: 'running', running: 3, queued: 0 })
      await Promise.all([
        jobs.fail({ id: a!.id, owner, code: 'FAILED', message: 'failed' }),
        jobs.complete({ id: b!.id, owner, result: null }),
      ])
      expect(await persisted()).toMatchObject({ status: 'failed', failed: 1, succeeded: 1, running: 1, finished: false })
      const prune = (limit: number) => jobs.pruneExecutions({ before: '2099-01-01T00:00:00Z', limit })
      expect(await prune(100)).toBe(0)
      await jobs.complete({ id: c!.id, owner, result: null })
      expect(await persisted()).toMatchObject({ status: 'failed', failed: 1, succeeded: 2, finished: true })
      await sql.begin(async tx => {
        await tx`SELECT id FROM cms_job_execution WHERE id = ${a!.id} FOR UPDATE`
        expect(await prune(100)).toBe(0)
      })
      await jobs.retry(a!.id)
      expect(await persisted()).toMatchObject({ status: 'queued', failed: 0, queued: 1, finished: false })
      await jobs.requestCancel(a!.id)
      expect(await persisted()).toMatchObject({ status: 'cancelled', cancelled: 1, finished: true })
      expect(await prune(2)).toBe(0)
      expect(await jobs.getGroup(id)).toMatchObject({ status: 'cancelled', cancelled: 1, succeeded: 2 })
      expect(await prune(3)).toBe(3)
      expect(await jobs.getGroup(id)).toBeNull()
    })
  })

  test('recovers expired chains in bounded set-based queries', async () => {
    await withJobs(async (jobs, sql, queryCount) => {
      const groups = Array.from({ length: 20 }, () => randomUUID())
      for (const id of groups) await jobs.createGroup({ id, kind: 'chain', jobs: [0, 1].map(() => ({
        id: randomUUID(), name: 'test.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 1,
      })) })
      expect(await jobs.claim({ owner: 'first', limit: 20, leaseMs: 5000 })).toHaveLength(20)
      await sql.unsafe("UPDATE public.cms_job_execution SET lease_until = clock_timestamp() - interval '1 second' WHERE status = 'running'")
      const before = queryCount()
      expect(await jobs.claim({ owner: 'second', limit: 20, leaseMs: 5000 })).toHaveLength(0)
      // Reap, claim, lock affected groups, then count from a fresh snapshot.
      expect(queryCount() - before).toBe(4)
      expect(await sql`SELECT count(*)::int AS total FROM public.cms_job_group WHERE status='failed' AND failed=1 AND cancelled=1`).toEqual([{ total: 20 }])
    })
  })

  test('never reclaims cancelled leases or lets an expired worker renew before recovery', async () => {
    await withJobs(async (jobs, sql) => {
      const { id } = await row(jobs)
      const owner = 'first'
      await jobs.claim({ owner, limit: 1, leaseMs: 5000 })
      await jobs.requestCancel(id)
      await sql.unsafe("UPDATE public.cms_job_execution SET lease_until = clock_timestamp() - interval '1 second' WHERE id=$1", [id])
      expect(await jobs.heartbeat({ owner, id, leaseMs: 5000 })).toMatchObject({ owned: false })
      expect(await jobs.complete({ owner, id, result: null })).toBe(false)
      expect(await jobs.claim({ owner: 'second', limit: 1, leaseMs: 5000 })).toHaveLength(0)
      expect(await jobs.get(id)).toMatchObject({ status: 'cancelled', attempts: 1 })
    })
  })

  test('rejects stale worker writes and recovers an expired lease as a new attempt', async () => {
    await withJobs(async (jobs, sql) => {
      const created = await row(jobs)
      await jobs.claim({ owner: 'worker-old', limit: 1, leaseMs: 5000 })
      expect(await jobs.progress({ id: created.id, owner: 'worker-old', progress: { percent: 5 } })).toBe(true)
      await sql.unsafe('UPDATE public.cms_job_execution SET lease_until = clock_timestamp() - interval \'1 second\' WHERE id = $1', [created.id])
      const [recovered] = await jobs.claim({ owner: 'worker-new', limit: 1, leaseMs: 5000 })
      expect(recovered?.attempts).toBe(2)
      expect(await jobs.complete({ id: created.id, owner: 'worker-old', result: null })).toBe(false)
      expect(await jobs.progress({ id: created.id, owner: 'worker-old', progress: { percent: 99 } })).toBe(false)
      const attempts = await sql.unsafe('SELECT status FROM public.cms_job_attempt WHERE execution_id = $1 ORDER BY attempt', [created.id]) as { status: string }[]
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
      const schedule = await jobs.createSchedule({ id: randomUUID(), name: 'test.rebuild', input: {}, recurrence: { kind: 'interval', everyMs: 1000 }, nextRunAt: new Date(Date.now() + 1000).toISOString(), timeZone: 'UTC', overlap: 'skip', maxAttempts: 2 })
      expect(await jobs.updateSchedule(schedule.id, { recurrence: { kind: 'interval', everyMs: 2000 }, nextRunAt: new Date(Date.now() + 2000).toISOString(), timeZone: 'America/New_York', overlap: 'allow' })).toBe(true)
      expect((await jobs.listSchedules()).find(item => item.id === schedule.id)).toMatchObject({ recurrence: { kind: 'interval', everyMs: 2000 }, timeZone: 'America/New_York', overlap: 'allow' })
      await sql.unsafe('UPDATE public.cms_job_schedule SET next_run_at = clock_timestamp() - interval \'1 hour\' WHERE id = $1', [schedule.id])
      const advance = (schedule: { recurrence: JobRecurrence }, now: string) => new Date(Date.parse(now) + (schedule.recurrence.kind === 'interval' ? schedule.recurrence.everyMs : 60_000)).toISOString()
      expect(await jobs.processSchedules({ now: new Date().toISOString(), limit: 10, nextRun: advance })).toBe(1)
      expect(await jobs.processSchedules({ now: new Date().toISOString(), limit: 10, nextRun: advance })).toBe(0)
      const executions = await sql.unsafe('SELECT id FROM public.cms_job_execution WHERE schedule_id = $1', [schedule.id]) as { id: string }[]
      expect(executions).toHaveLength(1)
      const [stored] = await sql.unsafe('SELECT next_run_at FROM public.cms_job_schedule WHERE id = $1', [schedule.id]) as { next_run_at: Date }[]
      expect(new Date(stored!.next_run_at).getTime()).toBeGreaterThan(Date.now() - 1000)
    })
  })

  test('inactive module jobs and schedules stay queued without consuming attempts or advancing recurrence', async () => {
    await withJobs(async jobs => {
      const id = randomUUID()
      await jobs.enqueue({ id, name: 'module.inventory.rebuild', input: {}, scheduledAt: new Date().toISOString(), maxAttempts: 2 })
      const schedule = await jobs.createSchedule({ id: randomUUID(), name: 'module.inventory.rebuild', input: {},
        recurrence: { kind: 'interval', everyMs: 60_000 }, nextRunAt: new Date(Date.now() - 1000).toISOString(), timeZone: 'UTC', overlap: 'allow', maxAttempts: 2 })
      const tickBefore = (await jobs.listSchedules()).find(item => item.id === schedule.id)?.nextRunAt
      const advance = (item: { recurrence: JobRecurrence }, now: string) => new Date(Date.parse(now) + (item.recurrence.kind === 'interval' ? item.recurrence.everyMs : 60_000)).toISOString()
      expect(await jobs.processSchedules({ now: new Date().toISOString(), limit: 1, activeNames: [], nextRun: advance })).toBe(0)
      expect(await jobs.claim({ owner: randomUUID(), limit: 1, leaseMs: 30_000, activeNames: [] })).toEqual([])
      expect((await jobs.get(id))?.status).toBe('queued')
      expect((await jobs.attempts(id))).toHaveLength(0)
      expect((await jobs.listSchedules()).find(item => item.id === schedule.id)?.nextRunAt).toBe(tickBefore)
      expect(await jobs.processSchedules({ now: new Date().toISOString(), limit: 1, activeNames: ['module.inventory.rebuild'], nextRun: advance })).toBe(1)
      expect(await jobs.claim({ owner: randomUUID(), limit: 1, leaseMs: 30_000, activeNames: ['module.inventory.rebuild'] })).toHaveLength(1)
    })
  })

  test('recovers interrupted ticks and reports only inserts across competing and repeated scans', async () => {
    await withJobs(async (jobs, sql) => {
      const now = '2026-02-01T10:00:00.000Z'
      const next = '2026-02-01T10:01:00.000Z'
      const { id } = await jobs.createSchedule({ id: randomUUID(), name: 'test.rebuild', input: {},
        recurrence: { kind: 'interval', everyMs: 60000 }, nextRunAt: now, timeZone: 'UTC', overlap: 'allow', maxAttempts: 2 })
      const scan = () => jobs.processSchedules({ now, limit: 1, nextRun: () => next })
      await jobs.setScheduleActive(id, false)
      expect(await scan()).toBe(0)
      await jobs.setScheduleActive(id, true)
      await expect(jobs.processSchedules({ now, limit: 1, nextRun() { throw new Error('interrupted') } })).rejects.toThrow('interrupted')
      expect((await jobs.list({ pagination: normalizePagination({ limit: 10 }) })).rows).toHaveLength(0)
      expect((await Promise.all([scan(), scan()])).sort()).toEqual([0, 1])
      await sql`UPDATE cms_job_schedule SET next_run_at = ${now} WHERE id = ${id}`
      expect(await scan()).toBe(0)
      expect((await jobs.list({ pagination: normalizePagination({ limit: 10 }) })).rows).toHaveLength(1)
      expect(await jobs.listSchedules()).toMatchObject([{ nextRunAt: next }])
      await jobs.updateSchedule(id, { overlap: 'skip', nextRunAt: next })
      expect(await jobs.processSchedules({ now: next, limit: 1, nextRun: () => '2026-02-01T10:02:00.000Z' })).toBe(0)
    })
  })

  test('paused schedules retain validated edits and resume once with the latest payload', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const seen: string[] = []
      const job = Job({
        name: 'test.calendar', input: jobContracts.calendar,
        async run({ input }) { seen.push(input.label); return null },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'scheduleTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const jobs = runtime.jobs
      try {
        const { id } = await jobs.createSchedule({ name: job.name, input: { label: 'first' }, everyMs: 60000 })
        expect(await jobs.setScheduleActive(id, false)).toBe(true)
        const cron = `0 9 1 ${(new Date().getUTCMonth() + 6) % 12 + 1} *`
        expect(await jobs.updateSchedule(id, { cron, timeZone: 'Europe/Warsaw', input: { label: ' new ' } })).toBe(true)
        const paused = await jobs.listSchedules()
        expect(paused).toMatchObject([{ id, active: false, recurrence: { kind: 'calendar', cron } }])
        await expect(jobs.updateSchedule(id, { input: { label: ' ' }, everyMs: 2000 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
        await expect(jobs.updateSchedule(id, { timeZone: 'Unknown/Zone' })).rejects.toThrow(RangeError)
        expect(await jobs.listSchedules()).toEqual(paused)
        await sql.unsafe("UPDATE public.cms_job_schedule SET next_run_at = clock_timestamp() - interval '3 days' WHERE id = $1", [id])
        expect(await jobs.processBatch()).toMatchObject({ schedules: 0, claimed: 0 })
        expect(await jobs.setScheduleActive(id, true)).toBe(true)
        expect(await jobs.processBatch()).toMatchObject({ schedules: 1, completed: 1 })
        expect(await jobs.processBatch()).toMatchObject({ schedules: 0, claimed: 0 })
        expect(seen).toEqual(['new'])
        expect(await jobs.cancelSchedule(id)).toBe(true)
        expect(await jobs.updateSchedule(id, { everyMs: 2000 })).toBe(false)
        expect(await jobs.cancelSchedule(id)).toBe(false)
        expect(await jobs.listSchedules()).toEqual([])
        expect((await jobs.list({ status: 'succeeded' })).results).toMatchObject([{ name: job.name, attempts: 1 }])
      } finally { await runtime.close() }
    })
  })

  test('project scheduling time zone is validated, persisted, and only defaults new schedules', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const job = Job({ name: 'test.timeZoneDefault', input: jobContracts.empty, async run() { return {} } })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'timeZoneTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        await runtime.project.initialize({ projectName: 'Scheduling test', locale: { code: 'en' } })
        await expect(runtime.project.setDefaultSchedulingTimeZone('Not/A_Zone')).rejects.toThrow('Unknown time zone')
        await runtime.project.setDefaultSchedulingTimeZone('Europe/Warsaw')
        expect((await runtime.project.get()).defaultSchedulingTimeZone).toBe('Europe/Warsaw')
        const inherited = await runtime.jobs.createSchedule({ name: 'test.timeZoneDefault', input: {}, cron: '0 9 * * *' })
        const overridden = await runtime.jobs.createSchedule({ name: 'test.timeZoneDefault', input: {}, cron: '0 9 * * *', timeZone: 'Asia/Tokyo' })
        expect((await runtime.jobs.listSchedules()).find(item => item.id === inherited.id)?.timeZone).toBe('Europe/Warsaw')
        expect((await runtime.jobs.listSchedules()).find(item => item.id === overridden.id)?.timeZone).toBe('Asia/Tokyo')
        await runtime.project.setDefaultSchedulingTimeZone('America/Los_Angeles')
        const schedules = await runtime.jobs.listSchedules()
        expect(schedules.find(item => item.id === inherited.id)?.timeZone).toBe('Europe/Warsaw')
        expect(schedules.find(item => item.id === overridden.id)?.timeZone).toBe('Asia/Tokyo')
      } finally { await runtime.close() }
    })
  })

  test('calendar recurrences preserve IANA wall time through DST gaps and overlaps', async () => {
    await withJobs(async (jobs, sql) => {
      const spring = jobContracts.recurrence.parse('0 30 2 * * *', { currentDate: '2026-03-28T12:00:00Z', tz: 'Europe/Warsaw' })
      expect(spring.next().toDate().toISOString()).toBe('2026-03-29T01:30:00.000Z')
      const autumn = jobContracts.recurrence.parse('0 30 2 * * *', { currentDate: '2026-10-24T12:00:00Z', tz: 'Europe/Warsaw' })
      expect(autumn.take(2).map(item => item.toDate().toISOString())).toEqual([
        '2026-10-25T00:30:00.000Z',
        '2026-10-26T01:30:00.000Z',
      ])

      const schedule = await jobs.createSchedule({ id: randomUUID(), name: 'test.rebuild', input: {},
        recurrence: { kind: 'calendar', cron: '0 30 2 * * *' }, timeZone: 'Europe/Warsaw',
        nextRunAt: '2026-03-29T01:30:00.000Z', overlap: 'skip', maxAttempts: 2 })
      expect((await jobs.listSchedules()).find(item => item.id === schedule.id)).toMatchObject({ recurrence: { kind: 'calendar', cron: '0 30 2 * * *' }, timeZone: 'Europe/Warsaw' })
      expect(await jobs.processSchedules({ now: '2026-03-29T01:30:00.000Z', limit: 10, nextRun: (entry, now) =>
        jobContracts.recurrence.parse(entry.recurrence.kind === 'calendar' ? entry.recurrence.cron : '* * * * *', { currentDate: now, tz: entry.timeZone }).next().toDate().toISOString() })).toBe(1)
      const [row] = await sql.unsafe('SELECT next_run_at FROM public.cms_job_schedule WHERE id = $1', [schedule.id]) as { next_run_at: Date }[]
      expect(new Date(row!.next_run_at).toISOString()).toBe('2026-03-30T00:30:00.000Z')
    })
  })
})

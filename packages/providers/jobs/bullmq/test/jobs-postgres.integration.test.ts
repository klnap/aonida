import { createAppServices } from 'aonida/internal'
import { Queue } from 'bullmq'
import { Redis } from 'ioredis'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { bullmq, createBullMQRunner, migrateBullMQPostgres } from '../src/index.js'
import { Job, redisCache } from 'aonida'
import { postgres, migrate } from 'aonida/database/postgres'
import { playgroundMigrations, withDatabase } from '../../../../../tooling/testing/postgres/support.js'

const redisUrl = process.env.AONIDA_JOBS_REDIS_URL

describe('optional BullMQ runner', () => {
  test('runs PostgreSQL-owned BullMQ migrations and wakes the native job runner', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const bullmqConnection = { connectionString: url, schema: 'bullmq' }
      const schemaVersion = await migrateBullMQPostgres(bullmqConnection)
      expect(schemaVersion).toBeGreaterThan(0)
      expect(await migrateBullMQPostgres(bullmqConnection)).toBe(schemaVersion)
      let started!: () => void
      const running = new Promise<void>(resolve => { started = resolve })
      const job = Job({
        name: 'adapter.bullmqPostgresCheck',
        maxAttempts: 2,
        input: z.object({ id: z.string() }),
        async run({ input, ctx }) {
          if (input.id === 'interrupted') {
            started()
            await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => resolve(), { once: true }))
          }
          return { completed: input.id }
        },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'bullmqPostgresTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const queueName = `aonida-check-${randomUUID()}`
      const runner = await createBullMQRunner({ backend: 'postgres', connection: bullmqConnection, queueName, pollIntervalMs: 1000, jobs: runtime.jobs })
      try {
        const peer = await createBullMQRunner({ backend: 'postgres', connection: bullmqConnection, queueName, pollIntervalMs: 1000, jobs: runtime.jobs })
        await peer.close()
        await peer.close()
        const queued = await runtime.jobs.enqueue('adapter.bullmqPostgresCheck', { id: 'verified' })
        const deadline = Date.now() + 15_000
        let current = await runtime.jobs.get(queued.id)
        while (current?.status !== 'succeeded' && current?.status !== 'failed' && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 100))
          current = await runtime.jobs.get(queued.id)
        }
        expect(current).toMatchObject({ status: 'succeeded', result: { completed: 'verified' } })
        const interrupted = await runtime.jobs.enqueue('adapter.bullmqPostgresCheck', { id: 'interrupted' })
        await running
        await runner.close()
        expect(await runtime.jobs.get(interrupted.id)).toMatchObject({ attemptHistory: [{ error: { code: 'SHUTDOWN' } }] })
      } finally {
        await runner.close()
        await runtime.close()
      }
    })
  }, 30_000)

  test.skipIf(!redisUrl)('uses BullMQ wakeups while PostgreSQL owns native execution state', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      await sql`CREATE TABLE indexing_receipts (id text PRIMARY KEY)`
      const job = Job({
        name: 'adapter.bullmqCheck',
        maxAttempts: 1,
        input: z.object({ id: z.string() }),
        async run({ input }) {
          await sql`INSERT INTO indexing_receipts (id) VALUES (${input.id})`
          return { completed: input.id }
        },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'bullmqTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const connection = new Redis(redisUrl!, { maxRetriesPerRequest: null })
      const queueName = `aonida-check-${randomUUID()}`
      const queue = new Queue(queueName, { connection })
      const runner = await createBullMQRunner({
        connection,
        queueName,
        pollIntervalMs: 1000,
        jobs: runtime.jobs,
      })
      async function verifyExecution(id: string, queuedId?: string) {
        const jobId = queuedId ?? (await runtime.jobs.enqueue('adapter.bullmqCheck', { id })).id
        const deadline = Date.now() + 15_000
        let current = await runtime.jobs.get(jobId)
        while (current?.status !== 'succeeded' && current?.status !== 'failed' && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 100))
          current = await runtime.jobs.get(jobId)
        }
        expect(current).toMatchObject({ status: 'succeeded', result: { completed: id }, attemptHistory: [{ status: 'succeeded' }] })
      }
      try {
        await verifyExecution('verified')
        // Drop only this fixture's schedule, then reconnect the runner's shared client.
        expect(await queue.removeJobScheduler('aonida-native-jobs-poll')).toBe(true)
        // Commit while no scheduler exists. Recovery must find this row without another enqueue.
        const cancelled = randomUUID()
        await expect(runtime.database!.transaction(async transaction => {
          if (!transaction.jobs) throw new Error('Missing transaction job store')
          await transaction.jobs.enqueue({ id: cancelled, name: job.name, input: { id: 'cancelled' },
            scheduledAt: new Date().toISOString(), maxAttempts: 1 })
          throw new Error('Rollback indexing')
        })).rejects.toThrow('Rollback indexing')
        const pending = await runtime.jobs.enqueue('adapter.bullmqCheck', { id: 'reconnected' })
        const ready = once(connection, 'ready')
        connection.disconnect(true)
        await ready
        await verifyExecution('reconnected', pending.id)
        expect(await queue.getJobSchedulersCount()).toBe(1)
        await runner.close()
        for (const first of ['cache', 'queue']) {
          const key = randomUUID()
          const cache = redisCache({ url: redisUrl!, namespace: key, secret: randomUUID(), timeoutMs: 500 }).open()
          const owned = await bullmq({ url: redisUrl!, namespace: queueName }).start(runtime.jobs)
          try {
            await cache.set(key, 'before', 30_000)
            if (first === 'cache') {
              await cache.close()
              await verifyExecution('owned')
            } else {
              await Promise.all([owned.close(), owned.close()])
              expect(await cache.get(key, 128)).toBe('before')
              await cache.set(key, 'after', 30_000)
              expect(await cache.get(key, 128)).toBe('after')
            }
          } finally {
            await Promise.all([owned.close(), cache.close()])
          }
        }
        expect(await runtime.jobs.get(cancelled)).toBeNull()
        expect(await sql`SELECT id FROM indexing_receipts ORDER BY id`).toEqual([
          { id: 'owned' }, { id: 'reconnected' }, { id: 'verified' },
        ])
        expect(await connection.ping()).toBe('PONG')
      } finally {
        await runner.close()
        await queue.close()
        connection.disconnect()
        await runtime.close()
      }
    })
  }, 30_000)
})

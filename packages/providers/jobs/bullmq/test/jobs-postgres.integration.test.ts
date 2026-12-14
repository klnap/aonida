import { createAppServices } from 'aonida/internal'
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { createBullMQRunner, migrateBullMQPostgres } from '../src/index.js'
import { defineJob } from 'aonida'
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
      const job = defineJob({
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
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const job = defineJob({
        name: 'adapter.bullmqCheck',
        maxAttempts: 1,
        input: z.object({ id: z.string() }),
        async run({ input }) { return { completed: input.id } },
      })
      const runtime = await createAppServices({ models: [], modules: [{ name: 'bullmqTest', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const parsed = new URL(redisUrl!)
      const queueName = `aonida-check-${randomUUID()}`
      const runner = await createBullMQRunner({
        connection: { host: parsed.hostname, port: Number(parsed.port || 6379), ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}), ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}), ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}) },
        queueName,
        pollIntervalMs: 1000,
        jobs: runtime.jobs,
      })
      try {
        const queued = await runtime.jobs.enqueue('adapter.bullmqCheck', { id: 'verified' })
        const deadline = Date.now() + 15_000
        let current = await runtime.jobs.get(queued.id)
        while (current?.status !== 'succeeded' && current?.status !== 'failed' && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 100))
          current = await runtime.jobs.get(queued.id)
        }
        expect(current).toMatchObject({ status: 'succeeded', result: { completed: 'verified' }, attemptHistory: [{ status: 'succeeded' }] })
      } finally {
        await runner.close()
        await runtime.close()
      }
    })
  })
})

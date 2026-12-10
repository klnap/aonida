import { createRuntime } from '../../../../runtime/src/internal-runtime.js'
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { createBullMQRunner } from '../src/index.js'
import { defineJob } from '../../../../runtime/src/public.js'
import { postgres } from '../../../../runtime/src/postgres/index.js'
import { migrate } from '../../../../runtime/src/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../../../tooling/testing/postgres/support.js'

const redisUrl = process.env.AONIDA_JOBS_REDIS_URL

describe('optional BullMQ runner', () => {
  test.skipIf(!redisUrl)('uses BullMQ wakeups while PostgreSQL owns native execution state', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const job = defineJob({
        name: 'adapter.bullmq-check',
        maxAttempts: 1,
        input: { parse(value: unknown) { if (!value || typeof value !== 'object' || !('id' in value)) throw new TypeError('id is required'); return value as { id: string } } },
        async run({ input }) { return { completed: input.id } },
      })
      const runtime = await createRuntime({ models: [], modules: [{ id: 'bullmq-test', jobs: [job] }], database: postgres({ url, maxConnections: 4 }) })
      const parsed = new URL(redisUrl!)
      const queueName = `aonida-check-${randomUUID()}`
      const runner = await createBullMQRunner({
        connection: { host: parsed.hostname, port: Number(parsed.port || 6379), ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}), ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}), ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}) },
        queueName,
        pollIntervalMs: 1000,
        jobs: runtime.jobs,
      })
      try {
        const queued = await runtime.jobs.enqueue('adapter.bullmq-check', { id: 'verified' })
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

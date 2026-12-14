import { describe, expect, test } from 'vite-plus/test'
import { defineJob } from './jobs.js'
import { createJobsAPI } from './jobs-runtime.js'
import type { Logger } from 'aonida/logging'

const logger: Logger = () => undefined

describe('Jobs API without a durable store', () => {
  test('keeps composition optional and rejects dispatch with QUEUE_NOT_CONFIGURED', async () => {
    const job = defineJob({
      name: 'test.noStore',
      input: { parse(value: unknown) { return value as { value: string } } },
      async run() { return { ok: true } },
    })
    const jobs = createJobsAPI([job], undefined, new AbortController().signal, logger, async (_record, _actor, run) => run())

    await expect(jobs.enqueue('test.noStore', { value: 'ok' })).rejects.toMatchObject({ code: 'QUEUE_NOT_CONFIGURED' })
  })
})

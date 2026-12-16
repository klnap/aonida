import { createApp } from 'aonida'
import { createBullMQRunner } from 'aonida/jobs/bullmq'
import config from './.aonida/build/app.config.js'
import { setTimeout as sleep } from 'node:timers/promises'

const app = await createApp(config)
const stop = new AbortController()
process.once('SIGTERM', () => stop.abort())
try {
  if (process.env.PROFILE === 'C') {
    const runner = await createBullMQRunner({
      connection: { host: 'redis', port: 6379 }, jobs: app.jobs, batchSize: 1, pollIntervalMs: 500,
    })
    try {
      if (!stop.signal.aborted) await new Promise(resolve => stop.signal.addEventListener('abort', resolve, { once: true }))
    } finally { await runner.close() }
  } else {
    while (!stop.signal.aborted) {
      const result = await app.processJobs({ limit: 4, signal: stop.signal })
      if (!result.claimed) await sleep(500)
    }
  }
} finally { await app.close() }

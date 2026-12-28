import { createApp, Job } from 'aonida'
import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'

function snapshot() {
  const active = process.getActiveResourcesInfo()
  return {
    children: active.filter(type => type === 'ProcessWrap').length,
    timers: active.filter(type => type === 'Timeout').length,
    listeners: process.eventNames().reduce((sum, event) => sum + process.listenerCount(event), 0),
    heap: process.memoryUsage().heapUsed,
  }
}

process.once('message', async ({ url, migrations, work }: { url: string; migrations: string; work: boolean }) => {
  if (!/^aonida_test_[a-f0-9]{32}$/.test(new URL(url).pathname.slice(1))) throw Error('Expected disposable database')
  const job = Job({ name: 'probe.count', input: z.number(), async run({ input }) { return input } })
  const cycles = []
  const active = []
  for (let index = 0; index < 4; index++) {
    const app = await createApp({ models: [], database: { url, migrations },
      modules: [{ name: 'probe', jobs: [job] }] }, { production: false })
    try {
      if (work) {
        const execution = await app.jobs.enqueue(job.name, index)
        await app.processJobs({ limit: 1 })
        if ((await app.jobs.get(execution.id))?.status !== 'succeeded') throw Error('Probe job did not finish')
      }
      active.push(snapshot())
    } finally { await app.close() }
    await delay(250)
    globalThis.gc?.()
    cycles.push(snapshot())
  }
  // Keep the worker alive until the parent checks database sessions independently.
  process.once('message', () => process.disconnect!())
  process.send!({ work, cycles, active })
})

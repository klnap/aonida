// From a built checkout on Linux, use node --expose-gc with an idle disposable PostgreSQL cluster.
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Client } from 'pg'
import { z } from 'zod'
import { createApp, Module, Operation, Workflow, localStorage } from 'aonida'
import { createTestDatabase } from 'aonida/testing'

const adminUrl = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
assert(adminUrl && global.gc)
const target = new URL(adminUrl)
assert(['127.0.0.1', '[::1]'].includes(target.hostname) && ['/postgres', '/template1'].includes(target.pathname))
assert(!target.search && !target.hash)
const migrations = resolve('apps/playground/migrations')
const access = { permission: 'documents:read' } as const
const echo = Operation.mutation({ name: 'probe.echo', workflow: 'transactional', access, input: z.number(),
  run: ({ input }) => input })
const flow = Workflow({ name: 'probe.roundTrip', version: 1, input: z.number(), access,
  system: { access: { permissions: [access.permission], models: [], locales: [] }, scheduleInput: 42 },
  async run({ input, step }) { return step.run('echo', echo, input) } })

const fixture = await createTestDatabase({ adminUrl, migrations })
try {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-resource-'))
  const observer = new Client({ connectionString: fixture.url })
  try {
    await observer.connect()
    const sessions = async () => (await observer.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid()`)).rows[0].n
    const start = performance.now()
    const bytes = new Uint8Array(65536)
    let maxOpenSessions = 0
    for (let cycle = 1; cycle <= 120; cycle++) {
      const app = await createApp({
        models: [], database: { url: fixture.url, migrations }, logger: () => {},
        providers: { storage: { default: localStorage({ directory }) } },
        modules: [Module({ name: 'probe', operations: [echo], workflows: [flow] })],
      }, { production: false })
      try {
        assert(await app.ready())
        await Promise.all(Array.from({ length: 4 }, async () => {
          await app.run(({ locale }) => locale.get())
          await assert.rejects(app.api.find({ model: 'missing' }))
          await app.jobs.enqueue('workflows.start.probe.roundTrip', {})
        }))
        for (let round = 0; round < 8; round++) {
          const batches = await Promise.all([app.processJobs({ limit: 4 }), app.processJobs({ limit: 4 })])
          if (batches.every(batch => !batch.claimed)) break
        }
        const interrupted = new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(bytes) },
          pull(controller) { controller.error(new Error('interrupted')) },
        })
        await assert.rejects(app.storage.put('probe', interrupted))
        assert.equal(await app.storage.exists('probe'), false)
        await app.storage.put('probe', bytes)
        const download = await app.storage.get('probe')
        assert(download)
        if (cycle % 2) await download.body.cancel()
        else assert.equal((await new Response(download.body).arrayBuffer()).byteLength, bytes.length)
        await app.storage.delete('probe')
        maxOpenSessions = Math.max(maxOpenSessions, await sessions())
      } finally { await app.close() }

      await setImmediate()
      global.gc()
      await setImmediate()
      const files = await readdir(directory, { recursive: true, withFileTypes: true })
      const remaining = files.filter(entry => entry.isFile()).length
      assert.equal(remaining, 0)
      const [row] = (await observer.query(`SELECT count(*)::int AS runs,
        count(*) FILTER (WHERE status='succeeded' AND body->>'output'='42')::int AS complete,
        (SELECT count(*)::int FROM public.cms_job_execution) AS jobs FROM public.workflow_run`)).rows
      assert.equal(row.runs, cycle * 4)
      assert.equal(row.complete, row.runs)
      const { rss, heapUsed } = process.memoryUsage()
      console.log(JSON.stringify({ cycle, elapsedMs: Math.round(performance.now() - start), rss, heapUsed,
        descriptors: (await readdir('/proc/self/fd')).length, maxOpenSessions, sessions: await sessions(), remaining,
        timers: process.getActiveResourcesInfo().filter(type => type === 'Timeout').length,
        listeners: process.eventNames().reduce((n, name) => n + process.listenerCount(name), 0), ...row }))
    }
  } finally {
    await observer.end()
    await rm(directory, { recursive: true, force: true })
  }
} finally { await fixture.dispose() }

import { defineEvent, defineOperation, defineWorkflow, defineStep } from 'aonida'
import { createRequire } from 'node:module'
const { z } = createRequire(process.cwd() + '/package.json')('zod')
import assert from 'node:assert/strict'
import {
  createOrm,
  databaseOf,
} from './packages/aonida/dist/packages/aonida/src/database/postgres/orm/index.js'
import { postgresContentReleases } from './packages/aonida/dist/packages/modules/content/publication/postgres/content-releases.js'

const access = { permission: 'documents:read' }
const ready = defineEvent({
  name: 'probe.ready',
  durable: true,
  schema: z.object({ token: z.string() }),
})
const echo = defineOperation({
  name: 'probe.commit',
  input: z.number(),
  workflow: 'transactional',
  access,
  run: ({ input }) => input,
})
const unavailable = defineStep({
  name: 'probe.provider',
  mode: 'external',
  input: z.number(),
  output: z.number(),
  async run() {
    throw Error('missing response')
  },
})
const flow = defineWorkflow({
  name: 'probe.run',
  input: z.string(),
  access,
  version: 1,
  signals: [{ event: ready, field: 'token' }],
  async run({ input, step }) {
    if (input === 'parallel')
      return step.parallel('pair', [(b) => b.run('left', echo, 1), (b) => b.run('right', echo, 2)])
    if (input === 'compensate') {
      await step.run('prepare', echo, 42, { compensate: echo, prepare: (result) => result })
      throw Error('rejected')
    }
    if (input === 'reconcile') return step.run('external', unavailable, 42)
    if (input.startsWith('wait')) {
      const result = await step.waitForEvent('ready', ready, {
        field: 'token',
        equals: input,
        timeoutMs: 60000,
      })
      return result.kind === 'timeout' ? 0 : 42
    }
    return step.run('checkpoint', echo, 42)
  },
})
let hooks = 0
export function configure(config) {
  return {
    ...config,
    delivery: { outbox: { source: 'https://bench.example.test/', targets: [] } },
    modules: [
      ...config.modules,
      {
        name: 'nativeProbe',
        events: [ready],
        workflows: [flow],
        operations: [echo],
        hooks: [
          {
            model: 'product',
            afterUpdate({ transaction }) {
              assert(transaction)
              hooks++
            },
          },
        ],
      },
    ],
  }
}
export async function native({ host, ids, log, sql }) {
  const { app, options } = host
  const samples = new Map()
  async function time(name, fn) {
    const start = performance.now()
    const result = await fn()
    if (!samples.has(name)) samples.set(name, [])
    samples.get(name).push(Math.round((performance.now() - start) * 1000))
    return result
  }
  const drain = async () => {
    for (let i = 0; i < 10; i++) if (!(await app.processJobs({ limit: 10 })).claimed) return
    throw Error('Jobs did not settle')
  }
  const item = { name: 'probe.job', input: {} }
  const orm = await createOrm({ url: process.env.DATABASE_URL, maxConnections: 5 })
  const db = databaseOf(orm.em)
  const releases = postgresContentReleases((q) => db.execute(q))
  try {
    for (let i = 0; i < 11; i++) {
      const entry = {
        model: 'article',
        documentId: ids.articles[0],
        operation: 'publish',
        locales: ['en'],
        expectedVersion: 1,
        includeShared: true,
      }
      const release = await time('releaseCreate', () =>
        releases.create({
          id: crypto.randomUUID(),
          name: 'Spring',
          status: 'draft',
          entries: [entry],
          createdBy: options.actor.id,
        }),
      )
      assert.equal(release.version, 1)
      await time('hookUpdate', () =>
        host.call('update', 'product', { id: ids.first, data: { title: 'Iteration ' + i } }),
      )
      assert.equal(hooks, i + 1)
      const job = await time('enqueue', () => app.jobs.enqueue(item.name, {}))
      await time('settle', () => app.processJobs())
      assert.equal((await app.jobs.get(job.id)).status, 'succeeded')
      for (const type of ['batch', 'chain'])
        await time(type, async () => {
          const group = await app.jobs[type]([item, item])
          await drain()
          assert.equal(
            (await (type === 'batch' ? app.jobs.getBatch(group.id) : app.jobs.getChain(group.id)))
              .status,
            'succeeded',
          )
        })
      const schedule = await app.jobs.createSchedule({ ...item, everyMs: 60000 })
      await sql.query('update aonida_jobs.cms_job_schedule set next_run_at=now() where id=$1', [
        schedule.id,
      ])
      const tick = await time('schedule', () => app.processJobs())
      assert.equal(tick.schedules, 1)
      await app.jobs.cancelSchedule(schedule.id)
      await drain()
      for (const kind of ['single', 'parallel', 'compensate', 'reconcile', 'wait']) {
        const input = kind === 'wait' ? 'wait' + i : kind
        const id = await time('workflowStart', () => app.workflows.start(flow, input, options))
        const get = () => app.workflows.get(id, options)
        await time(kind, drain)
        if (kind === 'wait') {
          assert.equal((await get()).status, 'waiting')
          await time('outbox', () => app.events.emit(ready, { token: input }))
          const result = await time('delivery', () => app.processOutbox())
          assert.equal(result.accepted, 1)
          await time('resume', drain)
        }
        if (kind === 'reconcile') {
          const state = await get()
          assert.equal(state.status, 'reconcile')
          await time('decision', () =>
            app.workflows.reconcile(id, {
              ...options,
              ...state.pendingInvocations[0],
              evidence: 'fixture receipt',
              outcome: 'committed',
              output: 42,
            }),
          )
          await drain()
        }
        const state = await get()
        assert.equal(state.status, kind === 'compensate' ? 'compensated' : 'succeeded')
        if (kind !== 'compensate') assert.deepEqual(state.output, kind === 'parallel' ? [1, 2] : 42)
      }
    }
    for (const [name, [cold, ...us]] of samples) log({ name, cold, us })
  } finally {
    await orm.close()
  }
}

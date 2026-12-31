import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { createAppHost, Event, Operation } from '../src/application/instance.js'
import { withinApp } from '../src/application/runtime.js'
import { Workflow } from '../../modules/workflows/contracts.js'
import { local, manifest, transaction } from '../../modules/workflows/execution.js'
import type { Run } from '../../modules/workflows/journal.js'
import { migrate } from '../src/database/postgres/index.js'
import { withDatabase, playgroundMigrations as migrations } from '../../../tooling/testing/postgres/support.js'

test('nested authorized effects and undo data roll back on failed checkpoint and commit on success', async () => {
  await withDatabase(async (url,sql) => {
    await migrate({ url, folder: migrations })
    const access = { permission: 'documents:read' } as const
    const event = Event({ name: 'order.created', durable: true, schema: z.string() })
    const child = Operation.mutation({ name: 'order.create', workflow: 'transactional', input: z.string(), access,
      async run({ input,app }) { await app.events.emit(event,input); return input } })
    const reserve = Operation.mutation({ name: 'order.reserve', workflow: 'transactional', input: z.string(), access, output: z.string().min(1),
      async run({ input,app }) { return app.api.execute(child,input) } })
    const flow = Workflow({ name: 'order.submit', version: 1, input: z.string(), access,
      system: { access: { permissions: [access.permission], models: [], locales: [] }, scheduleInput: 'ok' },
      async run({ step,input }) { return step.run('reserve',reserve,input) } })
    const host = await createAppHost({ models: [], database: { url,migrations },
      delivery: { outbox: { source: 'https://example.test/', targets: [] } },
      modules: [{ name: 'order', operations: [reserve,child], workflows: [flow], events: [event],
        subscriptions: [app => app.events.on(event,async () => {},{ id: 'order.record' })] }] },{ production: false })
    try {
      const services = { ...host.services, getApp: () => host.app,
        runOwned: <T>(owner: string, work: () => T) => withinApp(host.app, work, host.services.moduleLifecycle.view(owner)),
      }
      const job = crypto.randomUUID(), id = crypto.randomUUID()
      const command = { key: 'reserve', position: 0, mode: 'local' as const, spec: 'test' }
      const run: Run = { id, name: flow.name, version: 1, manifest: manifest(services), input: 'ok',
        commands: [command], attempts: [], job, status: 'running',
        grant: { principal: 'workflow:' + flow.name, permissions: [], roles: [], expires: Date.now()+60000 } }
      await transaction(services, async db => {
        await db.workflows.insert(run,null,'test')
        await db.jobs.enqueue({ id: job, name: 'test.delivery', input: {}, maxAttempts: 2, scheduledAt: new Date().toISOString() })
      })
      await services.database!.jobs!.claim({ owner: 'runner', limit: 1, leaseMs: 30000 })
      const ctx = { executionId: job, attempt: 1, actor: { type: 'system' as const }, idempotencyKey: job, signal: new AbortController().signal, async reportProgress() {} }
      const invoke = (input: string, abort = false) => local(services,id,ctx,
        { command, local: reserve, input, undo: { compensate: child, prepare: value => value } }, false,
        async (db,state) => { await db.workflows.save(state); if (abort) throw Error('abort') })
      await expect(invoke('')).rejects.toThrow()
      await expect(invoke('one',true)).rejects.toThrow()
      expect(await sql`SELECT * FROM public.content_outbox_event`).toHaveLength(0)
      expect(await transaction(services, db => db.workflows.read(id))).toEqual(run)
      await invoke('two')
      await expect(invoke('three')).rejects.toThrow()
      expect(await sql`SELECT * FROM public.content_outbox_event`).toHaveLength(1)
      expect(await transaction(services, db => db.workflows.read(id))).toMatchObject({
        commands: [{ result: 'two', done: true, undo: { name: child.name, input: 'two' } }],
      })
    } finally { await host.close() }
  })
},30000)

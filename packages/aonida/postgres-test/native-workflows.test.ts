import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { defineModule, defineOperation, defineWorkflow, defineStep, WorkflowRetry, type App, type Actor, type Module } from '../src/index.js'
import { createAppHost } from '../src/application/instance.js'
import { migrate } from '../src/database/postgres/index.js'
import { withDatabase, playgroundMigrations as migrations, type TestSQL } from '../../../tooling/testing/postgres/support.js'

const access = { permission: 'documents:read' } as const
const baseURL = 'http://127.0.0.1:4178'
type Host = Awaited<ReturnType<typeof createAppHost>>
async function login(host: Host, email: string, password: string): Promise<Actor> {
  const response = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
    method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
    body: JSON.stringify({ email,password }),
  }), '127.0.0.1')
  const cookie = response.headers.getSetCookie().map(item => item.split(';',1)[0]).join('; ')
  const auth = await host.app.auth.authenticate(new Request(baseURL,{ headers: { cookie } }))
  if (auth.status !== 'ok') throw new Error('Fixture login failed')
  return auth.actor
}
async function fixture(feature: Module, work: (context: {
  app: App; actor: Actor; sql: TestSQL; host: Host; reopen: (module: Module) => Promise<{ app: App; actor: Actor }>
}) => Promise<void>) {
  await withDatabase(async (url,sql) => {
    await migrate({ url, folder: migrations })
    const secret = crypto.randomUUID(), email = 'owner@example.test', password = crypto.randomUUID()
    const open = (module: Module) => createAppHost({ models: [], modules: [module], database: { url,migrations },
      delivery: { outbox: { source: 'https://example.test/', targets: [] } }, authentication: { baseURL,secret } },{ production: false })
    let host = await open(feature)
    try {
      await host.authentication.provisionSuperAdmin({ name: 'Owner', email,password })
      await work({ app: host.app, host, actor: await login(host,email,password), sql,
        async reopen(module) {
          await host.close()
          host = await open(module)
          return { app: host.app, actor: await login(host,email,password) }
        } })
    } finally { await host.close() }
  })
}
async function processReady(app: App) {
  for (let i=0; i<20; i++) {
    const batch = await app.processJobs()
    expect(batch.failed).toBe(0)
    if (!batch.claimed) return
  }
  throw Error('Run did not yield')
}

test('idempotent admission, fenced Job continuations, validated replay and definition pinning', async () => {
  const calls: string[] = []
  const draft = defineOperation({ name: 'articles.draft', input: z.string(), output: z.string(), workflow: 'transactional', access,
    run({ input,ctx }) { calls.push(ctx.actor.id); return input.trim() } })
  const flow = defineWorkflow({ name: 'articles.import', input: z.string(), version: 1, access,
    async run({ step,input }) { return step.run('draft',draft,input) } })
  const feature = defineModule({ name: 'articles',operations: [draft],workflows: [flow] })
  await fixture(feature,async ({ app,actor,sql,reopen }) => {
    const options = { actor,idempotencyKey: 'news' }
    const [id,duplicate] = await Promise.all([app.workflows.start(flow,' news ',options),app.workflows.start(flow.name,' news ',options)])
    expect(id).toBe(duplicate)
    await expect(app.workflows.start(flow,'other',options)).rejects.toThrow()
    await expect(app.workflows.start(flow,'forged',{ actor: { ...actor } })).rejects.toThrow()
    expect(await app.workflows.wait(id,{ actor,timeoutMs: 0 })).toMatchObject({ status: 'queued' })
    expect(await app.processJobs()).toMatchObject({ completed: 1 })
    expect(calls).toEqual([actor.id])
    const [row] = await sql`SELECT delivery,body FROM aonida_workflows.workflow_run WHERE id=${id}`
    expect(row!.body.commands[0].result).toBe('news')
    await app.jobs.enqueue('workflows.resume',{ id })
    const fresh = await reopen(feature)
    await processReady(fresh.app)
    expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'succeeded',output: 'news',attempts: 1 })
    expect(calls).toEqual([actor.id])
    const next = await fresh.app.workflows.start(flow,'new',fresh)
    const changed = await reopen({ ...feature, workflows: [defineWorkflow({ ...flow,version: 2 })] })
    await processReady(changed.app)
    expect(await changed.app.workflows.get(next,changed)).toMatchObject({ status: 'failed',code: 'INCOMPATIBLE' })
    expect(calls).toHaveLength(1)
  })
},60000)

test('ambiguous effects stop until audited resolution and idempotent retries reuse the key', async () => {
  const calls: string[] = []
  const flow = (mode: 'external'|'idempotent') => defineWorkflow({ name: 'payments.' + mode, version: 1, access, input: z.string(),
    async run({ step,input }) {
      return step.run('pay',defineStep({ name: 'payments.charge',mode,input: z.string(),output: z.number(),
        async run({ key }) {
          calls.push(key)
          if (mode === 'external' || calls.length === 2) throw new WorkflowRetry()
          return 2
        } }),input)
    } })
  const external = flow('external'), safe = flow('idempotent')
  await fixture({ name: 'payments',workflows: [external,safe] },async ({ app,actor,sql }) => {
    const id = await app.workflows.start(external,'a',{ actor })
    await processReady(app)
    const state = await app.workflows.get(id,{ actor })
    if (state?.status !== 'reconcile') throw Error(JSON.stringify(state))
    await expect(app.workflows.retry(id,{ actor })).rejects.toThrow()
    await app.workflows.reconcile(id,{ actor,key: state.pending[0]!,outcome: 'committed',output: 1,evidence: 'receipt-1' })
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'succeeded', output: 1 })
    const second = await app.workflows.start(safe,'b',{ actor })
    await app.processJobs()
    await sql`UPDATE aonida_jobs.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    await processReady(app)
    expect(await app.workflows.get(second,{ actor })).toMatchObject({ status: 'succeeded',output: 2,attempts: 2 })
    expect(calls).toHaveLength(3)
    expect(calls[1]).toBe(calls[2])
  })
},60000)

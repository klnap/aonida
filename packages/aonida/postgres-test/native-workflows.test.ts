import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { modules, workflows, Model, Event, Module, Operation, Workflow, Step, WorkflowRetry } from '../src/index.js'
import { text } from '../src/fields.js'
import { access, fixture, login, persisted, processReady } from './testing/workflows.js'

test('idempotent admission, fenced Job continuations, validated replay and definition pinning', async () => {
  const calls: string[] = []
  const draft = Operation.mutation({ name: 'articles.draft', input: z.string(), output: z.string(), workflow: 'transactional', access,
    run({ input,ctx }) { expect(() => modules.has('articles')).toThrow(/must declare/); calls.push(ctx.actor.id); return input.trim() } })
  const flow = Workflow({ name: 'articles.import', input: z.string(), version: 1, access,
    async run({ step,input }) {
      expect(() => modules.has('articles')).toThrow(/must declare/)
      return step.run('draft',draft,input)
    } })
  const feature = Module({ name: 'articles',operations: [draft],workflows: [flow] })
  await fixture(feature,async ({ app,host,actor,sql,reopen }) => {
    const options = { actor,idempotencyKey: 'news' }
    const [id,duplicate] = await Promise.all([host.dispatch(() => workflows.start(flow,' news ',options)),app.workflows.start(flow.name,' news ',options)])
    expect(id).toBe(duplicate)
    await expect(app.workflows.start(flow,'other',options)).rejects.toThrow()
    await expect(app.workflows.start(flow,'forged',{ actor: { ...actor } })).rejects.toThrow()
    expect(await app.workflows.wait(id,{ actor,timeoutMs: 0 })).toMatchObject({ status: 'queued' })
    expect(await app.processJobs()).toMatchObject({ completed: 1 })
    expect(calls).toEqual([actor.id])
    const row = await persisted(sql,id)
    expect(row.body.commands[0]!.result).toBe('news')
    await app.jobs.enqueue('workflows.resume',{ id })
    const fresh = await reopen(feature)
    await processReady(fresh.app)
    expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'succeeded',output: 'news',attempts: 1 })
    expect(calls).toEqual([actor.id])
    const next = await fresh.app.workflows.start(flow,'new',fresh)
    const changed = await reopen({ ...feature, workflows: [Workflow({ ...flow,version: 2 })] })
    await processReady(changed.app)
    expect(await changed.app.workflows.get(next,changed)).toMatchObject({ status: 'failed',code: 'INCOMPATIBLE' })
    expect(calls).toHaveLength(1)
  })
},60000)

test('ambiguous effects stop until audited resolution and idempotent retries reuse the key', async () => {
  const calls: string[] = []
  const flow = (mode: 'external'|'idempotent') => Workflow({ name: 'payments.' + mode, version: 1, access, input: z.string(),
    async run({ step,input }) {
      return step.run('pay',Step({ name: 'payments.charge',mode,input: z.string(),output: z.number(),
        async run({ key }) {
          expect(() => modules.has('payments')).toThrow(/must declare/)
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
    await app.workflows.reconcile(id,{ actor,...state.pendingInvocations[0]!,outcome: 'committed',output: 1,evidence: 'receipt-1' })
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'succeeded', output: 1 })
    const second = await app.workflows.start(safe,'b',{ actor })
    await app.processJobs()
    await sql`UPDATE public.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    await processReady(app)
    expect(await app.workflows.get(second,{ actor })).toMatchObject({ status: 'succeeded',output: 2,attempts: 2 })
    expect(calls).toHaveLength(3)
    expect(calls[1]).toBe(calls[2])
    const paid = await app.workflows.start(safe,'c',{ actor })
    await app.processJobs()
    expect(await app.workflows.cancel(paid,{ actor })).toMatchObject({
      status: 'compensationFailed',code: 'IRREVERSIBLE',outcome: 'committed',committedEffects: 1,retryable: false,
    })
  })
},60000)

test('nested provisioning joins parallel effects and resumes reverse compensation after a conflict', async () => {
  const calls: string[] = []
  let conflict = true
  const reserve = Operation.mutation({ name: 'order.reserve', workflow: 'transactional', input: z.string(),access,
    run({ input }) { calls.push('reserve:' + input); return { id: input, version: 1 } } })
  const release = Operation.mutation({ name: 'order.release', workflow: 'transactional',
    input: z.object({ id: z.string(), version: z.number().transform(n => n + 1) }),access,
    run({ input }) {
      if (input.version !== 2) throw Error('Release input was transformed twice')
      if (conflict && input.id === 'tenant') throw new Error('conflicting writer')
      calls.push('release:' + input.id)
      return input.version
    } })
  const undo = { compensate: release, prepare: (result: { id: string; version: number }) => result }
  const provision = Workflow({ name: 'tenant.provision',version: 1,input: z.boolean(),access,
    async run({ input,step }) {
      const tenant = await step.run('tenant',reserve,'tenant',undo)
      const [storage,seat] = await step.parallel('resources',[
        b => b.run('storage',reserve,'storage',undo),
        async b => {
          const seat = await b.run('seat',reserve,'seat',undo)
          if (input) throw Error('rejected after reservation')
          return seat.id
        },
      ])
      return [tenant.id,storage.id,seat]
    } })
  const order = Workflow({ name: 'order.fulfil', version: 1, input: z.boolean(),access,
    async run({ step,input }) {
      await step.run('stock',reserve,'stock',undo)
      return step.workflow('child',provision,input)
    } })
  await fixture({ name: 'order', operations: [reserve,release], workflows: [order,provision] }, async ({ app,actor }) => {
    const success = await app.workflows.start(provision,false,{ actor })
    await processReady(app)
    expect(await app.workflows.get(success,{ actor })).toMatchObject({ status: 'succeeded',output: ['tenant','storage','seat'] })
    const id = await app.workflows.start(order,true,{ actor })
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'compensationFailed',retryable: true,
      outcome: 'rolledBack',committedEffects: 4,compensatedEffects: 2 })
    expect(calls.slice(-2)).toEqual(['release:seat','release:storage'])
    conflict = false
    await app.workflows.retry(id,{ actor })
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'compensated',attempts: 9,committedEffects: 4,compensatedEffects: 4 })
    expect(calls.filter(s => s.startsWith('release'))).toEqual(['release:seat','release:storage','release:tenant','release:stock'])
  })
},60000)

test('returns correlate early and late events, release the worker, sleep, time out and cancel', async () => {
  const received = Event({ name: 'returns.received',durable: true,schema: z.object({ token: z.string() }) })
  const flow = Workflow({ name: 'returns.process',version: 1,access,input: z.string(),
    signals: [{ event: received,field: 'token' }],
    async run({ input,step }) {
      const outcome = await step.waitForEvent('receipt',received,{ field: 'token',equals: input,timeoutMs: input === 'expire' ? 10 : 60000 })
      if (outcome.kind === 'timeout') return 'expired'
      await step.sleep('backoff',5)
      return outcome.payload.token
    } })
  const feature = Module({ name: 'returns',events: [received],workflows: [flow] })
  await fixture(feature,async ({ app,actor,reopen,sql }) => {
    await app.events.emit(received,{ token: 'early' })
    expect(await app.processOutbox()).toMatchObject({ accepted: 1 })
    const early = await app.workflows.start(flow,'early',{ actor })
    const late = await app.workflows.start(flow,'late',{ actor })
    const expire = await app.workflows.start(flow,'expire',{ actor })
    const cancelled = await app.workflows.start(flow,'cancel',{ actor })
    await processReady(app)
    expect(await app.workflows.get(late,{ actor })).toMatchObject({ status: 'waiting' })
    expect(await app.workflows.cancel(cancelled,{ actor })).toMatchObject({ status: 'cancelled' })
    const fresh = await reopen(feature)
    for (const token of ['late','late','cancel','expire']) await fresh.app.events.emit(received,{ token })
    expect(await fresh.app.processOutbox()).toMatchObject({ accepted: 4 })
    await processReady(fresh.app)
    await new Promise(resolve => setTimeout(resolve,30))
    await processReady(fresh.app)
    for (const [id,output] of [[early,'early'],[late,'late'],[expire,'expired']] as const)
      expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'succeeded',output })
    expect(await fresh.app.workflows.get(cancelled,fresh)).toMatchObject({ status: 'cancelled' })
    expect(await sql`SELECT * FROM public.workflow_signal WHERE NOT closed`).toHaveLength(0)
  })
},60000)

test('explicit system profiles start from a durable subscription and a recurring Job', async () => {
  const event = Event({ name: 'catalog.sync', durable: true, schema: z.string() })
  const sync = Workflow({ name: 'catalog.import',version: 1,input: z.string(),access,
    system: { access: { permissions: [access.permission],models: [],locales: [] }, event,scheduleInput: 'schedule' },
    async run({ input }) { return input.toUpperCase() } })
  await fixture({ name: 'catalog',events: [event],workflows: [sync] },async ({ app,sql }) => {
    await app.events.emit(event,'event')
    expect(await app.processOutbox()).toMatchObject({ accepted: 1 })
    const schedule = await app.jobs.createSchedule({ name: 'workflows.start.catalog.import',input: {},everyMs: 60000 })
    await sql`UPDATE public.cms_job_schedule SET next_run_at=now() - interval '1 second' WHERE id=${schedule.id}`
    await processReady(app)
    expect(await sql`SELECT body->>'output' AS value FROM public.workflow_run ORDER BY value`)
      .toEqual([{ value: 'EVENT' },{ value: 'SCHEDULE' }])
  })
},60000)

test('current IAM intersects the start ceiling across nested calls, control requests and revocation', async () => {
  const calls: string[] = []
  const readAccess = { permission: 'teams:read' } as const
  const restricted = Operation.mutation({ name: 'team.extra', workflow: 'transactional', input: z.string(),access,
    run() { calls.push('escaped'); return 'unexpected' } })
  const read = Operation.mutation({ name: 'team.read', workflow: 'transactional', input: z.string(),access: readAccess,
    async run({ input,app,ctx }) {
      if (input === 'nested') return app.api.execute(restricted,input)
      calls.push(ctx.actor.id)
      return input
    } })
  const flow = Workflow({ name: 'team.process', version: 1,input: z.string(),access: readAccess,
    async run({ input,step }) { return step.run('read',read,input) } })
  await fixture({ name: 'team', operations: [restricted,read],workflows: [flow] }, async ({ host,actor: owner,app }) => {
    const iam = host.services.accessManagement
    const actorId = owner.id.replace(/^user:/,'')
    const reader = await iam.createRole({ name: 'Reader',actorId,permissions: ['teams:read'] })
    const broader = await iam.createRole({ name: 'Both',actorId,permissions: ['teams:read','documents:read'] })
    const email = 'reader@example.test', password = crypto.randomUUID()
    const invitation = await iam.createInvitation({ email,actorId,roleIds: [reader.id],expiresInDays: 1 })
    const person = { firstName: 'Read', lastName: 'Only' }
    const userId = await host.authentication.establishInvitedAccount({ ...person,email,password })
    await iam.acceptInvitation({ ...person,token: invitation.token,userId })
    const actor = await login(host,email,password)
    const nested = await app.workflows.start(flow,'nested',{ actor })
    const allowed = await app.workflows.start(flow,'read',{ actor })
    await iam.assignRoles({ actorId,userId,roleIds: [broader.id] })
    await processReady(app)
    expect(await app.workflows.get(nested,{ actor })).toMatchObject({ status: 'failed',code: 'ACCESS_DENIED' })
    expect(await app.workflows.get(allowed,{ actor })).toMatchObject({ status: 'succeeded' })
    const revoked = await app.workflows.start(flow,'blocked',{ actor })
    await iam.assignRoles({ actorId,userId,roleIds: [] })
    await processReady(app)
    expect(await app.workflows.get(revoked,{ actor: owner })).toMatchObject({ status: 'failed',code: 'ACCESS_DENIED' })
    await expect(app.workflows.retry(revoked,{ actor: owner })).rejects.toThrow()
    await expect(app.workflows.cancel(revoked,{ actor })).rejects.toThrow()
    await expect(app.workflows.start(flow,'blocked',{ actor })).rejects.toThrow()
    expect(calls).toEqual([actor.id])
  })
},60000)

test('CMS draft import and conditional product publication use real managed document Operations', async () => {
  const models = ['article','product'].map(name => Model({ name, localization: 'none',lifecycle: { drafts: true, revisions: true },schema: { title: text({ required: false }) } }))
  const data = z.object({ title: z.string() })
  const saved = z.object({ id: z.string(),version: z.number() })
  const draft = (model: string) => Operation.mutation({ name: model + '.draft',workflow: 'transactional',access,input: data,output: saved,
    async run({ ctx,input }) {
      const row = await ctx.documents.create({ model,data: input })
      return { id: row.id,version: row.version! }
    } })
  const article = draft('article'), product = draft('product')
  const publish = Operation.mutation({ name: 'product.publish',workflow: 'transactional',access,input: saved,
    async run({ ctx,input }) {
      return (await ctx.documents.publish({ model: 'product',id: input.id,expectedVersion: input.version })).id
    } })
  const articles = Workflow({ name: 'article.import',version: 1,access,input: data,
    async run({ input,step }) { return step.run('draft',article,input) } })
  const products = Workflow({ name: 'product.sync',version: 1,access,
    input: z.array(z.object({ sku: z.string(),title: z.string(),publish: z.boolean() })),
    async run({ input,step }) {
      const ids = []
      for (const item of input) {
        const row = await step.run('draft/' + item.sku,product,{ title: item.title.toUpperCase() })
        if (item.publish) ids.push(await step.run('publish/' + item.sku,publish,row))
      }
      return ids
    } })
  await fixture({ name: 'catalog', models, operations: [article,product,publish],workflows: [articles,products] },async ({ app,actor }) => {
    const news = await app.workflows.start(articles,{ title: 'News' },{ actor })
    const sync = await app.workflows.start(products,[{ sku: 'A',title: 'hat',publish: true },{ sku: 'B',title: 'bag',publish: false }],{ actor })
    await processReady(app)
    expect(await app.workflows.get(news,{ actor })).toMatchObject({ status: 'succeeded' })
    expect(await app.workflows.get(sync,{ actor })).toMatchObject({ status: 'succeeded' })
    expect(await app.api.find({ pagination: { total: true }, model: 'article' },{ actor })).toMatchObject({ pagination: { total: { items: 1 } },results: [{ title: 'News' }] })
    expect(await app.api.find({ pagination: { total: true }, model: 'product',stage: 'published' },{ actor })).toMatchObject({ pagination: { total: { items: 1 } },results: [{ title: 'HAT' }] })
  })
},60000)

test('timeouts require reconciliation, validation precedes entry, and terminal delivery can be repaired', async () => {
  let calls = 0
  const send = Step({ name: 'supplier.send',mode: 'external',input: z.string().min(1),output: z.string(),timeoutMs: 20,
    async run({ signal }) {
      calls++
      await new Promise<void>(resolve => signal.addEventListener('abort',() => resolve(),{ once: true }))
      return 'late'
    } })
  const flow = Workflow({ name: 'supplier.post',version: 1,access,input: z.string(),
    async run({ step,input }) { return step.run('send',send,input) } })
  await fixture({ name: 'supplier',workflows: [flow] },async ({ app,actor,sql,host }) => {
    expect((await host.services.diagnostics()).checks).toContainEqual(expect.objectContaining({ capability: 'workflows',status: 'healthy' }))
    const bad = await app.workflows.start(flow,'',{ actor })
    await processReady(app)
    expect(await app.workflows.get(bad,{ actor })).toMatchObject({ status: 'failed' })
    expect(calls).toBe(0)
    const id = await app.workflows.start(flow,'value',{ actor })
    const row = await persisted(sql,id)
    await app.jobs.cancel(row.delivery!)
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ code: 'DELIVERY_EXHAUSTED', retryable: true })
    await app.workflows.retry(id,{ actor })
    await processReady(app)
    const result = await app.workflows.get(id,{ actor })
    if (result?.status !== 'reconcile') throw Error(JSON.stringify(result))
    await expect(app.workflows.reconcile(id,{ actor,...result.pendingInvocations[0]!,outcome: 'committed',output: 1,evidence: 'receipt' })).rejects.toThrow()
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'reconcile' })
    expect((await host.services.diagnostics()).checks).toContainEqual(expect.objectContaining({ capability: 'workflows',status: 'degraded' }))
    expect(calls).toBe(1)
  })
},60000)

test('worker shutdown reaches the transactional Operation and leaves its occurrence recoverable', async () => {
  const controller = new AbortController()
  let calls = 0
  const write = Operation.mutation({ name: 'sync.write', input: z.string(), access, workflow: 'transactional',
    async run({ ctx,input }) {
      if (++calls === 1) {
        expect(ctx.signal).toBeInstanceOf(AbortSignal)
        controller.abort()
        ctx.signal!.throwIfAborted()
      }
      return input
    } })
  const flow = Workflow({ name: 'sync.import', input: z.string(), version: 1, access,
    async run({ step,input }) { return step.run('write',write,input) } })
  await fixture({ name: 'sync', operations: [write], workflows: [flow] }, async ({ app,actor,sql }) => {
    const id = await app.workflows.start(flow,'text',{ actor })
    await app.processJobs({ signal: controller.signal })
    expect(controller.signal.aborted).toBe(true)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ completed: 0 })
    await sql`UPDATE public.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'succeeded',output: 'text' })
    expect(calls).toBe(2)
  })
},60000)

test('cancellation during an idempotent retry delay preserves the uncertain provider receipt', async () => {
  let submissions = 0
  const charge = Step({ name: 'billing.charge',mode: 'idempotent',input: z.string(),output: z.string(),
    async run() {
      submissions++
      throw new WorkflowRetry()
    } })
  const flow = Workflow({ name: 'billing.collect',version: 1,input: z.string(),access,
    async run({ step,input }) { return step.run('charge',charge,input) } })
  const feature = { name: 'billing',workflows: [flow] }
  await fixture(feature,async ({ app,actor,sql,reopen }) => {
    const id = await app.workflows.start(flow,'invoice',{ actor })
    await app.processJobs()
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'queued',attempts: 1 })
    await expect(app.workflows.reconcile(id,{ actor,key: '["charge"]',invocation: 1,outcome: 'noEffect',
      evidence: 'premature' })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    const state = await app.workflows.cancel(id,{ actor })
    expect(state).toMatchObject({ status: 'reconcile',outcome: 'unknown',committedEffects: 0,pending: ['["charge"]'] })
    expect(await app.workflows.reconcile(id,{ actor,key: '["charge"]',invocation: 1,outcome: 'committed',
      output: 'charged',evidence: 'receipt-1' })).toMatchObject({ status: 'compensationFailed',code: 'IRREVERSIBLE' })
    const terminal = await persisted(sql,id)
    await sql`UPDATE public.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    await app.jobs.enqueue('workflows.resume',{ id })
    const fresh = await reopen(feature)
    await processReady(fresh.app)
    await expect(fresh.app.workflows.reconcile(id,{ actor: fresh.actor,key: '["charge"]',invocation: 1,
      outcome: 'noEffect',evidence: 'late' })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await persisted(sql,id)).toEqual(terminal)
    expect(submissions).toBe(1)
  })
},60000)

test('interrupted deliveries cannot invoke a transactional occurrence a fourth time', async () => {
  let controller = new AbortController()
  let calls = 0
  const write = Operation.mutation({ name: 'sync.write',input: z.string(),access,workflow: 'transactional',
    async run({ ctx,input }) {
      calls++
      controller.abort()
      ctx.signal!.throwIfAborted()
      return input
    } })
  const flow = Workflow({ name: 'sync.import',version: 1,input: z.string(),access,
    async run({ step,input }) { return step.run('write',write,input) } })
  await fixture({ name: 'sync',operations: [write],workflows: [flow] },async ({ app,actor,sql }) => {
    const id = await app.workflows.start(flow,'text',{ actor })
    for (let i=0; i<4; i++) {
      controller = new AbortController()
      await app.processJobs({ signal: controller.signal })
      await sql`UPDATE public.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    }
    expect(calls).toBe(3)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({
      status: 'failed',code: 'ACTION_FAILED',outcome: 'rolledBack',attempts: 3,completed: 0,retryable: false,
    })
    expect(await sql`SELECT delivery FROM public.workflow_run WHERE id=${id}`).toEqual([{ delivery: null }])
  })
},60000)

test('reconciliation binds both decisions to the inspected provider invocation', async () => {
  let calls = 0
  const send = Step({ name: 'supplier.send',mode: 'external',input: z.string(),output: z.string(),
    async run() { calls++; throw Error('response lost') } })
  const flow = Workflow({ name: 'supplier.order',version: 1,access,input: z.string(),
    async run({ step,input }) { return step.run('send',send,input) } })
  await fixture({ name: 'supplier',workflows: [flow] },async ({ app,actor,sql }) => {
    const id = await app.workflows.start(flow,'order',{ actor })
    await processReady(app)
    const first = { actor,key: '["send"]',invocation: 1,outcome: 'noEffect' as const,evidence: 'audit-1' }
    const uncertain = await persisted(sql,id)
    expect(uncertain.body.error!.outcome).toBe('unknown')
    const resolve = app.workflows.reconcile
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ pendingInvocations: [{ key: first.key,invocation: 1 }] })
    await Promise.all([resolve(id,first),resolve(id,first)])
    expect(await resolve(id,first)).toMatchObject({ status: 'queued' })
    await expect(resolve(id,{ ...first,evidence: 'other' })).rejects.toThrow()
    await processReady(app)
    await expect(resolve(id,first)).rejects.toThrow()
    await expect(resolve(id,{ ...first,outcome: 'committed',output: 'old' })).rejects.toThrow()
    const second = await app.workflows.get(id,{ actor })
    if (second?.status !== 'reconcile') throw Error('Expected another uncertainty')
    expect(second.pendingInvocations).toEqual([{ key: first.key,invocation: 2 }])
    const receipt = { actor,...second.pendingInvocations[0]!,outcome: 'committed' as const,output: 'ok',evidence: 'audit-2' }
    await Promise.all([resolve(id,receipt),resolve(id,receipt)])
    await processReady(app)
    expect(await resolve(id,receipt)).toMatchObject({ status: 'succeeded',output: 'ok' })
    await expect(resolve(id,{ ...receipt,output: 'changed' })).rejects.toThrow()
    await expect(resolve(id,{ ...first,invocation: 2 })).rejects.toThrow()
    const row = await persisted(sql,id)
    expect(row.body.resolutions).toMatchObject([
      { invocation: 1,evidence: 'audit-1',outcome: 'noEffect' },
      { invocation: 2,evidence: 'audit-2',outcome: 'committed' },
    ])
    expect(calls).toBe(2)
  })
},60000)

test('checkpoint locks serialize IAM revocation with local effects', async () => {
  const event = Event({ name: 'audit.saved',durable: true,schema: z.string() })
  let beforeCheckpoint: (() => Promise<void>) | undefined
  const write = Operation.mutation({ name: 'audit.write',workflow: 'transactional',access,input: z.string(),
    async run({ input,app }) {
      await app.events.emit(event,input)
      await beforeCheckpoint?.()
      return input
    } })
  const flow = Workflow({ name: 'audit.record',version: 1,input: z.string(),access,
    async run({ input,step }) {
      const result = await step.run('save',write,input,{ compensate: write,prepare: () => 'release' })
      if (input === 'undo') throw Error('release required')
      return result
    } })
  await fixture({ name: 'audit',events: [event],operations: [write],workflows: [flow],
    subscriptions: [host => host.events.on(event,async () => {},{ id: 'audit.observe' })] },
  async ({ host,actor: owner,app,sql }) => {
    const iam = host.services.accessManagement
    const actorId = owner.id.slice(5)
    const role = await iam.createRole({ name: 'Reader',actorId,permissions: [access.permission] })
    async function invite(email: string) {
      const password = crypto.randomUUID()
      const invitation = await iam.createInvitation({ email,actorId,roleIds: [role.id],expiresInDays: 1 })
      const person = { firstName: 'Read', lastName: 'Only' }
      const userId = await host.authentication.establishInvitedAccount({ ...person,email,password })
      await iam.acceptInvitation({ ...person,token: invitation.token,userId })
      return { userId,actor: await login(host,email,password) }
    }
    const { userId,actor } = await invite('reader@example.test')
    const other = await invite('other@example.test')
    await sql.unsafe(`CREATE FUNCTION checkpoint_barrier() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.body->'attempts'->-1->>'outcome' = 'completed' THEN PERFORM pg_advisory_xact_lock(931); END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER checkpoint BEFORE UPDATE ON public.workflow_run
        FOR EACH ROW EXECUTE FUNCTION checkpoint_barrier()`)
    // Observe the actual lock chain, without assuming an elapsed delay means a writer blocked.
    async function commitFirst(mutate: () => Promise<unknown>) {
      await sql`SELECT pg_advisory_lock(931)`
      const worker = app.processJobs()
      let revoked = false
      let revoke: Promise<void> | undefined
      try {
        const deadline = AbortSignal.timeout(10000)
        let blocker
        do {
          deadline.throwIfAborted()
          ;[blocker] = await sql`SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`
        } while (!blocker)
        revoke = mutate().then(() => { revoked = true })
        while (!revoked) {
          deadline.throwIfAborted()
          if ((await sql`SELECT pid FROM pg_stat_activity WHERE ${blocker.pid}::int = ANY(pg_blocking_pids(pid))`).length) break
        }
        expect(revoked).toBe(false)
        // Another principal can change assignments even while sharing this role.
        await iam.assignRoles({ actorId,userId: other.userId,roleIds: [] })
      } finally {
        await sql`SELECT pg_advisory_unlock(931)`
        await Promise.all([worker,revoke])
      }
      expect(revoked).toBe(true)
    }
    const effects = () => sql`SELECT * FROM public.content_outbox_event`
    const inspect = (id: typeof forward) => app.workflows.get(id,{ actor: owner })
    const forward = await app.workflows.start(flow,'save',{ actor })
    await commitFirst(() => iam.assignRoles({ actorId,userId,roleIds: [] }))
    expect(await inspect(forward)).toMatchObject({ completed: 1 })
    expect(await effects()).toHaveLength(1)
    await processReady(app)

    const teamId = (await iam.createTeam({ name: 'Editorial' })).id
    const membership = (add: boolean) => iam.changeTeamMembers({ actorId,teamId,
      addUserIds: add ? [userId] : [],removeUserIds: add ? [] : [userId] })
    await iam.changeTeamRoles({ actorId,teamId,addRoleIds: [role.id],removeRoleIds: [] })
    await membership(true)
    const inherited = await app.workflows.start(flow,'save',{ actor })
    await commitFirst(() => membership(false))
    expect(await inspect(inherited)).toMatchObject({ completed: 1 })
    await processReady(app)
    await membership(true)
    const cleanup = await app.workflows.start(flow,'undo',{ actor })
    await app.processJobs()
    await app.processJobs()
    expect(await inspect(cleanup)).toMatchObject({ status: 'compensating' })
    await commitFirst(() => iam.updateRole({ actorId,id: role.id,expectedVersion: role.version,
      name: role.name,permissions: [] }))
    expect(await inspect(cleanup)).toMatchObject({ status: 'compensated' })
    expect(await effects()).toHaveLength(4)

    // Mutate from the controller outside the Operation's transaction context.
    async function revokeFirst(mutate: () => Promise<void>) {
      let entered!: () => void, resume!: () => void
      const started = new Promise<void>(resolve => { entered = resolve })
      const release = new Promise<void>(resolve => { resume = resolve })
      beforeCheckpoint = () => { entered(); return release }
      const worker = app.processJobs()
      try {
        await Promise.race([started,worker.then(() => { throw Error('Operation did not start') })])
        await mutate()
      } finally {
        resume()
        await worker
        beforeCheckpoint = undefined
      }
    }
    await iam.updateRole({ actorId,id: role.id,expectedVersion: role.version+1,name: role.name,permissions: [access.permission] })
    const blocked = await app.workflows.start(flow,'save',{ actor })
    await revokeFirst(() => iam.changeTeamRoles({ actorId,teamId,addRoleIds: [],removeRoleIds: [role.id] }))
    expect(await inspect(blocked)).toMatchObject({ status: 'failed',code: 'ACCESS_DENIED',completed: 0 })
    expect(await effects()).toHaveLength(4)
    await iam.assignRoles({ actorId,userId,roleIds: [role.id] })
    const partial = await app.workflows.start(flow,'undo',{ actor })
    await app.processJobs()
    await app.processJobs()
    await revokeFirst(() => iam.assignRoles({ actorId,userId,roleIds: [] }))
    expect(await inspect(partial)).toMatchObject({ status: 'compensationFailed',code: 'ACCESS_DENIED' })
    expect(await effects()).toHaveLength(5)
    const row = await persisted(sql,partial)
    expect(row.delivery).toBeNull()
    expect(row.body.commands[0]!.undo!.released).toBeUndefined()
    expect(row.body.attempts.at(-1)!.outcome).toBe('rolledBack')

    await iam.assignRoles({ actorId,userId,roleIds: [role.id] })
    const disabled = await app.workflows.start(flow,'save',{ actor })
    const profile = await iam.getOwnProfile(userId)
    await commitFirst(() => iam.setUserStatus({ actorId,userId,expectedVersion: profile!.version,status: 'inactive' }))
    expect(await inspect(disabled)).toMatchObject({ completed: 1 })
    await processReady(app)
    expect(await inspect(disabled)).toMatchObject({ status: 'failed',code: 'ACCESS_DENIED',outcome: 'notStarted',committedEffects: 1 })
    expect(await effects()).toHaveLength(6)
  })
},60000)

test('completed waits and prior receipts stay separate from the failed action outcome', async () => {
  const ready = Event({ name: 'audit.ready',durable: true,schema: z.object({ token: z.string() }) })
  const write = Operation.mutation({ name: 'audit.write',workflow: 'transactional',access,input: z.string(),
    run({ input }) { if (input === 'fail') throw Error('rollback'); return input } })
  const flow = Workflow({ name: 'audit.check',version: 1,input: z.string(),access,
    signals: [{ event: ready,field: 'token' }],
    async run({ input,step }) {
      if (input === 'timer') await step.sleep('timer',1)
      else if (input === 'event') await step.waitForEvent('event',ready,{ field: 'token',equals: input,timeoutMs: 60000 })
      else await step.run('write',write,input)
      return step.run('fail',write,'fail')
    } })
  await fixture({ name: 'audit',events: [ready],operations: [write],workflows: [flow] },async ({ app,actor,sql }) => {
    await app.events.emit(ready,{ token: 'event' })
    await app.processOutbox()
    for (const input of ['timer','event','receipt']) {
      const id = await app.workflows.start(flow,input,{ actor })
      await app.processJobs()
      await processReady(app)
      const row = await persisted(sql,id)
      expect(row.body.commands[0]!.done).toBe(true)
      if (input === 'event') expect(row.body.commands[0]!.result).toMatchObject({ kind: 'event' })
      expect(row.body.attempts.at(-1)).toMatchObject({ key: '["fail"]',outcome: 'rolledBack' })
      expect(row.body.error!.outcome).toBe('rolledBack')
      expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'failed',completed: 1,
        outcome: 'rolledBack',committedEffects: input === 'receipt' ? 1 : 0,compensatedEffects: 0 })
    }
    const stranded = await app.workflows.start(flow,'receipt',{ actor })
    await app.processJobs()
    const row = await persisted(sql,stranded)
    await app.jobs.cancel(row.delivery!)
    await processReady(app)
    expect(await app.workflows.get(stranded,{ actor })).toMatchObject({
      status: 'failed',code: 'DELIVERY_EXHAUSTED',outcome: 'notStarted',committedEffects: 1,
    })
  })
},60000)

test('parallel failure selection survives restart, reconciliation and reversed local settlement', async () => {
  let release!: () => void, barrier!: Promise<void>, first = ''
  const restricted = Operation.mutation({ name: 'review.restricted',access: { permission: 'documents:write' },
    workflow: 'transactional',input: z.string(),run() { return 'unexpected' } })
  const local = Operation.mutation({ name: 'review.local',access,workflow: 'transactional',input: z.string(),
    async run({ input,app }) {
      if (first !== input) await barrier
      if (input === 'deny') return app.api.execute(restricted,input)
      if (input === 'retry') throw new WorkflowRetry()
      throw Error('rejected')
    } })
  const provider = Step({ name: 'review.provider',mode: 'external',input: z.string(),output: z.string(),
    async run() { throw Error('response lost') } })
  const flow = Workflow({ name: 'review.flow',version: 1,input: z.array(z.string()),access,
    async run({ step,input }) {
      return step.parallel('fork',[
        b => b.run('left',local,input[0]!), b => b.run('right',local,input[1]!),
        b => b.run('provider',provider,'request'),
      ])
    } })
  const feature = { name: 'review',operations: [restricted,local],workflows: [flow] }
  await fixture(feature,async ({ app,actor: owner,host,sql,reopen }) => {
    const actorId = owner.id.slice(5), iam = host.services.accessManagement
    const role = await iam.createRole({ actorId,name: 'Read',permissions: [access.permission] })
    const email = 'reader@example.test', password = crypto.randomUUID()
    const person = { firstName: 'Read',lastName: 'Only' }
    const invitation = await iam.createInvitation({ email,actorId,roleIds: [role.id],expiresInDays: 1 })
    const userId = await host.authentication.establishInvitedAccount({ ...person,email,password })
    await iam.acceptInvitation({ ...person,token: invitation.token,userId })
    const actor = await login(host,email,password)
    const cases = []
    for (const [left,right] of [['deny','fail'],['deny','retry'],['fail','retry']] as const) {
      for (const outcome of ['committed','noEffect'] as const) for (const index of [0,1] as const) {
        const input = [left,right]
        first = input[index]!
        barrier = new Promise<void>(resolve => { release = resolve })
        const id = await app.workflows.start(flow,input,{ actor })
        const processing = app.processJobs()
        try {
          const deadline = AbortSignal.timeout(6000)
          for (;;) {
            deadline.throwIfAborted()
            const row = await persisted(sql,id)
            if (row.body.attempts[index]?.outcome === 'rolledBack') break
            await new Promise(resolve => setTimeout(resolve,5))
          }
        } finally { release(); await processing }
        const state = await app.workflows.get(id,{ actor: owner })
        if (state?.status !== 'reconcile') throw Error('Expected unresolved provider')
        expect(state).toMatchObject({ outcome: 'unknown',retryable: false,attempts: 3 })
        const joined = await persisted(sql,id)
        expect(joined.body.error).toEqual({ attempt: 1,code: left === 'deny' ? 'ACCESS_DENIED' : 'ACTION_FAILED',
          outcome: 'rolledBack',retryable: left === 'deny' && right === 'retry' })
        cases.push({ id,left,right,outcome,pending: state.pendingInvocations[0]! })
      }
    }
    const fresh = await reopen(feature)
    for (const { id,left,right,outcome,pending } of cases) {
      const expected = { code: left === 'deny' ? 'ACCESS_DENIED' : 'ACTION_FAILED',
        outcome: 'rolledBack',retryable: left === 'deny' && right === 'retry' }
      const result = await fresh.app.workflows.reconcile(id,{ actor: fresh.actor,...pending,
        ...(outcome === 'committed' ? { outcome,output: 'verified' } : { outcome }),evidence: 'audit' })
      expect(result).toMatchObject({ ...expected,status: 'failed',committedEffects: outcome === 'committed' ? 1 : 0 })
      const row = await persisted(sql,id)
      expect(row.delivery).toBeNull()
      expect(row.body).not.toHaveProperty('cause')
      expect(row.body.error).toMatchObject({ ...expected,attempt: 1 })
      expect(row.body.attempts).toMatchObject([
        { outcome: 'rolledBack',failure: expected.code },
        { outcome: 'rolledBack',failure: right === 'retry' ? 'RETRY' : 'ACTION_FAILED' },
        { outcome: 'unknown',failure: 'ACTION_FAILED' },
      ])
      if (!expected.retryable) await expect(fresh.app.workflows.retry(id,fresh)).rejects.toThrow()
      else if (outcome === 'committed') {
        await fresh.app.workflows.retry(id,fresh)
        await processReady(fresh.app)
        expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({
          ...expected,status: 'failed',attempts: 5,committedEffects: 1,
        })
      }
    }
  })
},60000)

test('partial reconciliation preserves the forward failure through cancellation and cleanup retry', async () => {
  let conflict = true, calls = 0
  const effect = Operation.mutation({ name: 'stock.change',access,workflow: 'transactional',input: z.string(),
    run({ input }) {
      if (input === 'reject' || input === 'release' && conflict) throw Error('version conflict')
      return input
    } })
  const provider = Step({ name: 'stock.notify',mode: 'external',input: z.string(),output: z.string(),
    async run() { calls++; throw Error('response lost') } })
  const flow = Workflow({ name: 'stock.reserve',version: 1,input: z.string(),access,
    async run({ step,input }) {
      await step.run('hold',effect,input,{ compensate: effect,prepare: () => 'release' })
      return step.parallel('fork',[
        b => b.run('reject',effect,'reject'),
        b => b.run('a',provider,'a'), b => b.run('b',provider,'b'),
      ])
    } })
  const feature = { name: 'stock',operations: [effect],workflows: [flow] }
  await fixture(feature,async ({ app,actor,sql,reopen }) => {
    const ids = []
    for (const cancel of [false,true]) {
      const id = await app.workflows.start(flow,'reserve',{ actor })
      ids.push(id)
      await processReady(app)
      const pending = cancel ? await app.workflows.cancel(id,{ actor }) : await app.workflows.get(id,{ actor })
      if (pending?.status !== 'reconcile') throw Error('Expected two unresolved calls')
      const [a,b] = pending.pendingInvocations
      const decision = { actor,outcome: 'noEffect' as const,evidence: 'verified' }
      await expect(app.workflows.reconcile(id,{ ...decision,key: '["hold"]',invocation: 1 }))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await expect(app.workflows.reconcile(id,{ ...decision,key: a!.key,invocation: b!.invocation })).rejects.toThrow()
      expect(await app.workflows.reconcile(id,{ ...decision,...b! })).toMatchObject({
        status: 'reconcile',pendingInvocations: [a],retryable: false,outcome: 'unknown',
      })
      const partial = await persisted(sql,id)
      expect(partial.delivery).toBeNull()
      expect(partial.body.error).toEqual({ attempt: 2,code: 'ACTION_FAILED',outcome: 'rolledBack',retryable: false })
      expect(await app.workflows.reconcile(id,{ ...decision,...a! })).toMatchObject({ status: 'compensating' })
      await processReady(app)
      const error = { code: 'ACTION_FAILED',outcome: 'rolledBack',retryable: true }
      expect(await app.workflows.get(id,{ actor })).toMatchObject({ ...error,status: 'compensationFailed',compensatedEffects: 0 })
      const failed = await persisted(sql,id)
      expect(failed.body.error).toEqual({ ...error,attempt: 5 })
      expect(failed.body.attempts[4]!.key).toBe('undo:["hold"]')
    }
    conflict = false
    const fresh = await reopen(feature)
    for (const id of ids) {
      await fresh.app.workflows.retry(id,fresh)
      await processReady(fresh.app)
      expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'compensated',attempts: 6,compensatedEffects: 1 })
      const row = await persisted(sql,id)
      expect(row.body.error).toBeUndefined()
      expect(row.body.attempts.filter(a => a.failure)).toHaveLength(4)
      expect(row.body.resolutions).toHaveLength(2)
    }
    expect(calls).toBe(4)
  })
},60000)

test('reconciliation validates the admitted calls before advancing a completed parallel sibling',async () => {
  const calls: string[] = []
  const send = Step({ name: 'supplier.send',mode: 'external',input: z.string(),output: z.string(),
    async run({ input }) { calls.push(input); throw Error('lost response') } })
  const flow = Workflow({ name: 'supplier.batch',version: 1,input: z.string(),access,
    async run({ step,input }) {
      return step.parallel('batch',[
        async b => {
          const receipt = await b.run('first',send,input)
          if (receipt === 'rejected') throw Error('business rejection after receipt')
          return receipt
        },
        b => b.run('second',send,'second'),
      ])
    } })
  const feature = { name: 'supplier',workflows: [flow] }
  await fixture(feature,async ({ app,actor,reopen,sql }) => {
    const id = await app.workflows.start(flow,'first',{ actor })
    await processReady(app)
    const snapshot = await app.workflows.get(id,{ actor })
    if (snapshot?.status !== 'reconcile') throw Error('Expected two unresolved calls')
    const [first,second] = snapshot.pendingInvocations
    const receipt = { actor,...first!,outcome: 'committed' as const,output: 'rejected',evidence: 'receipt-1' }
    expect(await app.workflows.reconcile(id,receipt)).toMatchObject({ status: 'reconcile',pendingInvocations: [second] })
    const fresh = await reopen(feature)
    const decision = { actor: fresh.actor,...second!,outcome: 'committed' as const,evidence: 'receipt-2' }
    await expect(fresh.app.workflows.reconcile(id,{ ...decision,output: 123 })).rejects.toThrow()
    expect(await fresh.app.workflows.reconcile(id,{ ...decision,output: 'accepted' })).toMatchObject({
      status: 'queued',committedEffects: 2,
    })
    await processReady(fresh.app)
    expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'failed',code: 'WORKFLOW_FAILED',committedEffects: 2 })
    expect((await persisted(sql,id)).body.resolutions).toHaveLength(2)
    expect(calls).toEqual(['first','second'])
  })
},30000)

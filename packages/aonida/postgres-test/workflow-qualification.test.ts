import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Event, Model, Operation, Step, Workflow, WorkflowRetry } from '../src/index.js'
import { text } from '../src/fields.js'
import { access, fixture, login, persisted, processReady } from './testing/workflows.js'

function barrier() {
  let open!: () => void
  const ready = new Promise<void>(resolve => { open = resolve })
  return { open,ready }
}

test('document, nested operation, outbox and checkpoint share cancellation and commit fate',async () => {
  const started = barrier(), release = barrier()
  const model = Model({ name: 'reservation',localization: 'none',lifecycle: { drafts: true, revisions: true },schema: { title: text({ required: false }) } })
  const created = Event({ name: 'reserve.created',durable: true,schema: z.string() })
  const receipt = z.object({ id: z.string(),version: z.number() })
  const insert = Operation.mutation({ name: 'reserve.insert',workflow: 'transactional',access,input: z.string(),
    async run({ ctx,input,app }) {
      const row = await ctx.documents.create({ model: 'reservation',data: { title: input } })
      await app.events.emit(created,row.id)
      return { id: row.id,version: row.version! }
    } })
  let loseAck = false
  const reserve = Operation.mutation({ name: 'reserve.hold',workflow: 'transactional',access,input: z.string(),output: receipt,
    async run({ input,app }) {
      const row = await app.api.execute(insert,input)
      if (input === 'cancel') { started.open(); await release.ready }
      if (input === 'commit') loseAck = true
      return input === 'invalid' ? { ...row,version: NaN } : row
    } })
  const undo = Operation.mutation({ name: 'reserve.release',workflow: 'transactional',access,input: receipt,
    async run({ ctx,input }) {
      return (await ctx.documents.update({ model: 'reservation',id: input.id,expectedVersion: input.version,
        data: { title: 'released' } })).id
    } })
  const edit = Operation.mutation({ name: 'reserve.edit',access,input: receipt,
    async run({ ctx,input }) {
      return (await ctx.documents.update({ model: 'reservation',id: input.id,expectedVersion: input.version,
        data: { title: 'newer' } })).id
    } })
  const flow = Workflow({ name: 'reserve.order',version: 1,input: z.string(),access,
    async run({ step,input }) {
      return step.run('hold',reserve,input,{ compensate: undo,prepare: row => row })
    } })
  const feature = { name: 'reserve',models: [model],operations: [reserve,insert,undo,edit],events: [created],workflows: [flow],
    subscriptions: [(app: Pick<import('../src/index.js').App,'events'>) => app.events.on(created,async () => {},{ id: 'reserve.record' })] }
  await fixture(feature,async ({ app,actor,sql,host,reopen }) => {
    const rows = () => app.api.find({ pagination: { total: true }, model: 'reservation' },{ actor })
    const events = () => sql`SELECT id FROM public.content_outbox_event`
    const invalid = await app.workflows.start(flow,'invalid',{ actor })
    await processReady(app)
    expect(await app.workflows.get(invalid,{ actor })).toMatchObject({ status: 'failed',outcome: 'rolledBack',committedEffects: 0 })
    const cancelled = await app.workflows.start(flow,'cancel',{ actor })
    const worker = app.processJobs({ limit: 1 })
    try {
      await started.ready
      expect(await rows()).toMatchObject({ pagination: { total: { items: 0 } } })
      expect(await app.workflows.cancel(cancelled,{ actor })).toMatchObject({ status: 'cancelled' })
    } finally { release.open(); await worker }
    for (const id of [invalid,cancelled]) {
      const row = await persisted(sql,id)
      expect(row.delivery).toBeNull()
      expect(row.body.commands[0]).not.toHaveProperty('undo')
      expect(row.body.commands[0]).not.toHaveProperty('result')
    }
    expect(await events()).toHaveLength(0)
    expect(await rows()).toMatchObject({ pagination: { total: { items: 0 } } })
    const ids = await Promise.all(Array.from({ length: 5 },() =>
      app.workflows.start(flow,'commit',{ actor,idempotencyKey: 'order-1' })))
    expect(new Set(ids).size).toBe(1)
    const id = ids[0]!
    // Lose the adapter acknowledgement only after the actual transaction returned.
    const db = host.services.database!
    const transaction = db.transaction.bind(db)
    let lost = 0
    db.transaction = async callback => {
      const result = await transaction(callback)
      if (loseAck) { loseAck = false; lost++; throw Error('lost commit response') }
      return result
    }
    try { await app.processJobs({ limit: 1 }) } finally { db.transaction = transaction }
    expect(lost).toBe(1)
    const row = await persisted(sql,id)
    expect(row.delivery).toBeTruthy()
    expect(row.body).toMatchObject({ status: 'queued',attempts: [{ outcome: 'completed' }] })
    const saved = receipt.parse(row.body.commands[0]!.result)
    expect(row.body.commands[0]!.undo?.input).toEqual(saved)
    expect(await events()).toHaveLength(1)
    expect(await rows()).toMatchObject({ pagination: { total: { items: 1 } },results: [{ id: saved.id,title: 'commit' }] })
    await app.api.execute(edit,saved,{ actor })
    expect(await app.workflows.cancel(id,{ actor })).toMatchObject({ status: 'compensating' })
    const fresh = await reopen(feature)
    await processReady(fresh.app)
    for (let i=0;i<2;i++) {
      expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({
        status: 'compensationFailed',committedEffects: 1,compensatedEffects: 0,outcome: 'rolledBack',retryable: true,
      })
      if (!i) { await fresh.app.workflows.retry(id,fresh); await processReady(fresh.app) }
    }
    expect(await fresh.app.api.find({ pagination: { total: true }, model: 'reservation' },fresh)).toMatchObject({ pagination: { total: { items: 1 } },results: [{ title: 'newer' }] })
    expect(await events()).toHaveLength(1)
  })
},45000)

test('independent provider receipts survive rejection, lost response, invalid output and worker shutdown',async () => {
  const calls: string[] = []
  const controller = new AbortController()
  let accept!: (key: string) => Promise<boolean>
  const make = (mode: 'external'|'idempotent') => {
    const send = Step({ name: 'supplier.request',mode,input: z.string(),output: z.string().min(1),
      async run({ input,key }) {
        calls.push(input)
        if (input === 'reject') throw Error('rejected before accepting')
        const first = await accept(key)
        if (input === 'interrupt') controller.abort()
        if (input === 'invalid') return ''
        if (first) throw new WorkflowRetry()
        return 'existing'
      } })
    return Workflow({ name: 'supplier.'+mode,version: 1,input: z.string(),access,
      async run({ step,input }) { return step.run('send',send,input) } })
  }
  const external = make('external'), safe = make('idempotent')
  const feature = { name: 'supplier',workflows: [external,safe] }
  await fixture(feature,async ({ app,actor,sql,reopen }) => {
    // Separate connection and autocommit. The worker cannot roll back a provider acceptance.
    await sql`CREATE TABLE provider_receipt (request_key text PRIMARY KEY)`
    accept = async key => (await sql`INSERT INTO provider_receipt VALUES (${key}) ON CONFLICT DO NOTHING RETURNING request_key`).length === 1
    const uncertain = []
    for (const input of ['reject','lost','invalid','interrupt']) {
      const id = await app.workflows.start(external,input,{ actor })
      uncertain.push({ id,input })
      await app.processJobs({ signal: controller.signal })
    }
    const retry = await app.workflows.start(safe,'retry',{ actor })
    await app.processJobs()
    await sql`UPDATE public.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    const fresh = await reopen(feature)
    await processReady(fresh.app)
    expect(await fresh.app.workflows.get(retry,fresh)).toMatchObject({ status: 'succeeded',attempts: 2,output: 'existing' })
    for (const { id,input } of uncertain) {
      const state = await fresh.app.workflows.get(id,fresh)
      if (state?.status !== 'reconcile') throw Error('Expected uncertainty for '+input)
      expect(state).toMatchObject({ attempts: 1,committedEffects: 0,outcome: 'unknown',retryable: false })
      expect((await persisted(sql,id)).delivery).toBeNull()
      const decision = { actor: fresh.actor,...state.pendingInvocations[0]!,evidence: 'provider/'+input }
      if (input === 'reject') {
        await fresh.app.workflows.cancel(id,fresh)
        expect(await fresh.app.workflows.reconcile(id,{ ...decision,outcome: 'noEffect' })).toMatchObject({ status: 'cancelled' })
      } else {
        await expect(fresh.app.workflows.reconcile(id,{ ...decision,invocation: decision.invocation + 1,outcome: 'committed',output: 'stale' }))
          .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'reconcile',attempts: 1 })
        await fresh.app.workflows.reconcile(id,{ ...decision,outcome: 'committed',output: 'verified' })
        await processReady(fresh.app)
        expect(await fresh.app.workflows.get(id,fresh)).toMatchObject({ status: 'succeeded',output: 'verified',attempts: 1 })
      }
    }
    expect(await sql`SELECT * FROM provider_receipt`).toHaveLength(4)
    expect(calls).toEqual(['reject','lost','invalid','interrupt','retry','retry'])
  })
},30000)

test('a stale worker cannot overwrite completion after a peer reclaims its expired lease', async () => {
  const started = barrier(), release = barrier()
  let calls = 0
  const action = Operation.mutation({ name: 'lease.complete',workflow: 'transactional',access,input: z.string(),output: z.string(),
    async run() {
      calls++
      if (calls === 1) { started.open(); await release.ready; return 'stale' }
      return 'current'
    } })
  const flow = Workflow({ name: 'lease.run',version: 1,input: z.string(),access,
    async run({ step,input }) { return step.run('complete',action,input) } })
  await fixture({ name: 'lease',workflows: [flow],operations: [action] },async ({ app,actor,sql }) => {
    const id = await app.workflows.start(flow,'work',{ actor })
    const stale = app.processJobs({ limit: 1,leaseMs: 300_000 })
    try {
      await started.ready
      expect(await sql`UPDATE public.cms_job_execution SET lease_until = clock_timestamp() - interval '1 second'
        WHERE status = 'running' RETURNING id`).toHaveLength(1)
      // A claim can skip a briefly locked row. Stop polling on the first actual claim.
      const claim = () => app.processJobs({ limit: 1,leaseMs: 300_000 })
      let peer = await claim()
      await expect.poll(async () => {
        if (!peer.claimed) peer = await claim()
        return peer.claimed
      }, { timeout: 3000 }).toBe(1)
      expect(peer.completed).toBe(1)
    } finally { release.open() }
    const staleResult = await stale
    expect(staleResult.leaseLost).toBe(1)
    expect(calls).toBe(2)
    await processReady(app)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'succeeded',output: 'current',attempts: 2 })
  })
},30000)

test('a provider acceptance survives lease loss without repeating the effect', async () => {
  const started = barrier(), release = barrier()
  const keys: string[] = []
  let accept!: (key: string) => Promise<boolean>
  const send = Step({ name: 'supplier.accept',mode: 'idempotent',input: z.string(),output: z.string(),
    async run({ key }) {
      keys.push(key)
      if (await accept(key)) {
        if (keys.length === 3) return 'resent'
        if (keys.length > 1) throw Error('A retry created a second provider intent')
        started.open()
        await release.ready
        return 'stale'
      }
      return 'verified'
    } })
  const flow = Workflow({ name: 'supplier.recover',version: 1,input: z.string(),access,
    async run({ step,input }) { return step.run('send',send,input) } })
  await fixture({ name: 'supplier',workflows: [flow] },async ({ app,actor,sql }) => {
    await sql`CREATE TABLE accepted_effect (intent text PRIMARY KEY)`
    accept = async key => (await sql`INSERT INTO accepted_effect VALUES (${key}) ON CONFLICT DO NOTHING RETURNING intent`).length === 1
    const id = await app.workflows.start(flow,'work',{ actor })
    const stale = app.processJobs({ limit: 1,leaseMs: 300_000 })
    try {
      await Promise.race([started.ready, stale.then(() => { throw Error('Provider was not reached') })])
      expect(await sql`UPDATE public.cms_job_execution SET lease_until=now()-interval '1 second'
        WHERE status='running' RETURNING id`).toHaveLength(1)
      await processReady(app)
      expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'succeeded',output: 'verified' })
    } finally { release.open(); await stale }
    await expect(app.workflows.retry(id,{ actor })).rejects.toThrow()
    await processReady(app)
    expect(keys).toEqual([keys[0],keys[0]])
    expect(await sql`SELECT intent FROM accepted_effect`).toEqual([{ intent: keys[0] }])
    expect((await persisted(sql,id)).body.attempts).toHaveLength(2)
    expect(await app.workflows.get(id,{ actor })).toMatchObject({ status: 'succeeded',output: 'verified' })
    const resend = await app.workflows.start(flow,'work',{ actor,idempotencyKey: 'resend-1' })
    expect(resend).not.toBe(id)
    expect(await app.workflows.start(flow,'work',{ actor,idempotencyKey: 'resend-1' })).toBe(resend)
    await processReady(app)
    expect(await app.workflows.get(resend,{ actor })).toMatchObject({ status: 'succeeded',output: 'resent' })
    expect(keys).toHaveLength(3)
    expect(keys[2]).not.toBe(keys[0])
    expect(await sql`SELECT intent FROM accepted_effect`).toHaveLength(2)
  })
},30000)

test('bounded competing workers preserve terminal runs and recover missing delivery without replacing the grant',async () => {
  const action = Operation.mutation({ name: 'batch.item',workflow: 'transactional',access,input: z.number(),
    run({ input }) { return input } })
  const flow = Workflow({ name: 'batch.run',version: 1,input: z.number(),access,
    async run({ step,input }) { return step.run('item',action,input) } })
  await fixture({ name: 'batch',workflows: [flow],operations: [action] },async ({ app,actor,sql }) => {
    const ids = await Promise.all(Array.from({ length: 8 },(_,i) => app.workflows.start(flow,i,{ actor })))
    const batches = await Promise.all(Array.from({ length: 3 },() => app.processJobs({ limit: 1 })))
    expect(batches.map(b => b.claimed)).toEqual([1,1,1])
    await processReady(app)
    for (const [output,id] of ids.entries()) {
      const expected = { status: 'succeeded',output,attempts: 1,committedEffects: 1 }
      expect(await app.workflows.cancel(id,{ actor })).toMatchObject(expected)
      await expect(app.workflows.retry(id,{ actor })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await app.jobs.enqueue('workflows.resume',{ id })
    }
    await processReady(app)
    for (const id of ids) expect((await persisted(sql,id)).body.attempts).toHaveLength(1)
    const missing = await app.workflows.start(flow,42,{ actor })
    const before = await persisted(sql,missing)
    await sql`DELETE FROM public.cms_job_execution WHERE id=${before.delivery}`
    await processReady(app)
    expect(await app.workflows.get(missing,{ actor })).toMatchObject({
      status: 'failed',code: 'DELIVERY_EXHAUSTED',outcome: 'notStarted',retryable: true,attempts: 0,
    })
    await app.workflows.retry(missing,{ actor })
    await processReady(app)
    expect(await app.workflows.get(missing,{ actor })).toMatchObject({ status: 'succeeded',output: 42,attempts: 1 })
    expect((await persisted(sql,missing)).body.grant).toEqual(before.body.grant)
  })
},30000)

test('revision mismatch blocks partial replay until the matching worker returns',async () => {
  const calls: string[] = []
  const revisionAction = (revision: string) => Operation.mutation({ name: 'revision.item',workflow: 'transactional',access,input: z.string(),revision,
    run({ input }) { calls.push(input); return input } })
  const action = revisionAction('first')
  const flow = Workflow({ name: 'revision.flow',version: 1,revision: 'original',input: z.string(),access,
    async run({ step,input }) {
      await step.run('start',action,input)
      return step.run('finish',action,'last')
    } })
  const feature = { name: 'revision',workflows: [flow],operations: [action] }
  await fixture(feature,async ({ app,actor,reopen }) => {
    const id = await app.workflows.start(flow,'first',{ actor })
    await app.processJobs()
    const reordered = Workflow({ name: 'revision.flow',version: 1,revision: 'original',input: z.string(),access,
      async run({ step,input }) {
        await step.run('finish',action,'last')
        return step.run('start',action,input)
      } })
    const changed = await reopen({ ...feature,workflows: [reordered] })
    await processReady(changed.app)
    expect(await changed.app.workflows.get(id,changed)).toMatchObject({
      status: 'failed',code: 'INCOMPATIBLE',outcome: 'notStarted',retryable: true,committedEffects: 1,
    })
    await expect(changed.app.workflows.retry(id,changed)).rejects.toThrow()
    expect(calls).toEqual(['first'])
    const revised = await reopen({ ...feature,operations: [revisionAction('other')] })
    await expect(revised.app.workflows.retry(id,revised)).rejects.toThrow()
    const other = await reopen({ ...feature,workflows: [Workflow({ ...flow,revision: 'changed' })] })
    await expect(other.app.workflows.retry(id,other)).rejects.toThrow()
    const original = await reopen(feature)
    await original.app.workflows.retry(id,original)
    await processReady(original.app)
    expect(await original.app.workflows.get(id,original)).toMatchObject({ status: 'succeeded',attempts: 2,output: 'last' })
    expect(calls).toEqual(['first','last'])
  })
},30000)

test('actor boundaries apply to controls, deferred human actions and grant expiry',async () => {
  let entered = 0
  const human = Operation.mutation({ name: 'scope.approve',workflow: 'transactional',input: z.string(),
    access: { ...access,humanOnly: true },run() { entered++; return 'approved' } })
  const send = Step({ name: 'scope.send',mode: 'external',input: z.string(),output: z.string(),
    async run() { entered++; throw Error('private-provider-detail') } })
  const flow = Workflow({ name: 'scope.flow',access,input: z.string(),version: 1,
    async run({ step,input }) {
      return input === 'human' ? step.run('approve',human,input) : step.run('send',send,input)
    } })
  await fixture({ name: 'scope',operations: [human],workflows: [flow] },async ({ app,actor: owner,host,sql }) => {
    const actorId = owner.id.slice(5), iam = host.services.accessManagement
    const role = await iam.createRole({ name: 'Reader',actorId,permissions: [access.permission] })
    const person = { firstName: 'Read',lastName: 'Only' }, email = 'reader@example.test',password = crypto.randomUUID()
    const invite = await iam.createInvitation({ email,actorId,roleIds: [role.id],expiresInDays: 1 })
    const userId = await host.authentication.establishInvitedAccount({ ...person,email,password })
    await iam.acceptInvitation({ ...person,token: invite.token,userId })
    const actor = await login(host,email,password)
    await expect(app.workflows.start({ ...flow },'copy',{ actor })).rejects.toThrow()
    const other = await app.workflows.start(flow,'sensitive-input',{ actor: owner })
    const own = await app.workflows.start(flow,'provider',{ actor })
    const restricted = await app.workflows.start(flow,'human',{ actor })
    const expired = await app.workflows.start(flow,'expired',{ actor })
    const grant = (await persisted(sql,expired)).body.grant
    expect(grant.expires-Date.now()).toBeGreaterThan(90*86400000-10000)
    expect(grant.expires-Date.now()).toBeLessThanOrEqual(90*86400000)
    await sql`UPDATE public.workflow_run SET body=jsonb_set(body,'{grant,expires}','0') WHERE id=${expired}`
    await processReady(app)
    expect(await app.workflows.get(other,{ actor })).toBeNull()
    await expect(app.workflows.wait(other,{ actor,timeoutMs: 0 })).rejects.toThrow()
    for (const control of [app.workflows.retry,app.workflows.cancel])
      await expect(control(other,{ actor })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    for (const id of [own,other]) {
      const current = await app.workflows.get(id,{ actor: owner })
      if (current?.status !== 'reconcile') throw Error('Expected pending invocation')
      expect(JSON.stringify(current)).not.toMatch(/sensitive-input|private-provider-detail/)
      await expect(app.workflows.reconcile(id,{ actor,...current.pendingInvocations[0]!,outcome: 'noEffect',evidence: 'audit' }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect((await persisted(sql,id)).body.resolutions).toBeUndefined()
    }
    expect(await app.workflows.get(restricted,{ actor })).toMatchObject({ status: 'failed',committedEffects: 0 })
    expect(await app.workflows.get(expired,{ actor: owner })).toMatchObject({ status: 'failed',code: 'ACCESS_DENIED',attempts: 0 })
    await expect(app.workflows.retry(expired,{ actor: owner })).rejects.toThrow()
    expect(entered).toBe(2)
  })
},30000)

test('attempt ceiling rejects dispatch above 1024 and retention preserves unresolved history',async () => {
  let calls = 0
  const item = Operation.mutation({ name: 'budget.item',workflow: 'transactional',access,input: z.string(),
    run() { calls++; return 'ok' } })
  const flow = Workflow({ name: 'budget.flow',version: 1,access,input: z.string(),
    async run({ step,input }) { return step.run('item',item,input) } })
  await fixture({ name: 'budget',operations: [item],workflows: [flow] },async ({ app,actor,sql }) => {
    const start = () => app.workflows.start(flow,'item',{ actor })
    const fits = await start(), over = await start()
    for (const [id,count] of [[fits,1023],[over,1024]] as const) {
      const past = Array.from({ length: count },(_,i) => ({ key: '["item"]',job: 'past',started: i,deliveryAttempt: i+1,outcome: 'interrupted' }))
      await sql`UPDATE public.workflow_run SET body=jsonb_set(body,'{attempts}',${JSON.stringify(past)}::jsonb) WHERE id=${id}`
    }
    await processReady(app)
    expect(await app.workflows.get(fits,{ actor })).toMatchObject({ status: 'succeeded',attempts: 1024 })
    expect(await app.workflows.get(over,{ actor })).toMatchObject({ status: 'failed',code: 'LIMIT',attempts: 1024,retryable: false })
    expect(calls).toBe(1)
    await sql`UPDATE public.workflow_run SET updated_at=now()-interval '91 days'`
    await app.processJobs()
    expect(await app.workflows.get(fits,{ actor })).toBeNull()
    expect((await persisted(sql,over)).body.attempts).toHaveLength(1024)
  })
},30000)

test('wait generations retain ownership, release the worker and keep cancellation terminal',async () => {
  const event = Event({ name: 'review.done',durable: true,schema: z.object({ token: z.string(),value: z.string() }) })
  const flow = Workflow({ name: 'review.wait',version: 1,input: z.string(),access,signals: [{ event,field: 'token' }],
    async run({ step,input }) {
      const results = []
      for (const phase of ['first','second']) {
        const match = await step.waitForEvent(phase,event,{ field: 'token',equals: input+'/'+phase,timeoutMs: 60000 })
        if (match.kind === 'timeout') return 'expired'
        results.push(match.payload.value)
      }
      return results.join(',')
    } })
  const feature = { name: 'review',events: [event],workflows: [flow] }
  await fixture(feature,async ({ app,actor,sql,reopen }) => {
    const waiting = await app.workflows.start(flow,'tenant-a/item',{ actor })
    await processReady(app)
    const collision = await app.workflows.start(flow,'tenant-a/item',{ actor })
    const separate = await app.workflows.start(flow,'tenant-b/item',{ actor })
    await processReady(app)
    expect(await app.workflows.get(collision,{ actor })).toMatchObject({ status: 'failed',code: 'ACCESS_DENIED' })
    await sql`UPDATE public.workflow_signal SET updated_at=now()-interval '91 days'`
    await app.processJobs()
    expect(await sql`SELECT run_id FROM public.workflow_signal WHERE NOT closed`).toHaveLength(2)
    expect(await sql`SELECT id FROM public.cms_job_execution WHERE status='running'`).toHaveLength(0)
    expect(await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'`).toHaveLength(0)
    const fresh = await reopen(feature)
    const signal = async (token: string,value: string) => {
      await fresh.app.events.emit(event,{ token,value })
      await fresh.app.processOutbox()
    }
    await signal('tenant-a/item/first','one')
    await processReady(fresh.app)
    await signal('tenant-a/item/first','old')
    expect(await fresh.app.workflows.get(waiting,fresh)).toMatchObject({ status: 'waiting',completed: 1 })
    expect(await fresh.app.workflows.get(separate,fresh)).toMatchObject({ status: 'waiting',completed: 0 })
    await Promise.all([signal('tenant-b/item/first','other'),fresh.app.workflows.cancel(separate,fresh)])
    await signal('tenant-a/item/second','two')
    await processReady(fresh.app)
    expect(await fresh.app.workflows.get(waiting,fresh)).toMatchObject({ status: 'succeeded',output: 'one,two' })
    expect(await fresh.app.workflows.get(separate,fresh)).toMatchObject({ status: 'cancelled' })
    expect((await persisted(sql,separate)).delivery).toBeNull()
  })
},30000)

test('shutdown during compensation resumes only the unfinished release after restart', async () => {
  const started = barrier()
  const attempts: string[] = []
  const hold = Operation.mutation({ name: 'recovery.hold', workflow: 'transactional', access, input: z.string(),
    run: ({ input }) => input })
  const release = Operation.mutation({ name: 'recovery.release', workflow: 'transactional', access, input: z.string(),
    async run({ input, ctx }) {
      attempts.push(input)
      if (attempts.length === 2) {
        started.open()
        await new Promise<void>(resolve => ctx.signal!.addEventListener('abort', () => resolve(), { once: true }))
        ctx.signal!.throwIfAborted()
      }
      return input
    } })
  const flow = Workflow({ name: 'recovery.order', version: 1, access, input: z.string(),
    async run({ step }) {
      const undo = { compensate: release, prepare: (id: string) => id }
      await step.run('first', hold, 'first', undo)
      await step.run('second', hold, 'second', undo)
      throw new Error('Rejected after both reservations')
    } })
  const feature = { name: 'recovery', operations: [hold, release], workflows: [flow] }
  await fixture(feature, async ({ app, actor, sql, reopen }) => {
    const id = await app.workflows.start(flow, 'order', { actor })
    for (let turn = 0; turn < 8 && attempts.length < 2; turn++) {
      const batch = app.processJobs({ limit: 1 })
      await Promise.race([batch, started.ready])
      if (attempts.length === 2) await app.close()
      await batch
    }
    expect(attempts).toEqual(['second', 'first'])
    const fresh = await reopen(feature)
    expect(await fresh.app.workflows.get(id, fresh)).toMatchObject({ compensatedEffects: 1 })
    await sql`UPDATE public.cms_job_execution SET scheduled_at=now() WHERE status='queued'`
    await processReady(fresh.app)
    expect(await fresh.app.workflows.get(id, fresh)).toMatchObject({ status: 'compensated', compensatedEffects: 2 })
    expect(attempts).toEqual(['second', 'first', 'first'])
  })
}, 60_000)

test('partial workflow deactivation refuses a shared resume worker until runs are reconciled', async () => {
  const flow = (name: string) => Workflow({ name, version: 1, input: z.string(), access,
    async run({ input }) { return input } })
  const pending = flow('migration.pending'), other = flow('migration.other')
  const feature = { name: 'migration', workflows: [pending, other] }
  await fixture(feature, async ({ app, actor, reopen, sql }) => {
    const id = await app.workflows.start(pending, 'payload', { actor })
    await expect(reopen({ ...feature, workflows: [other] })).rejects.toThrow(/migration.pending.*reconcile/)
    expect((await persisted(sql, id)).body.status).toBe('queued')
    const restored = await reopen(feature)
    await processReady(restored.app)
    expect(await restored.app.workflows.get(id, { actor: restored.actor })).toMatchObject({ status: 'succeeded', output: 'payload' })
  })
}, 30000)

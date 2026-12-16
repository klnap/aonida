import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { defineEvent, defineModel, defineOperation, defineStep, defineWorkflow, text, WorkflowRetry } from '../src/index.js'
import { access, fixture, persisted, processReady } from './testing/workflows.js'

function barrier() {
  let open!: () => void
  const ready = new Promise<void>(resolve => { open = resolve })
  return { open,ready }
}

test('document, nested operation, outbox and checkpoint share cancellation and commit fate',async () => {
  const started = barrier(), release = barrier()
  const model = defineModel({ name: 'reservation',localization: 'none',publishing: true,fields: { title: text() } })
  const created = defineEvent({ name: 'reserve.created',durable: true,schema: z.string() })
  const receipt = z.object({ id: z.string(),version: z.number() })
  const insert = defineOperation({ name: 'reserve.insert',workflow: 'transactional',access,input: z.string(),
    async run({ ctx,input,app }) {
      const row = await ctx.documents.create({ model: 'reservation',data: { title: input } })
      await app.events.emit(created,row.id)
      return { id: row.id,version: row.version! }
    } })
  let loseAck = false
  const reserve = defineOperation({ name: 'reserve.hold',workflow: 'transactional',access,input: z.string(),output: receipt,
    async run({ input,app }) {
      const row = await app.api.execute(insert,input)
      if (input === 'cancel') { started.open(); await release.ready }
      if (input === 'commit') loseAck = true
      return input === 'invalid' ? { ...row,version: NaN } : row
    } })
  const undo = defineOperation({ name: 'reserve.release',workflow: 'transactional',access,input: receipt,
    async run({ ctx,input }) {
      return (await ctx.documents.update({ model: 'reservation',id: input.id,expectedVersion: input.version,
        data: { title: 'released' } })).id
    } })
  const edit = defineOperation({ name: 'reserve.edit',access,input: receipt,
    async run({ ctx,input }) {
      return (await ctx.documents.update({ model: 'reservation',id: input.id,expectedVersion: input.version,
        data: { title: 'newer' } })).id
    } })
  const flow = defineWorkflow({ name: 'reserve.order',version: 1,input: z.string(),access,
    async run({ step,input }) {
      return step.run('hold',reserve,input,{ compensate: undo,prepare: row => row })
    } })
  const feature = { name: 'reserve',models: [model],operations: [reserve,insert,undo,edit],events: [created],workflows: [flow],
    subscriptions: [(app: import('../src/index.js').App) => app.events.on(created,async () => {},{ id: 'reserve.record' })] }
  await fixture(feature,async ({ app,actor,sql,host,reopen }) => {
    const rows = () => app.api.find({ model: 'reservation' },{ actor })
    const events = () => sql`SELECT id FROM aonida_outbox.content_outbox_event`
    const invalid = await app.workflows.start(flow,'invalid',{ actor })
    await processReady(app)
    expect(await app.workflows.get(invalid,{ actor })).toMatchObject({ status: 'failed',outcome: 'rolledBack',committedEffects: 0 })
    const cancelled = await app.workflows.start(flow,'cancel',{ actor })
    const worker = app.processJobs({ limit: 1 })
    try {
      await started.ready
      expect((await rows()).totalDocs).toBe(0)
      expect(await app.workflows.cancel(cancelled,{ actor })).toMatchObject({ status: 'cancelled' })
    } finally { release.open(); await worker }
    for (const id of [invalid,cancelled]) {
      const row = await persisted(sql,id)
      expect(row.delivery).toBeNull()
      expect(row.body.commands[0]).not.toHaveProperty('undo')
      expect(row.body.commands[0]).not.toHaveProperty('result')
    }
    expect(await events()).toHaveLength(0)
    expect((await rows()).totalDocs).toBe(0)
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
    expect(await rows()).toMatchObject({ totalDocs: 1,docs: [{ id: saved.id,title: 'commit' }] })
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
    expect(await fresh.app.api.find({ model: 'reservation' },fresh)).toMatchObject({ totalDocs: 1,docs: [{ title: 'newer' }] })
    expect(await events()).toHaveLength(1)
  })
},45000)

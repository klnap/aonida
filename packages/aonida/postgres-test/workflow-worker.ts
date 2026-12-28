import { once } from 'node:events'
import { createApp, Event, Model, Operation, Step, Workflow } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

process.once('message', async ({ url,migrations,phase }: { url: string; migrations: string; phase: string }) => {
  if (!/^aonida_test_[a-f0-9]{32}$/.test(new URL(url).pathname.slice(1))) throw Error('Expected disposable database')
  const access = { permission: 'documents:write' } as const
  const pause = async () => {
    process.send!(phase)
    await new Promise<never>(() => {})
  }
  const model = Model({ name: 'items',localization: 'none',lifecycle: { drafts: true,revisions: true },
    schema: { title: text({ required: true }) } })
  const input = z.object({ title: z.string().trim().min(1).max(64) })
  const receipt = z.object({ id: z.string(),version: z.number().int().positive() })
  const created = Event({ name: 'items.created', durable: true, schema: receipt })
  const validate = Operation.mutation({ name: 'items.validate',access,input,output: input,workflow: 'transactional',
    run({ input }) {
      if (phase !== 'before') throw Error('Repeated validation')
      return input
    } })
  const deliver = Step({ name: 'items.deliver', mode: 'idempotent', input: receipt, output: receipt,
    async run({ input, key }) {
      // The parent owns the provider ledger independently of this process and its database.
      const response = once(process, 'message')
      process.send!({ key, receipt: input })
      const [accepted] = await response
      return receipt.parse(accepted)
    } })
  const send = Operation.mutation({ name: 'items.receipt',access,input: receipt,output: receipt,workflow: 'transactional',
    async run({ input,app }) {
      if (phase !== 'recover') throw Error('Receipt dispatched before recovery')
      await app.events.emit(created,input)
      return input
    } })
  const insert = Operation.mutation({ name: 'items.insert',access,input,output: receipt,workflow: 'transactional',
    async run({ input,app,ctx }) {
      if (phase === 'recover') throw Error('Repeated insert')
      const row = await ctx.documents.create({ model: 'items',data: { title: input.title } })
      const result = { id: row.id,version: row.version! }
      if (phase === 'before') await pause()
      return result
    } })
  const flow = Workflow({ name: 'catalog.sync',version: 1,input,access,
    system: { access: { permissions: [access.permission,'content:draft','documents:read'],models: ['items'],locales: '*' },scheduleInput: { title: 'HAT' } },
    async run({ input,step }) {
      const valid = await step.run('validate',validate,input)
      const draft = await step.run('write-draft',insert,valid)
      const delivered = await step.run('deliver',deliver,draft)
      return step.run('send-receipt',send,delivered)
    } })
  const app = await createApp({ models: [model],database: { url,migrations },
    modules: [{ name: 'items',operations: [validate,insert,send],workflows: [flow],events: [created],
      subscriptions: [host => host.events.on(created,async () => {},{ id: 'items.record' })] }],
    delivery: { outbox: { source: 'https://example.test/',targets: [] } } },{ production: false })
  if (phase === 'before') {
    await app.jobs.enqueue('workflows.start.catalog.sync',{})
    await app.processJobs()
    await app.processJobs()
  }
  const batch = await app.processJobs()
  if (batch.completed !== 1 || phase === 'before') throw Error('Expected interrupted or completed workflow turn')
  if (phase === 'after') await pause()
  if ((await app.processJobs()).completed !== 1) throw Error('Missing receipt transaction')
  if ((await app.processJobs()).completed !== 1) throw Error('Missing final workflow turn')
  await app.close()
  process.send!(phase)
})

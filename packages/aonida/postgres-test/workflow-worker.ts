import { createApp, defineEvent, defineOperation, defineWorkflow } from 'aonida'
import { z } from 'zod'

process.once('message', async ({ url,migrations,phase }: { url: string; migrations: string; phase: string }) => {
  if (!/^aonida_test_[a-f0-9]{32}$/.test(new URL(url).pathname.slice(1))) throw Error('Expected disposable database')
  const access = { permission: 'documents:read' } as const
  const pause = async () => {
    process.send!(phase)
    await new Promise<never>(() => {})
  }
  const created = defineEvent({ name: 'items.created', durable: true, schema: z.string() })
  const insert = defineOperation({ name: 'items.insert',access,input: z.string(),output: z.string(),workflow: 'transactional',
    async run({ input,app }) {
      await app.events.emit(created,input)
      if (phase === 'before') await pause()
      return input
    } })
  const flow = defineWorkflow({ name: 'catalog.sync',version: 1,input: z.string(),access,
    system: { access: { permissions: [access.permission],models: [],locales: [] },scheduleInput: 'hat' },
    async run({ input,step }) { return step.run('publish',insert,input.toUpperCase()) } })
  const app = await createApp({ models: [],database: { url,migrations },
    modules: [{ name: 'items',operations: [insert],workflows: [flow],events: [created],
      subscriptions: [host => host.events.on(created,async () => {},{ id: 'items.record' })] }],
    delivery: { outbox: { source: 'https://example.test/',targets: [] } } },{ production: false })
  if (phase === 'before') {
    await app.jobs.enqueue('workflows.start.catalog.sync',{})
    await app.processJobs()
  }
  const batch = await app.processJobs()
  if (batch.completed !== 1) throw Error('Expected one workflow turn')
  if (phase === 'after') await pause()
  await app.close()
  process.send!(phase)
})

import { defineEvent, defineModule, defineOperation, type Actor } from 'aonida'
import { z } from 'zod'
import { createApp, defineStep, defineWorkflow } from 'aonida'

const access = { permission: 'documents:read' } as const
const source = z.object({ url: z.string() })
const article = z.object({ title: z.string() })
const fetchArticle = defineStep({
  name: 'articles.fetch', mode: 'idempotent', input: source, output: article,
  async run({ input, signal, key }) {
    signal.throwIfAborted()
    return { title: input.url + key }
  },
})
const createDraft = defineOperation({
  name: 'articles.createDraft', workflow: 'transactional', input: article, access,
  run: ({ input }) => ({ id: input.title, revision: 1 }),
})
const undo = defineOperation({
  name: 'articles.undo', workflow: 'transactional', input: z.object({ id: z.string(), revision: z.number() }), access,
  run: ({ input }) => input.id,
})
const importArticle = defineWorkflow({
  name: 'articles.import', version: 1, input: source, access,
  async run({ input, step }) {
    const fetched = await step.run('fetch', fetchArticle, input)
    return step.run('draft', createDraft, fetched, {
      compensate: undo, prepare: (result, original) => ({ id: result.id || original.title, revision: result.revision }),
    })
  },
})
const ready = defineEvent({ name: 'articles.ready', durable: true, schema: z.object({ id: z.string() }) })
const bulk = defineWorkflow({
  name: 'articles.bulk', version: 1, signals: [{ event: ready, field: 'id' }], input: z.object({ sources: z.array(source) }), access, output: z.number(),
  async run({ input, step }) {
    for (const item of input.sources) {
      const draft = await step.workflow('import/' + item.url, importArticle, item)
      const event = await step.waitForEvent('ready/' + item.url, ready, { field: 'id', equals: draft.id, timeoutMs: 1000 })
      if (event.kind === 'event') event.payload.id.toUpperCase()
      else await step.sleep('backoff/' + item.url, 1000)
    }
    const [a, b] = await step.parallel('pair', [
      branch => branch.run('one', createDraft, { title: 'a' }),
      branch => branch.run('two', undo, { id: 'b', revision: 1 }),
    ])
    b.toUpperCase()
    // @ts-expect-error parallel results retain their positions
    a.toUpperCase()
    // @ts-expect-error wrong Operation input
    await step.run('invalid', createDraft, { url: 'a' })
    // @ts-expect-error wrong Step input
    await step.run('invalid', fetchArticle, { title: 'a' })
    // @ts-expect-error nested inputs are checked
    await step.workflow('invalid', importArticle, { title: 'a' })
    // @ts-expect-error compensation requires the recorded revision
    await step.run('invalid', createDraft, { title: 'a' }, { compensate: undo, prepare: value => ({ id: value.id }) })
    // @ts-expect-error correlation type must match the selected payload field
    await step.waitForEvent('invalid', ready, { field: 'id', equals: 1, timeoutMs: 100 })
    return a.revision
  },
})
const modules = [defineModule({ name: 'base' }), defineModule({
  name: 'articles', operations: [createDraft, undo], events: [ready],
  workflows: [importArticle, bulk],
})] as const
const app = await createApp({ models: [],modules,database: { url: 'postgresql://localhost/example', migrations: 'migrations' } })
declare const actor: Actor
const run = await app.workflows.start('articles.import', { url: 'a' }, { actor })
const state = await app.workflows.wait(run, { actor, timeoutMs: 500 })
if (state.status === 'succeeded') state.output.revision.toFixed()
if (state.status === 'reconcile') {
  const cannotRetry: false = state.retryable
  void cannotRetry
  const invocation = state.pendingInvocations[0]!
  await app.workflows.reconcile(run,{ actor,...invocation,evidence: 'audit',outcome: 'noEffect' })
  // @ts-expect-error a stable command key cannot identify an invocation
  await app.workflows.reconcile(run,{ actor,key: invocation.key,evidence: 'audit',outcome: 'noEffect' })
}
// @ts-expect-error no output before a successful terminal outcome
state.output.id
const batch = await app.workflows.start(bulk, { sources: [] }, { actor })
const status = await app.workflows.get(batch, { actor })
if (status?.status === 'succeeded') status.output.toFixed()
await app.workflows.cancel(batch, { actor })
await app.workflows.retry(run, { actor })
// @ts-expect-error unknown registered name
await app.workflows.start('articles.typo', {}, { actor })
// @ts-expect-error literal name determines input
await app.workflows.start('articles.import', { sources: [] }, { actor })
// @ts-expect-error inspection needs a principal
await app.workflows.get(run)

import { z } from 'zod'
import { api, auth, Event, Model, Module, Operation, type ModulePeers } from '../../src/index.js'
import { text } from '../../src/models/declarations.js'

const { count } = api
const article = Model({
  name: 'article', localization: 'none', schema: { title: text({ required: true }) },
  access: { read: () => ({ title: { eq: 'Visible' } }) },
})
const access = { permission: 'editorial:statistics' } as const
const updated = Event({ name: 'editorial.updated', durable: true, schema: z.string() })

export function editorialFixture(delivered: unknown[], afterWrite?: () => void) {
  const editorial = Module({
    name: 'editorial', models: [article], permissions: { statistics: 'View editorial statistics' },
    events: [updated],
    subscriptions: [app => app.events.on(updated, () => {
      delivered.push(auth.actor)
    }, { id: 'editorial.report' })],
    api: {
      countVisible: Operation.query({
        input: z.object({}), output: z.number(), access,
        run: () => count({ model: 'article' }),
      }),
      restricted: Operation.query({
        input: z.object({}), output: z.number(), access: { permission: 'documents:delete' },
        run: () => count({ model: 'article' }),
      }),
      invalid: Operation.query({
        input: z.strictObject({ value: z.number() }), output: z.number().positive(), access,
        run: ({ input }) => input.value,
      }),
      forbiddenWrite: Operation.query({
        input: z.object({}), access,
        run: () => api.create({ model: 'article', data: { title: 'Forbidden' } }),
      }),
      createAndCheck: Operation.mutation({
        input: z.object({ rollback: z.boolean() }), output: z.number(), access,
        async run({ input }) {
          await api.create({ model: 'article', data: { title: 'New' } })
          afterWrite?.()
          const pending = await api.execute('editorial.countVisible', {})
          if (input.rollback) throw Error('rollback after count ' + pending)
          return z.number().parse(pending)
        },
      }),
    },
  })
  const reports = Module<ModulePeers<typeof editorial>>()({
    name: 'reports', modules: { required: ['editorial'] },
    api: ({ modules }) => ({
      restricted: () => modules.get('editorial').restricted({}),
      async summary(wait: () => Promise<void>) {
        const { countVisible } = modules.get('editorial')
        const before = auth.user?.id
        await wait()
        return { before, after: auth.user?.id, total: await countVisible({}) }
      },
    }),
  })
  return { editorial, reports, updated }
}

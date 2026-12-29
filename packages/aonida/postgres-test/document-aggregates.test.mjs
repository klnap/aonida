import { Module, Operation, Model } from '../src/index.js'
import { number, text } from '../src/fields.js'
import { z } from 'zod'
import { expect, test } from 'vite-plus/test'
import { fixture, login } from './testing/workflows.js'

const model = 'exhibit'
const exhibit = Model({ name: model, localization: 'none', schema: {
  material: text({ required: true }), weight: number(), amount: number(),
} })

test('module summaries keep a read snapshot, reject writes and see transaction-local changes', async () => {
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const access = { permission: 'documents:read' }
  const insert = { model, data: { material: 'silver', weight: 1, amount: 25 } }
  const summary = Operation.query({
    access, input: z.string(), output: z.number(),
    async run({ ctx, input }) {
      const count = await ctx.documents.aggregate({ model, aggregate: 'count' })
      if (input === 'write') await ctx.documents.create(insert)
      if (input === 'snapshot') {
        started.resolve(count)
        await resume.promise
      }
      return await ctx.documents.aggregate({ model, aggregate: 'sum', field: 'amount' }) ?? 0
    },
  })
  let transactionTotal
  const rollback = Operation.mutation({
    access, input: z.string(),
    async run({ ctx }) {
      await ctx.documents.create(insert)
      transactionTotal = await ctx.documents.aggregate({ model, aggregate: 'sum', field: 'amount' })
      throw new Error('rollback measure')
    },
  })
  const feature = Module({ name: 'reports', models: [exhibit], api: { summary, rollback } })
  await fixture(feature, async ({ app: { api }, actor }) => {
    const pending = api.execute('reports.summary', 'snapshot', { actor })
    try {
      expect(await Promise.race([started.promise, pending.then(() => -1)])).toBe(0)
      await api.create(insert, { actor })
    } finally { resume.resolve() }
    expect(await pending).toBe(0)
    await expect(api.execute('reports.summary', 'write', { actor })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(api.execute('reports.rollback', '', { actor })).rejects.toMatchObject({ code: 'OPERATION_FAILED' })
    expect(transactionTotal).toBe(50)
    expect(await api.aggregate({ model, aggregate: 'count' }, { actor })).toBe(1)
  })
}, 60_000)

test('row policy excludes hidden measures and dimension keys before grouping', () => {
  const name = 'restricted'
  const restricted = Model({ name, localization: 'none', schema: { label: text(), amount: number(), cost: number({ required: false }) },
    access: { read: () => ({ amount: { lt: 100 } }) } })
  return fixture(Module({ name: 'reports', models: [restricted] }), async ({ app: { api }, host, actor: owner }) => {
    const access = host.services.accessManagement
    const [{ id: actorId }] = await access.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
    const role = await access.createRole({ name: 'Reader', actorId, permissions: [
      'documents:read', 'model.restricted:read', 'field.restricted.amount:read', 'field.restricted.label:read',
    ] })
    const email = 'reader@example.test', password = crypto.randomUUID()
    const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId })
    const names = { firstName: 'Test', lastName: 'Reader' }
    const userId = await host.authentication.establishInvitedAccount({ email, password, ...names })
    await access.acceptInvitation({ token: invitation.token, userId, ...names })
    const actor = await login(host, email, password)
    for (const [label, amount] of [['visible', 10], ['hidden', 100]]) {
      await api.create({ model: name, data: { label, amount, cost: 5 } }, { actor: owner })
    }
    const input = { model: name, aggregate: 'sum', field: 'amount' }
    for (const denied of [{ field: 'cost' }, { dimension: 'cost' }, { where: { cost: { eq: 5 } } }])
      await expect(api.aggregate({ ...input, ...denied }, { actor })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(await api.aggregate(input, { actor })).toBe(10)
    expect(await api.aggregate({ ...input, dimension: 'label' }, { actor })).toEqual([{ key: 'visible', value: 10 }])
  })
}, 60_000)

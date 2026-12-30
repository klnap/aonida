import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { api, auth, jobs, events, Module, Model, Operation } from '../src/index.js'
import { text } from '../src/fields.js'
import { collectCommittedModels } from 'aonida/execution/transaction'
import { fixture, login } from './testing/workflows.js'

test('module queries are read-only even inside writes and through captured methods', async () => {
  const model = 'loan'
  const loan = Model({ name: model, localization: 'none', schema: { title: text({ required: true }) } })
  const access = { permission: 'documents:read' } as const
  const { create } = api
  const change = Operation.mutation({
    access, input: z.string(),
    async run({ input }) { return (await create({ model, data: { title: input } })).id },
  })
  const inspect = Operation.query({
    access, input: z.string(), output: z.number(),
    async run({ ctx, input }) {
      expect(auth.actor?.id).toBe(ctx.actor.id)
      if (input === 'nested') await api.execute('loans.change', 'bad')
      if (input === 'captured') await create({ model, data: { title: 'bad' } })
      if (input === 'documents') await ctx.documents.create({ model, data: { title: 'bad' } })
      if (input === 'audit') await ctx.history.append({ resource: { model, id: 'bad' }, action: 'bad' })
      if (input === 'jobs') await jobs.enqueue('bad', {})
      if (input === 'events') await events.emit({} as never, {})
      return api.count({ model })
    },
  })
  const batch = Operation.mutation({
    access, input: z.string(),
    async run({ input }) {
      await api.execute('loans.change', 'first')
      await api.execute('loans.change', 'second')
      return api.execute('loans.inspect', input)
    },
  })
  await fixture(Module({ name: 'loans', models: [loan], api: { inspect, change, batch } }), async ({ host, actor, app }) => {
    const service = app.modules.get('loans') as { inspect(input: string): Promise<number>; batch(input: string): Promise<number> }
    await expect(service.inspect('read')).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await host.runRequest(actor, 'studio', async () => {
      for (const key of ['nested', 'captured', 'documents', 'audit', 'jobs', 'events'])
        await expect(service.inspect(key)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const failed = await collectCommittedModels(async () => {
        await expect(service.batch('nested')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      })
      expect(failed.models).toEqual([])
      expect(await service.inspect('read')).toBe(0)
      const committed = await collectCommittedModels(() => service.batch('read'))
      expect(committed).toEqual({ result: 2, models: [model], overflow: false })
      const item = await api.create({ model, data: { title: 'third' } })
      if (item.version === undefined) throw new Error('Missing created loan version')
      const edited = await api.update({ model, id: item.id, expectedVersion: item.version, data: { title: 'edited' } })
      expect(edited.title).toBe('edited')
      if (edited.version === undefined) throw new Error('Missing edited loan version')
      expect(await api.delete({ model, id: item.id, expectedVersion: edited.version })).toBe(true)
      expect(await service.inspect('read')).toBe(2)
    })
  })
}, 60000)

test('approval is independent of general update authority and revoked at the next request', async () => {
  const model = 'loan'
  const loan = Model({ name: model, localization: 'none', schema: {
    title: text({ required: false }), state: text({ required: false, defaultValue: 'pending', access: { write: { operations: ['loans.approve'] } } }),
  } })
  const approve = Operation.mutation({
    input: z.object({ id: z.string(), expectedVersion: z.number().int().positive() }),
    output: z.object({ id: z.string() }),
    access: { permission: 'loans:approve', humanOnly: true },
    async run({ ctx, input }) {
      const row = await ctx.documents.update({ model, ...input, data: { state: 'approved' } })
      return { id: row.id }
    },
  })
  const feature = Module({ name: 'loans', models: [loan], permissions: { approve: 'Approve loans' }, api: { approve } })
  await fixture(feature, async ({ host, actor, app }) => {
    const access = host.services.accessManagement
    const [owner] = await access.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
    const actorId = owner!.id
    const role = await access.createRole({ name: 'Reviewer', actorId, permissions: [
      'documents:read', 'model.loan:read', 'field.loan.state:read', 'field.loan.title:read', 'loans:approve',
    ] })
    const email = 'reviewer@example.test', password = crypto.randomUUID()
    const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId })
    const names = { firstName: 'Test', lastName: 'Reviewer' }
    const userId = await host.authentication.establishInvitedAccount({ email, password, ...names })
    await access.acceptInvitation({ token: invitation.token, userId, ...names })
    const reviewer = await login(host, email, password)
    const item = await app.api.create({ model, data: { title: 'Book' } }, { actor })
    const input = { id: item.id, expectedVersion: item.version! }
    const service = app.modules.get('loans') as { approve(value: typeof input): Promise<{ id: string }> }
    const submit = () => host.runRequest(reviewer, 'studio', () => service.approve(input))
    const denied = { code: 'RECORD_ACCESS_DENIED' }
    await expect(app.api.update({ model, ...input, data: { state: 'approved' } }, { actor: reviewer })).rejects.toMatchObject(denied)
    await expect(app.api.update({ model, ...input, data: { title: 'Override' } }, { actor: reviewer })).rejects.toMatchObject(denied)
    expect(await submit()).toEqual({ id: item.id })
    expect((await app.api.findById({ model, id: item.id }, { actor }))?.state).toBe('approved')
    await access.assignRoles({ actorId, userId, roleIds: [] })
    const evidence = await collectCommittedModels(async () => { await expect(submit()).rejects.toMatchObject(denied) })
    expect(evidence.models).toEqual([])
  })
}, 60000)

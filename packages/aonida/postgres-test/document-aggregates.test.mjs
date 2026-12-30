import { Module, Operation, Model } from '../src/index.js'
import { number, reference, text } from '../src/fields.js'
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

test('reference dimensions group authorized target identities once per root', () => {
  const author = Model({ name: 'author', localization: 'none', schema: { name: text({ required: true }) },
    access: { read: () => ({ name: { ne: 'hidden' } }) } })
  const category = Model({ name: 'category', localization: 'none', schema: { code: text({ required: true }) } })
  const story = Model({ name: 'story', localization: 'none', access: { read: () => ({ amount: { gte: 100 } }) }, schema: {
    amount: number({ required: true }),
    author: reference('author'),
    categories: reference('category', { many: true }),
    mixed: reference(['author', 'category'], { required: false }),
  } })
  const feature = Module({ name: 'referenceReports', models: [author, category, story] })
  return fixture(feature, async ({ app: { api }, host, actor: owner }) => {
    const publicAuthor = await api.create({ model: 'author', data: { name: 'public' } }, { actor: owner })
    const hiddenAuthor = await api.create({ model: 'author', data: { name: 'temporary' } }, { actor: owner })
    const shared = await api.create({ model: 'category', data: { code: 'shared' } }, { actor: owner })
    const extra = await api.create({ model: 'category', data: { code: 'extra' } }, { actor: owner })
    const hidden = await api.create({ model: 'category', data: { code: 'temporary' } }, { actor: owner })
    for (const data of [
      { amount: 100, author: publicAuthor.id, categories: [shared.id, extra.id] },
      { amount: 100, author: publicAuthor.id, categories: [shared.id] },
      { amount: 50, author: hiddenAuthor.id, categories: [shared.id, hidden.id] },
    ]) await api.create({ model: 'story', data }, { actor: owner })
    await api.update({ model: 'author', id: hiddenAuthor.id, expectedVersion: hiddenAuthor.version, data: { name: 'hidden' } }, { actor: owner })
    await api.update({ model: 'category', id: hidden.id, expectedVersion: hidden.version, data: { code: 'hidden' } }, { actor: owner })

    const access = host.services.accessManagement
    const [{ id: actorId }] = await access.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
    const role = await access.createRole({ name: 'Reader', actorId, permissions: [
      'documents:read', 'model.story:read', 'field.story.amount:read', 'field.story.author:read', 'field.story.categories:read',
      'model.author:read', 'model.category:read', 'field.author.name:read', 'field.category.code:read',
    ] })
    const email = 'reader@example.test', password = crypto.randomUUID()
    const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId })
    const names = { firstName: 'Test', lastName: 'Reader' }
    const userId = await host.authentication.establishInvitedAccount({ email, password, ...names })
    await access.acceptInvitation({ token: invitation.token, userId, ...names })
    const actor = await login(host, email, password)
    await expect(api.aggregate({ model: 'story', aggregate: 'count', dimension: 'author' }, { actor }))
      .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    const authors = await api.aggregate({ model: 'story', aggregate: 'count', dimension: 'author' }, { actor: owner })
    expect(Object.fromEntries(authors.map(({ key, value }) => [key, value])))
      .toEqual({ [publicAuthor.id]: 2, [hiddenAuthor.id]: 1 })
    const buckets = await api.aggregate({ model: 'story', aggregate: 'sum', field: 'amount', dimension: 'categories',
      where: { categories: { some: { code: { eq: 'shared' } } } } }, { actor })
    expect(Object.fromEntries(buckets.map(({ key, value }) => [key, value])))
      .toEqual({ [shared.id]: 200, [extra.id]: 100 })
    await expect(api.aggregate({ model: 'story', aggregate: 'count', dimension: 'mixed' }, { actor: owner }))
      .rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
  })
}, 60_000)

test('reference facet counts omit only the selected group and retain fixed constraints', () => {
  const material = Model({ name: 'facetMaterial', localization: 'none', schema: { code: text({ required: true }) } })
  const item = Model({ name: 'facetItem', localization: 'none', schema: {
    type: text({ required: true }),
    material: reference('facetMaterial', { required: true }),
    style: text({ required: true }),
  } })
  return fixture(Module({ name: 'referenceFacets', models: [material, item] }), async ({ app: { api }, actor }) => {
    const values = Object.fromEntries(await Promise.all(['gold', 'silver', 'platinum'].map(async code =>
      [code, await api.create({ model: 'facetMaterial', data: { code } }, { actor })])))
    const rows = [
      ['A', 'ring', 'gold', 'minimal'],
      ['B', 'ring', 'silver', 'vintage'],
      ['C', 'necklace', 'gold', 'minimal'],
      ['D', 'bracelet', 'silver', 'minimal'],
      ['E', 'ring', 'gold', 'deco'],
      ['F', 'necklace', 'platinum', 'deco'],
      ['G', 'bracelet', 'gold', 'vintage'],
      ['H', 'ring', 'platinum', 'minimal'],
    ]
    const created = await Promise.all(rows.map(async ([code, type, materialCode, style]) => [code,
      await api.create({ model: 'facetItem', data: { type, material: values[materialCode].id, style } }, { actor })]))
    const ids = Object.fromEntries(created)
    const selection = { or: ['gold', 'silver'].map(code => ({ material: { eq: values[code].id } })) }
    const base = { and: [{ type: { eq: 'ring' } }, { style: { eq: 'minimal' } }] }
    const combined = { and: [base, selection] }
    expect((await api.find({ model: 'facetItem', where: combined }, { actor })).results.map(({ id }) => id))
      .toEqual([ids.A.id])

    const facetCounts = async (dimension, where, options) => {
      const buckets = await api.aggregate({ model: 'facetItem', aggregate: 'count', dimension, where }, { actor })
      return Object.fromEntries(options.map(([code, key]) => [code, buckets.find(bucket => bucket.key === key)?.value ?? 0]))
    }
    const materialOptions = Object.entries(values).map(([code, target]) => [code, target.id])
    expect(await facetCounts('material', base, materialOptions)).toEqual({ gold: 1, silver: 0, platinum: 1 })

    const typeOptions = ['ring', 'necklace', 'bracelet'].map(type => [type, type])
    expect(await facetCounts('type', { and: [{ style: { eq: 'minimal' } }, selection] }, typeOptions))
      .toEqual({ ring: 1, necklace: 1, bracelet: 1 })

    const fixedGoldMaterial = { material: { eq: values.gold.id } }
    const fixedGold = { and: [base, fixedGoldMaterial] }
    const fixedAndSelected = { and: [fixedGold, selection] }
    expect((await api.find({ model: 'facetItem', where: fixedAndSelected }, { actor })).results.map(({ id }) => id))
      .toEqual([ids.A.id])
    expect(await facetCounts('material', fixedGold, materialOptions)).toEqual({ gold: 1, silver: 0, platinum: 0 })
    expect(await facetCounts('type', { and: [{ style: { eq: 'minimal' } }, fixedGoldMaterial, selection] }, typeOptions))
      .toEqual({ ring: 1, necklace: 1, bracelet: 0 })
  })
}, 60_000)

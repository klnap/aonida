import { Module, Operation, Model } from '../src/index.js'
import { OperationError } from '../src/errors.js'
import { number, reference, text } from '../src/fields.js'
import { z } from 'zod'
import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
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
  const groupCategories = { model: 'story', aggregate: 'count', dimension: 'categories' }
  let duringRollback
  const rollbackRelation = Operation.mutation({
    access: { permission: 'documents:read' },
    input: z.object({ id: z.string(), version: z.number(), categories: z.array(z.string()) }),
    async run({ ctx, input }) {
      await ctx.documents.update({ model: 'story', id: input.id, expectedVersion: input.version, data: { categories: input.categories } })
      duringRollback = await ctx.documents.aggregate(groupCategories)
      throw new Error('rollback the changed relation')
    },
  })
  const feature = Module({ name: 'referenceReports', models: [author, category, story], api: { rollbackRelation } })
  return fixture(feature, async ({ app: { api }, host, actor: owner, sql }) => {
    const publicAuthor = await api.create({ model: 'author', data: { name: 'public' } }, { actor: owner })
    const hiddenAuthor = await api.create({ model: 'author', data: { name: 'temporary' } }, { actor: owner })
    const shared = await api.create({ model: 'category', data: { code: 'shared' } }, { actor: owner })
    const extra = await api.create({ model: 'category', data: { code: 'extra' } }, { actor: owner })
    const hidden = await api.create({ model: 'category', data: { code: 'temporary' } }, { actor: owner })
    const stories = []
    for (const data of [
      { amount: 100, author: publicAuthor.id, categories: [shared.id, extra.id] },
      { amount: 100, author: publicAuthor.id, categories: [shared.id] },
      { amount: 50, author: hiddenAuthor.id, categories: [shared.id, hidden.id] },
    ]) stories.push(await api.create({ model: 'story', data }, { actor: owner }))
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
    expect(await api.aggregate({ model: 'story', aggregate: 'count', dimension: 'author' }, { actor }))
      .toEqual([{ key: publicAuthor.id, value: 2 }])
    await expect(api.find({ model: 'story', where: { author: { eq: hiddenAuthor.id } } }, { actor }))
      .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    const visibleStories = await api.find({ model: 'story', where: { author: { id: { eq: publicAuthor.id } } } }, { actor })
    expect(visibleStories.results).toHaveLength(2)
    expect(visibleStories.results.every(row => !Object.hasOwn(row, 'author'))).toBe(true)
    const authors = await api.aggregate({ model: 'story', aggregate: 'count', dimension: 'author' }, { actor: owner })
    expect(Object.fromEntries(authors.map(({ key, value }) => [key, value])))
      .toEqual({ [publicAuthor.id]: 2, [hiddenAuthor.id]: 1 })
    const buckets = await api.aggregate({ model: 'story', aggregate: 'sum', field: 'amount', dimension: 'categories',
      where: { categories: { some: { code: { eq: 'shared' } } } } }, { actor })
    expect(Object.fromEntries(buckets.map(({ key, value }) => [key, value])))
      .toEqual({ [shared.id]: 200, [extra.id]: 100 })
    const beforeRollback = await api.aggregate(groupCategories, { actor: owner })
    await expect(api.execute('referenceReports.rollbackRelation', {
      id: stories[0].id, version: stories[0].version, categories: [extra.id],
    }, { actor: owner })).rejects.toMatchObject({ code: 'OPERATION_FAILED' })
    expect(duringRollback?.find(bucket => bucket.key === shared.id)?.value)
      .toBe(beforeRollback.find(bucket => bucket.key === shared.id).value - 1)
    expect(await api.aggregate(groupCategories, { actor: owner })).toEqual(beforeRollback)

    const profile = async fanout => {
      const spy = vi.spyOn(Client.prototype, 'query')
      try {
        await api.aggregate(groupCategories, { actor: owner })
        const statements = spy.mock.calls.map(([arg, values]) => typeof arg === 'string' ? { text: arg, values } : arg)
        const grouping = statements.find(query => query.text.includes('SELECT DISTINCT matching.logical_id'))
        expect(grouping).toBeDefined()
        const plans = await sql.unsafe('EXPLAIN (ANALYZE, FORMAT JSON) ' + grouping.text, grouping.values ?? [])
        expect(plans[0]['QUERY PLAN'][0].Plan).toBeDefined()
        if (process.env.AONIDA_QUERY_REPORT) {
          const { appendFile } = await import('node:fs/promises')
          await appendFile(process.env.AONIDA_QUERY_REPORT,
            JSON.stringify({ fanout, statements: statements.length, plan: plans[0]['QUERY PLAN'][0] }) + '\n')
        }
        return statements.length
      } finally { spy.mockRestore() }
    }
    const baseline = await profile(2)
    const additional = await Promise.all(Array.from({ length: 16 }, (_, index) =>
      api.create({ model: 'category', data: { code: 'additional' + index } }, { actor: owner })))
    await api.update({ model: 'story', id: stories[0].id, atomic: true,
      data: { categories: [shared.id, extra.id, ...additional.map(row => row.id)] } }, { actor: owner })
    expect(await profile(18)).toBe(baseline)
    await expect(api.aggregate({ model: 'story', aggregate: 'count', dimension: 'mixed' }, { actor: owner }))
      .rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
  })
}, 60_000)

const facetOptions = {
  material: ['gold', 'silver', 'platinum'],
  type: ['ring', 'necklace', 'bracelet'],
  style: ['minimal', 'vintage', 'deco'],
}
const facetRows = [
  ['A', 'ring', 'gold', 'minimal'],
  ['B', 'ring', 'silver', 'vintage'],
  ['C', 'necklace', 'gold', 'minimal'],
  ['D', 'bracelet', 'silver', 'minimal'],
  ['E', 'ring', 'gold', 'deco'],
  ['F', 'necklace', 'platinum', 'deco'],
  ['G', 'bracelet', 'gold', 'vintage'],
  ['H', 'ring', 'platinum', 'minimal'],
].map(([code, type, material, style]) => ({ code, type, material, style }))

function facetWhere(base, selections, omitted) {
  const conditions = base ? [base] : []
  for (const [group, values] of Object.entries(selections)) {
    if (group === omitted || values.length === 0) continue
    conditions.push(group === 'material' ? { material: { id: { in: values } } } : { [group]: { in: values } })
  }
  return conditions.length ? { and: conditions } : undefined
}

test('the facet recipe matches independent list and group counts across every selection subset', () => {
  const subsets = options => Array.from({ length: 2 ** options.length }, (_, bits) =>
    options.filter((_, position) => bits & 2 ** position))
  const groups = Object.keys(facetOptions)
  const [materials, types, styles] = groups.map(group => subsets(facetOptions[group]))
  const evaluate = (row, predicate) => !predicate || Object.entries(predicate).every(([key, condition]) => {
    if (key === 'and') return condition.every(item => evaluate(row, item))
    return (key === 'material' ? condition.id : condition).in.includes(row[key])
  })
  let lists = 0, distributions = 0
  for (const fixed of [false, true]) {
    const base = fixed ? { material: { id: { in: ['gold'] } } } : undefined
    for (const material of materials) for (const type of types) for (const style of styles) {
      const selections = { material, type, style }
      const reference = omit => facetRows.filter(row => (!fixed || row.material === 'gold') &&
        groups.every(group => group === omit || selections[group].length === 0 || selections[group].includes(row[group])))
      expect(facetRows.filter(row => evaluate(row, facetWhere(base, selections))).map(row => row.code))
        .toEqual(reference().map(row => row.code))
      lists++
      for (const group of groups) {
        const matches = facetRows.filter(row => evaluate(row, facetWhere(base, selections, group)))
        expect(Object.groupBy(matches, row => row[group])).toEqual(Object.groupBy(reference(group), row => row[group]))
        distributions++
      }
    }
  }
  expect({ lists, distributions }).toEqual({ lists: 1024, distributions: 3072 })
})

test('an authorized reference facet operation preserves the base scope and ignores list pagination for counts', () => {
  const material = Model({ name: 'facetMaterial', localization: 'field',
    access: { read: () => ({ code: { ne: 'hidden' } }) }, schema: {
      code: text({ required: true, unique: true, localized: false }), label: text({ required: true }),
    },
  })
  const item = Model({ name: 'facetItem', localization: 'field', schema: {
    type: text({ required: true }),
    material: reference('facetMaterial', { required: true }),
    style: text({ required: true }),
  } })
  const recipe = fixed => Operation.query({
    access: { permission: 'documents:read' },
    input: z.object({
      material: z.array(z.enum(facetOptions.material)).max(3),
      type: z.array(z.enum(facetOptions.type)).max(3),
      style: z.array(z.enum(facetOptions.style)).max(3),
      limit: z.number().int().min(1).max(10),
    }).strict(),
    async run({ ctx, input }) {
      const { results: materials } = await ctx.documents.find({
        model: 'facetMaterial', locale: 'en', where: { code: { in: facetOptions.material } },
        pagination: { limit: facetOptions.material.length },
      })
      const ids = new Map(materials.map(option => [option.code, option.id]))
      const required = fixed ? [...input.material, 'gold'] : input.material
      if (required.some(code => !ids.has(code))) {
        throw new OperationError('RECORD_ACCESS_DENIED', 'A selected facet is unavailable.')
      }
      const base = fixed ? { material: { id: { in: [ids.get('gold')] } } } : undefined
      const selections = { material: input.material.map(code => ids.get(code)), type: input.type, style: input.style }
      const scope = { model: 'facetItem', locale: 'en', where: facetWhere(base, selections) }
      const { results } = await ctx.documents.find({ ...scope, pagination: { limit: input.limit } })
      const total = await ctx.documents.count(scope)
      const optionKeys = {
        material: [...ids],
        type: facetOptions.type.map(code => [code, code]),
        style: facetOptions.style.map(code => [code, code]),
      }
      const counts = {}
      for (const group of Object.keys(optionKeys)) {
        const buckets = await ctx.documents.aggregate({
          model: 'facetItem', locale: 'en', aggregate: 'count', dimension: group, where: facetWhere(base, selections, group),
        })
        const byKey = new Map(buckets.map(bucket => [bucket.key, bucket.value]))
        counts[group] = Object.fromEntries(optionKeys[group].map(([code, key]) => [code, byKey.get(key) ?? 0]))
      }
      return { ids: results.map(row => row.id), total, counts, materials: materials.map(({ id, code, label }) => ({ id, code, label })) }
    },
  })
  const feature = Module({ name: 'referenceFacets', models: [material, item], api: { list: recipe(false), fixedGold: recipe(true) } })
  return fixture(feature, async ({ app: { api }, actor, host }) => {
    const materials = new Map(await Promise.all(facetOptions.material.map(async code =>
      [code, await api.create({ model: 'facetMaterial', locale: 'en', data: { code, label: code } }, { actor })])))
    const items = new Map(await Promise.all(facetRows.map(async ({ code, type, material, style }) => [code,
      await api.create({ model: 'facetItem', locale: 'en', data: { type, material: materials.get(material).id, style } }, { actor })])))
    const input = { material: ['gold', 'silver'], type: ['ring'], style: ['minimal'], limit: 1 }
    const result = await api.execute('referenceFacets.list', input, { actor })
    expect(result).toMatchObject({
      ids: [items.get('A').id], total: 1,
      counts: { material: { gold: 1, silver: 0, platinum: 1 }, type: { ring: 1, necklace: 1, bracelet: 1 } },
    })
    expect(await api.execute('referenceFacets.list', { ...input, limit: 5 }, { actor })).toEqual(result)
    expect(await api.execute('referenceFacets.fixedGold', input, { actor })).toMatchObject({
      ids: [items.get('A').id], total: 1,
      counts: { material: { gold: 1, silver: 0, platinum: 0 }, type: { ring: 1, necklace: 1, bracelet: 0 } },
    })

    const gold = materials.get('gold')
    await api.update({ model: 'facetMaterial', id: gold.id, locale: 'en', expectedVersion: gold.version,
      data: { label: 'Gold finish' } }, { actor })
    const relabeled = await api.execute('referenceFacets.list', input, { actor })
    expect(relabeled.counts).toEqual(result.counts)
    expect(relabeled.materials.find(option => option.id === gold.id)).toMatchObject({ label: 'Gold finish' })

    const platinum = materials.get('platinum')
    await api.update({ model: 'facetMaterial', id: platinum.id, locale: 'en', expectedVersion: platinum.version,
      data: { code: 'hidden', label: 'Private material' } }, { actor })
    const access = host.services.accessManagement
    const [{ id: actorId }] = await access.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
    const role = await access.createRole({ name: 'Facet reader', actorId, permissions: [
      'documents:read', 'model.facetitem:read', 'model.facetmaterial:read',
      'field.facetitem.type:read', 'field.facetitem.style:read', 'field.facetitem.material:read',
      'field.facetmaterial.code:read', 'field.facetmaterial.label:read',
    ] })
    const email = 'facet-reader@example.test', password = crypto.randomUUID()
    const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId })
    const names = { firstName: 'Facet', lastName: 'Reader' }
    const readerId = await host.authentication.establishInvitedAccount({ email, password, ...names })
    await access.acceptInvitation({ token: invitation.token, userId: readerId, ...names })
    const reader = await login(host, email, password)
    const restricted = await api.execute('referenceFacets.list', input, { actor: reader })
    expect(restricted.counts.material).toEqual({ gold: 1, silver: 0 })
    expect(restricted.materials.some(option => option.id === platinum.id || option.label === 'Private material')).toBe(false)
    await expect(api.execute('referenceFacets.list', { ...input, material: ['platinum'] }, { actor: reader }))
      .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })
}, 60_000)

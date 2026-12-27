import { expect, test } from 'vite-plus/test'
import { Model, text, integer, boolean, relationship, slug } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('stored chains, filtered projections and rollback use the transaction of the write', () => {
  const people = Model({ name: 'reviewers', schema: { active: boolean(), privateNote: text({ sensitive: true }) } })
  let last
  const exhibit = Model({ name: 'exhibits', schema: {
    title: text().trim().min(2),
    slug: slug({ computed: ({ data }) => data.title }),
    amount: integer().min(0),
    absent: text({ validate: ({ schema }) => schema.min(1) }).optional(),
    explicit: text().nullable(),
    double: integer({ computed: ({ data }) => data.amount * 2 }),
    reviewers: relationship({ model: people, multiple: true, validate: {
      shared: ({ schema }) => schema.min(1).max(100),
      server: ({ schema, resolve }) => schema.superRefine(async (ids, ctx) => {
        last = await resolve(ids, { select: ['active'] })
        last.forEach((row,index) => {
          if (!row.active) ctx.addIssue({ code: 'custom', path: [index], message: 'Unavailable reviewer' })
        })
      }),
    } }),
  } })
  return customScenario([people, exhibit], async ({ services: { api } }) => {
    const add = active => api.create({ model: 'reviewers', data: { active, privateNote: 'confidential' } })
    const good = await add(true)
    const bad = await add(false)
    const model = 'exhibits'
    const data = { explicit: null, title: '  Łódź II ', amount: 3, reviewers: [good.id] }
    await expect(api.create({ model, data: { ...data, reviewers: [bad.id, good.id] } })).rejects.toMatchObject({
      validation: { path: 'document.reviewers[0]' },
    })
    expect(last).toEqual([{ active: false }, { active: true }])
    expect(await api.count({ model })).toBe(0)
    await expect(api.create({ model, data: { ...data, double: 42 } })).rejects.toThrow()
    const first = await api.create({ model, data })
    expect(first).not.toHaveProperty('absent')
    expect(first).toHaveProperty('explicit', null)
    await expect(api.update({ model, id: first.id, expectedVersion: first.version, data: { absent: null } })).rejects.toThrow()
    expect(first).toMatchObject({ title: 'Łódź II', slug: 'lodz-ii', double: 6 })
    await expect(api.update({ model, id: first.id, expectedVersion: first.version, data: { amount: 4 } }))
      .resolves.toMatchObject({ amount: 4, double: 8, reviewers: [good.id] })
  })
})

test('module-owned accession numbers validate on write and preserve the original immutable scalar', async () => {
  const { default: Atlas, Artifact } = await import('../consumer-test/models/atlas.ts')
  const { compileAppSchema } = await import('../src/application/app-services.js')
  expect(() => compileAppSchema({ models: [Artifact] })).toThrow(/accessionNumber/)
  expect(() => compileAppSchema({ models: [], modules: [Atlas, { name: 'conflict', fields: Atlas.fields }] })).toThrow(/accessionNumber/)
  const helper = Model({ name: 'places', schema: { name: text() } })
  return customScenario([helper], async ({ services: { api } }) => {
    const model = 'artifacts'
    await expect(api.create({ model, data: { accession: 'bad' } })).rejects.toThrow()
    const first = await api.create({ model, data: { accession: 'AT-000123' } })
    await expect(api.update({ model, id: first.id, expectedVersion: first.version, data: { accession: 'AT-000124' } })).rejects.toThrow()
    expect(await api.findById({ model, id: first.id })).toMatchObject({ accession: 'AT-000123' })
    expect(await api.count({ model })).toBe(1)
  }, [Atlas])
})

test('a concurrent target mutation cannot invalidate an eligibility check before assignment commits', () => {
  const people = Model({ name: 'reviewers', schema: { active: boolean() } })
  const checked = Promise.withResolvers()
  const release = Promise.withResolvers()
  const jobs = Model({ name: 'assignments', schema: {
    reviewer: relationship({ model: people, validate: {
      shared: ({ schema }) => schema.min(1),
      server: ({ schema, resolve }) => schema.refine(async id => {
        const { active } = await resolve(id, { select: ['active'] })
        checked.resolve()
        await release.promise
        return active
      }),
    } }),
  } })
  return customScenario([people, jobs], async ({ services: { api }, sql }) => {
    const { id } = await api.create({ model: 'reviewers', data: { active: true } })
    const assign = () => api.create({ model: 'assignments', data: { reviewer: id } })
    const pending = assign()
    try {
      await Promise.race([checked.promise, pending])
      await expect(sql`select id from reviewers where id = ${id} for update nowait`).rejects.toMatchObject({ code: '55P03' })
    } finally {
      release.resolve()
      await pending
    }
    await sql`update reviewers set active = false where id = ${id}`
    await expect(assign()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await api.count({ model: 'assignments' })).toBe(1)
  })
})

test('timestamp policy controls CRUD results, filters and sorting independently of storage clocks', () => {
  const inventory = Model({ name: 'inventory', timestamps: { updatedAt: false }, schema: { item: text() } })
  const slots = Model({ name: 'slots', timestamps: false, schema: { item: text() } })
  return customScenario([inventory, slots], async ({ services: { api } }) => {
    for (const model of ['inventory', 'slots']) {
      const first = await api.create({ model, data: { item: 'one' } })
      const saved = await api.update({ model, id: first.id, expectedVersion: first.version, data: { item: 'two' } })
      const found = await api.find({ model })
      expect(found.results[0]).toMatchObject({ id: first.id, item: 'two' })
      for (const record of [first, saved, found.results[0], await api.findById({ model, id: first.id })]) {
        expect(Object.hasOwn(record, 'createdAt')).toBe(model === 'inventory')
        expect(record).not.toHaveProperty('updatedAt')
      }
      await expect(api.find({ model, sort: '-updatedAt' })).rejects.toThrow(/timestamp/)
      await expect(api.find({ model, where: { updatedAt: { isNull: true } } })).rejects.toThrow(/timestamp/)
    }
  })
})

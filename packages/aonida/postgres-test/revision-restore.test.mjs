import { expect, test } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { customScenario, scenario } from './testing/management.mjs'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'

test('confirmation runs transforming hooks once and rolls back a rejected write and its job', () => {
  const model = 'categories'
  let transforms = 0
  let reject = true
  const job = Job({ name: 'revision.index', input: z.object({ id: z.string() }), async run() {} })
  const hook = {
    model,
    beforeUpdate({ data }) {
      if (data.name !== 'First') return
      transforms++
      return { ...data, name: 'Restored' }
    },
    async afterUpdate({ id, data, jobs }) {
      if (data.name !== 'Restored') return
      await jobs.enqueue(job.name, { id }, { idempotencyKey: id })
      if (reject) throw new Error('Rejected after restore')
    },
  }
  return scenario(async ({ services: { api, jobs } }) => {
    const first = await api.create({ model, locale: 'en', data: { name: 'First', identifier: 'first', slug: 'first' } })
    const key = { model, id: first.id, locale: 'en' }
    const history = async () => (await api.findRevisions(key)).results.map(row => row.id)
    const [revisionId] = await history()
    const changed = await api.update({ ...key, data: { name: 'Current' }, expectedVersion: first.version })
    const live = await api.publish({ ...key, includeShared: true, expectedVersion: changed.version })
    const published = () => api.findById({ ...key, stage: 'published' })
    const publicBefore = await published()
    const before = await history()
    const input = { ...key, revisionId, expectedVersion: live.version }
    const { impactToken } = await api.previewRevisionRestore(input)
    expect(impactToken).toBeTruthy()
    expect(transforms).toBe(0)
    const restore = () => api.restoreRevision({ ...input, impactToken })
    await expect(restore()).rejects.toThrow('Rejected after restore')
    expect(transforms).toBe(1)
    expect(await api.findById(key)).toMatchObject({ name: 'Current', version: live.version })
    expect(await published()).toEqual(publicBefore)
    expect(await history()).toEqual(before)
    expect((await jobs.list()).results).toEqual([])
    reject = false
    expect(await restore()).toMatchObject({ name: 'Restored', version: live.version + 1 })
    expect(transforms).toBe(2)
    expect(await history()).toHaveLength(before.length + 1)
    expect(await published()).toMatchObject({ name: 'Current' })
    expect((await jobs.list()).results).toHaveLength(1)
  }, [{ name: 'revisionIndex', hooks: [hook], jobs: [job] }])
}, 60000)

test('revision-only restore immediately changes public data and respects keys held in Trash', () => {
  const model = 'restoreKeys'
  const pages = Model({ name: model, lifecycle: { drafts: false, revisions: true }, schema: { slug: text({ unique: true }) } })
  return customScenario([pages], async ({ services: { api } }) => {
    const create = slug => api.create({ model, data: { slug } })
    const first = await create('original')
    const key = { model, id: first.id }
    const [revision] = (await api.findRevisions(key)).results
    const changed = await api.update({ ...key, expectedVersion: first.version, data: { slug: 'current' } })
    const input = { ...key, revisionId: revision.id, expectedVersion: changed.version }
    const { impactToken } = await api.previewRevisionRestore(input)
    const owner = await create('original')
    await api.delete({ model, id: owner.id, expectedVersion: owner.version })
    expect((await api.previewRevisionRestore(input)).issues).toMatchObject([{ field: 'slug' }])
    await expect(api.restoreRevision({ ...input, impactToken })).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
    const published = () => api.findById({ ...key, stage: 'published' })
    expect(await published()).toMatchObject({ slug: 'current' })
    const resolved = { ...input, replacements: { slug: 'available' } }
    const preview = await api.previewRevisionRestore(resolved)
    await api.restoreRevision({ ...resolved, impactToken: preview.impactToken })
    expect(await published()).toMatchObject({ slug: 'available' })
  })
}, 30000)

for (const drafts of [true, false]) {
  test(`a competing PL slug blocks restore without changing EN, shared data or history; drafts=${drafts}`, () => {
    const model = 'restorePages'
    const pages = Model({ name: model, localization: 'field', lifecycle: { drafts, revisions: true },
      schema: {
        slug: text({ localized: true, unique: true }),
        code: text({ localized: false, unique: true }),
      },
    })
    return customScenario([pages], async ({ services: { api } }) => {
      const create = (locale, slug, code) => api.create({ model, locale, data: { slug, code } })
      const first = await create('pl', 'original', 'shared')
      const key = { model, id: first.id, locale: 'pl' }
      const history = async () => (await api.findRevisions(key)).results.map(row => row.id)
      const [revisionId] = await history()
      const en = await api.createLocale({ ...key, locale: 'en', expectedVersion: first.version, data: { slug: 'english' } })
      const changed = await api.update({ ...key, expectedVersion: en.version, data: { slug: 'current', code: 'new' } })
      const input = { ...key, revisionId, expectedVersion: changed.version }
      await create('en', 'original', 'shared')
      const preview = await api.previewRevisionRestore(input)
      expect(preview.issues).toEqual([])
      expect((await api.previewRevisionRestore({ ...input, includeShared: true })).issues)
        .toMatchObject([{ field: 'code', scope: 'shared' }])
      const before = await history()
      const competing = await Promise.allSettled([
        api.restoreRevision({ ...input, impactToken: preview.impactToken }),
        create('pl', 'original', 'competitor'),
      ])
      expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(competing.find(result => result.status === 'rejected')?.reason).toMatchObject({ code: 'UNIQUE_CONFLICT' })
      const won = competing[0].status === 'fulfilled'
      expect(await history()).toHaveLength(before.length + Number(won))
      expect(await api.findById({ ...key, stage: 'draft' })).toMatchObject({ slug: won ? 'original' : 'current', code: 'new' })
      expect(await api.findById({ ...key, locale: 'en', stage: 'draft' })).toMatchObject({ slug: 'english', code: 'new' })
      expect((await api.findRevision({ ...key, revisionId })).snapshot).toMatchObject({ slug: 'original', code: 'shared' })
    })
  }, 30000)
}

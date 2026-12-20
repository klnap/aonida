import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'

const model = 'categories'
const initial = { name: 'North', identifier: 'north', slug: 'north' }
const create = (api) => api.create({ model, locale: 'en', data: initial })

test('hook replacements compose before validation and rejected updates preserve both revisions and public values', () => {
  const calls = []
  const normalize = {
    model,
    beforeUpdate({ data, metadata }) {
      if (metadata?.invalid) return ['invalid']
      return { ...data, name: data.name.trim() }
    },
  }
  const route = {
    model,
    beforeUpdate({ data }) {
      return { ...data, slug: data.name.toLowerCase() }
    },
    afterUpdate({ data, id, locale, metadata }) {
      calls.push({ data, id, locale })
      if (metadata?.reject) throw new Error('Review rejected')
    },
  }
  return scenario(
    async ({ services: { api } }) => {
      const item = await create(api)
      const key = { model, id: item.id, locale: 'en' }
      const live = await api.publish({ ...key, includeShared: true, expectedVersion: item.version })
      const update = (name, metadata) =>
        api.update({ ...key, data: { name }, expectedVersion: live.version, metadata })
      const revisions = async () =>
        (await api.findRevisions(key)).results.map((r) => r.id)
      const original = await revisions()
      await expect(update('Invalid', { invalid: true })).rejects.toMatchObject({
        code: 'INVALID_OPERATION',
      })
      await update(' North ', {})
      expect(calls).toEqual([])
      await expect(update(' South ', { reject: true })).rejects.toThrow('Review rejected')
      expect(calls).toMatchObject([
        { id: item.id, locale: 'en', data: { name: 'South', slug: 'south', identifier: 'north' } },
      ])
      expect(await revisions()).toEqual(original)
      expect(await api.findById(key)).toMatchObject({ ...initial, version: live.version })
      const saved = await update(' West ', {})
      expect(saved).toMatchObject({ name: 'West', slug: 'west', version: live.version + 1 })
      expect(await revisions()).toHaveLength(original.length + 1)
      expect(await api.findById({ ...key, stage: 'published' })).toMatchObject(initial)
    },
    [{ name: 'routing', hooks: [normalize, route] }],
  )
}, 120000)

test('a failed after-delete hook rolls back trash, version and both transaction-bound jobs', () => {
  const delivered = []
  const job = Job({
    name: 'index.removal',
    input: z.object({ id: z.string(), phase: z.string() }),
    async run({ input }) {
      delivered.push(input)
    },
  })
  const enqueue =
    (phase) =>
    async ({ id, jobs, metadata }) => {
      await jobs.enqueue(job.name, { id, phase }, { idempotencyKey: id + '-' + phase })
      if (phase === 'after' && metadata?.reject) throw new Error('Removal rejected')
    }
  const hook = { model, beforeDelete: enqueue('before'), afterDelete: enqueue('after') }
  return scenario(
    async ({ services: { api, jobs } }) => {
      const item = await create(api)
      const key = { model, id: item.id }
      const remove = (reject) =>
        api.delete({ ...key, expectedVersion: item.version, metadata: { reject } })
      const trash = async () => (await api.listTrash({ pagination: { total: true }, model, query: item.id })).results
      await expect(remove(true)).rejects.toThrow('Removal rejected')
      expect((await jobs.list()).results).toEqual([])
      expect(await trash()).toEqual([])
      expect(await api.findById({ ...key, locale: 'en' })).toMatchObject({
        ...initial,
        version: item.version,
      })
      await remove(false)
      expect(await trash()).toMatchObject([{ version: item.version + 1 }])
      expect(await jobs.processBatch()).toMatchObject({ claimed: 2, completed: 2 })
      expect(delivered).toHaveLength(2)
      expect(delivered).toEqual(
        expect.arrayContaining(['before', 'after'].map((phase) => ({ id: item.id, phase }))),
      )
    },
    [{ name: 'removal', hooks: [hook], jobs: [job] }],
  )
}, 120000)

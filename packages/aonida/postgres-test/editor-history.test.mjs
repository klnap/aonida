import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const model = 'categories',
  locale = 'en'
async function history(client) {
  const { document } = await client.createDocument(model, {
    locale,
    data: { identifier: 'park', name: 'Park', slug: 'park' },
  })
  const { id, version } = document
  const { document: edit } = await client.updateDocument(model, id, {
    locale,
    expectedVersion: version,
    data: { name: 'Reserve' },
  })
  const revisions = await client.getRevisions(model, id, locale)
  const initial = revisions.results.find((r) => r.version === version && r.locale === locale)
  return { id, edit, initial, point: 'revision:' + initial.id }
}
test(
  'revision comparison includes shared and localized fields and rejects unrelated points',
  () =>
    scenario(async ({ dashboard, request }) => {
      const client = await dashboard()
      const { id, edit, initial, point } = await history(client)
      const compare = (left, right, lang = locale) =>
        client.getRevisionComparison(model, id, left, right, lang)
      const result = await compare(point, 'draft')
      expect(result.scope).toBe('all')
      expect(result.left.snapshot).toMatchObject({ identifier: 'park', slug: 'park' })
      expect(result.right.snapshot).toMatchObject({ identifier: 'park', slug: 'park' })
      expect(result.left.snapshot).toMatchObject({ name: 'Park' })
      expect(result.right.snapshot).toMatchObject({ name: 'Reserve' })
      expect(result.diff).toMatchObject({ comparable: true, changedFields: ['name'] })
      expect((await compare('draft', 'published')).right.snapshot).toBeNull()
      expect((await client.getRevision(model, id, initial.id)).snapshot).toEqual(
        result.left.snapshot,
      )
      const path = '/api/admin/models/categories/documents/' + id
      const legacy = await request(
        path + '/comparison?locale=en&revisionId=' + initial.id + '&stage=draft',
      )
      expect(legacy.diff).toEqual(result.diff)
      for (const [a, b] of [
        ['draft', 'draft'],
        ['deleted', 'draft'],
        ['revision:x', 'published'],
      ])
        await expect(compare(a, b)).rejects.toMatchObject({ status: 400 })
      await expect(compare(point, 'draft', 'pl')).rejects.toMatchObject({
        code: 'INVALID_REVISION',
      })
      await request(path + '/comparison?locale=en&perspective=published', 'GET', undefined, 403)
      const other = (
        await client.createDocument(model, {
          locale,
          data: { identifier: 'garden', name: 'Garden', slug: 'garden' },
        })
      ).document
      await expect(
        client.getRevisionComparison(model, other.id, point, 'draft', locale),
      ).rejects.toMatchObject({ code: 'INVALID_REVISION' })
      expect((await client.getDocument(model, id, locale)).document.version).toBe(edit.version)
    }),
  30000,
)

test(
  'checkpoints and activity filters expose the intended version without changing the draft',
  () =>
    scenario(async ({ dashboard, request }) => {
      const client = await dashboard()
      const { id, initial, edit } = await history(client)
      const save = (name) => client.saveRevisionCheckpoint(model, id, initial.id, name)
      const read = () => client.getRevisionCheckpoint(model, id, initial.id)
      expect(await read()).toEqual({ checkpoint: null })
      const named = await save('Before renaming')
      expect(named.checkpoint.name).toBe('Before renaming')
      expect(await read()).toEqual(named)
      await expect(save(' '.repeat(5))).rejects.toMatchObject({ status: 400 })
      expect(await read()).toEqual(named)
      expect(await save(null)).toEqual({ checkpoint: null })
      expect(await read()).toEqual({ checkpoint: null })
      const activity = ({ limit, page, ...input }) => client.getActivity(model, id, { locale, ...input, pagination: { page, limit, total: true } })
      const first = await activity({ limit: 1 })
      expect(first.pagination.total.items).toBeGreaterThanOrEqual(2)
      const second = await activity({ page: 2, limit: 1 })
      expect(second.results[0].id).not.toBe(first.results[0].id)
      const selected = await activity({ action: 'content.update', fieldIdentity: ['name'] })
      expect(selected.results.map((r) => r.action)).toEqual(['content.update'])
      expect((await activity({ field: 'doesNotExist' })).pagination.total.items).toBe(0)
      const path = '/api/admin/models/categories/documents/' + id + '/activity?locale=en&'
      for (const query of [
        'shared=1',
        'limit=101',
        'fieldIdentity=bad',
        'fieldIdentity=[2]',
        'unknown=true',
      ])
        await request(path + query, 'GET', undefined, 400)
      await request(path + 'stage=published', 'GET', undefined, 403)
      expect((await client.getDocument(model, id, locale)).document.version).toBe(edit.version)
    }),
  30000,
)

test('both comparison sides omit encrypted and sensitive values, including their change counts', async () => {
  const { Model, text } = await import('../src/models/declarations.js')
  const { randomBytes } = await import('node:crypto')
  const model = 'reviewable'
  const schema = Model({ name: model, localization: 'none', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false }), privateCode: text({ required: false, encrypted: true }), restricted: text({ required: false, sensitive: true }) } })
  await scenario(async ({ dashboard, services: { api } }) => {
    const client = await dashboard()
    const { id, version } = await api.create({ model, data: { title: 'Same', privateCode: 'Protected one', restricted: 'Hidden one' } })
    const original = (await api.findRevisions({ model, id })).results[0]
    const edit = await api.update({ model, id, expectedVersion: version,
      data: { privateCode: 'Protected two', restricted: 'Hidden two' } })
    const point = 'revision:' + original.id
    for (const [a, b] of [[point, 'draft'], ['draft', point]]) {
      const result = await client.getRevisionComparison(model, id, a, b)
      expect(result.left.snapshot).toEqual({ title: 'Same' })
      expect(result.right.snapshot).toEqual({ title: 'Same' })
      expect(result.diff.changedFields).toEqual([])
      expect(JSON.stringify(result)).not.toMatch(/Protected|Hidden|privateCode|restricted/)
    }
    await expect(api.restoreRevision({ model, id, revisionId: original.id, expectedVersion: version })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect((await api.findById({ model, id })).version).toBe(edit.version)
  }, [], undefined, undefined, undefined, { models: [schema], encryption: { key: randomBytes(32).toString('base64') } })
}, 30000)

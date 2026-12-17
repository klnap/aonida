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
  const initial = revisions.docs.find((r) => r.version === version && r.locale === locale)
  return { id, edit, initial, point: 'revision:' + initial.id }
}
test(
  'revision comparison keeps localized and shared snapshots separate and rejects unrelated points',
  () =>
    scenario(async ({ dashboard, request, services }) => {
      const client = await dashboard()
      const { id, edit, initial, point } = await history(client)
      const compare = (left, right, lang = locale) =>
        client.getRevisionComparison(model, id, left, right, lang)
      const result = await compare(point, 'draft')
      const shared = (await services.api.findRevisions({ model, id, scope: 'shared' })).docs[0]
      const sharedPoint = 'revision:' + shared.id
      expect(await compare(sharedPoint, 'draft')).toMatchObject({
        scope: 'shared',
        diff: { changedFields: [] },
      })
      await expect(compare(sharedPoint, point)).rejects.toMatchObject({ code: 'INVALID_REVISION' })
      expect(result.scope).toBe('localized')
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
      const activity = (input) => client.getActivity(model, id, { locale, ...input })
      const first = await activity({ limit: 1 })
      expect(first.totalDocs).toBeGreaterThanOrEqual(2)
      const second = await activity({ page: 2, limit: 1 })
      expect(second.docs[0].id).not.toBe(first.docs[0].id)
      const selected = await activity({ action: 'content.update', fieldIdentity: ['name'] })
      expect(selected.docs.map((r) => r.action)).toEqual(['content.update'])
      expect((await activity({ field: 'doesNotExist' })).totalDocs).toBe(0)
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

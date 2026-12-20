import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test(
  'Management history and integrity checks bind trash and restoration to separate reviewed versions',
  () =>
    scenario(async ({ request, dashboard }) => {
      const client = await dashboard()
      const model = 'categories',
        locale = 'en',
        stage = 'draft'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'Station', identifier: 'station', slug: 'station' },
      })
      const { id, version } = document
      const path = 'models/categories/documents/' + id
      const get = (suffix) => request(path + suffix)
      expect((await get('/lifecycle?locale=en')).lifecycle.version).toBe(version)
      expect((await get('/localization?stage=draft')).workspace).toMatchObject({ id, version })
      expect((await get('/quality?stage=draft&locale=en')).issues).toEqual(
        (await client.inspectQuality(model, id, { locale, stage })).issues,
      )
      expect(await client.contentHealth({ model, locale, stage, pagination: { page: 1, total: true } })).toMatchObject({
        evaluated: 1,
        pagination: { total: { items: 1 } },
      })
      for (const direction of ['incoming', 'outgoing']) {
        const report = await get(
          '/dependencies?direction=' + direction + '&locale=en&stage=draft&page=1',
        )
        expect(report.entries).toEqual([])
        expect(
          (await client.inspectDependencies(model, id, { stage, locale, page: 1, direction }))
            .entries,
        ).toEqual([])
      }
      for (const suffix of [
        '/dependencies?direction=sideways',
        '/impact?operation=unknown',
        '/quality?unknown=1',
        '/localization?stage=wrong',
      ])
        await request(path + suffix, 'GET', undefined, 400)
      const impact = async (operation) => (await get('/impact?operation=' + operation)).impact.token
      const originalToken = await impact('trash')
      const { document: edit } = await client.updateDocument(model, id, {
        locale,
        expectedVersion: version,
        data: { name: 'Changed' },
      })
      await request(
        path + '/trash',
        'POST',
        { expectedVersion: edit.version, impactToken: originalToken },
        409,
      )
      const history = (await get('/revisions?locale=en')).result
      const original = history.results.find(
        (item) => item.version === version && item.locale === locale,
      )
      const revision = '/revisions/' + original.id
      expect((await get(revision)).revision.snapshot).toMatchObject({ name: 'Station' })
      const restore = path + revision + '/restore'
      await request(restore, 'POST', { locale, expectedVersion: version }, 409)
      const { result } = await request(restore, 'POST', { locale, expectedVersion: edit.version })
      expect((await client.getDocument(model, id, locale)).document.name).toBe('Station')
      const trash = path + '/trash'
      expect(
        await request(trash, 'POST', {
          expectedVersion: result.version,
          impactToken: await impact('trash'),
        }),
      ).toMatchObject({ id, trashed: true })
      const list = () => request('trash?model=categories&pagination={"total":true}')
      const { results: entries } = await list()
      expect(entries).toMatchObject([{ id, model }])
      const receipt = {
        expectedVersion: entries[0].version,
        trashedAt: entries[0].trashedAt,
        impactToken: await impact('restore'),
      }
      await request(trash + '/restore', 'POST', { ...receipt, trashedAt: 'bad' }, 400)
      await request(trash + '/restore', 'POST', { ...receipt, impactToken: originalToken }, 409)
      expect((await list()).pagination.total.items).toBe(1)
      expect(await request(trash + '/restore', 'POST', receipt)).toMatchObject({
        restored: true,
        id,
      })
      expect((await list()).pagination.total.items).toBe(0)
      expect((await client.getDocument(model, id, locale)).document.name).toBe('Station')
    }),
  60000,
)

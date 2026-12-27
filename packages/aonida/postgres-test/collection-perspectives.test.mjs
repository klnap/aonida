import { expect, test } from 'vite-plus/test'
import { scenario, customScenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'

async function verify(api, query, ids) {
  const expected = [...ids].sort()
  const result = await api.find({ ...query, pagination: { total: true } })
  expect(result.results.map((row) => row.id).sort(), JSON.stringify(query)).toEqual(expected)
  expect(result.pagination.total.items).toBe(ids.length)
  expect(await api.count(query)).toBe(ids.length)
}

test(
  'translation presence, working status and live visibility distinguish missing, draft, clean and edited variants',
  () =>
    scenario(async ({ services: { api }, request }) => {
      const model = 'categories'
      const create = async (name) =>
        api.create({ model, locale: 'en', data: { identifier: name, slug: name, name } })
      const [missing, draft, clean, edited] = await Promise.all(
        ['missing', 'draft', 'clean', 'edited'].map(create),
      )
      const locale = 'pl'
      const base = { model, locale }
      for (const item of [draft, clean, edited]) {
        const identity = { ...base, id: item.id }
        const translated = await api.createLocale({
          ...identity,
          expectedVersion: item.version,
          data: { name: 'PL ' + item.name, slug: 'pl-' + item.slug },
        })
        if (item === draft) continue
        const published = await api.publish({
          ...identity,
          expectedVersion: translated.version,
          includeShared: true,
        })
        if (item === edited)
          await api.update({
            ...identity,
            expectedVersion: published.version,
            data: { name: 'Changed' },
          })
      }
      await api.publish({
        model,
        id: missing.id,
        locale: 'en',
        expectedVersion: missing.version,
        includeShared: true,
      })
      for (const [kind, value, rows] of [
        ['translation', 'missing', [missing]],
        ['translation', 'exists', [draft, clean, edited]],
        ['translation', 'published', [clean, edited]],
        ['translation', 'unpublished', [missing, draft]],
        ['publication', 'draft', [draft]],
        ['publication', 'published', [clean]],
        ['publication', 'modified', [edited]],
      ]) {
        const ids = rows.map((row) => row.id)
        await verify(api, { ...base, [kind]: value }, ids)
        const field = '$' + kind
        await verify(api, { ...base, where: { [field]: { eq: value } } }, ids)
        const query = new URLSearchParams({
          locale,
          filterExpression: JSON.stringify([{ field, operator: 'eq', value }]),
        })
        const result = await request('/api/admin/models/categories/documents?' + query)
        expect(result.results.map((doc) => doc.id).sort()).toEqual(ids.sort())
      }
      await verify(
        api,
        {
          ...base,
          where: {
            or: [{ $translation: { eq: 'missing' } }, { $publication: { eq: 'modified' } }],
          },
        },
        [missing.id, edited.id],
      )
      await verify(api, { ...base, stage: 'published', translation: 'missing' }, [missing.id])
      await verify(api, { ...base, stage: 'published', translation: 'exists' }, [
        clean.id,
        edited.id,
      ])
      await expect(
        api.find({ ...base, stage: 'published', publication: 'draft' }),
      ).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
    }),
  60000,
)

const notices = Model({
  name: 'notices',
  lifecycle: { drafts: true, revisions: true },
  localization: 'none',
  schema: { title: text({ required: false }), note: text({ required: false }) },
})
test(
  'publication filters follow actual differences, including null transitions and reversions',
  () =>
    customScenario([notices], async ({ services: { api } }) => {
      const base = { model: 'notices' }
      const first = await api.create({ ...base, data: { title: 'Published' } })
      const second = await api.create({ ...base, data: { title: 'Draft' } })
      const key = { ...base, id: first.id }
      const live = await api.publish({ ...key, expectedVersion: first.version })
      const check = async (modified) => {
        for (const [status, ids] of [
          ['published', modified ? [] : [first.id]],
          ['modified', modified ? [first.id] : []],
          ['draft', [second.id]],
        ]) {
          await verify(api, { ...base, publication: status }, ids)
          await verify(api, { ...base, where: { $publication: { eq: status } } }, ids)
        }
      }
      await check(false)
      const changed = await api.update({
        ...key,
        expectedVersion: live.version,
        data: { note: 'New' },
      })
      await check(true)
      await api.update({ ...key, expectedVersion: changed.version, data: { note: null } })
      await check(false)
      expect((await api.findById({ ...key, stage: 'published' })).note).toBeNull()
    }),
  60000,
)

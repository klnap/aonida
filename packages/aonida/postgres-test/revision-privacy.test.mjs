import { expect, test } from 'vite-plus/test'
import { defineModel, text, array, group } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'
const context = {
  actor: { type: 'user', id: 'reviewer' },
  authorization: { superAdmin: true, roles: [], permissions: [] },
}
const journals = defineModel({
  name: 'journals',
  localization: 'field',
  publishing: true,
  fields: { series: text(), title: text({ localized: true }), owner: text({ localized: true }) },
  access: {
    revision: ({ user, locale }) =>
      user?.id === 'translator' ? locale === 'en' : { owner: { eq: 'alice' } },
  },
})
test(
  'revision detail, checkpoint reads and writes honor the stored locale and restrict totals before pagination',
  () =>
    customScenario([journals], async ({ services: { api } }) => {
      const model = 'journals'
      const initial = await api.create({
        model,
        locale: 'pl',
        data: { series: 'Publications', owner: 'alice', title: 'Available' },
      })
      const key = { model, id: initial.id }
      const translated = await api.createLocale({
        ...key,
        locale: 'en',
        expectedVersion: initial.version,
        data: { owner: 'bob', title: 'Restricted' },
      })
      const list = async (locale) =>
        (await api.findRevisions({ ...key, scope: 'locale', locale, context })).docs[0].id
      const pl = { ...key, revisionId: await list('pl') },
        en = { ...key, revisionId: await list('en') }
      await api.setRevisionCheckpoint({ ...en, context, name: 'Restricted label' })
      const denied = { code: 'RECORD_ACCESS_DENIED' }
      await expect(api.findRevisions({ ...key, locale: 'en' })).rejects.toMatchObject(denied)
      expect(await api.findRevision(pl)).toMatchObject({ snapshot: { title: 'Available' } })
      await expect.soft(api.findRevision(en)).rejects.toMatchObject(denied)
      await expect.soft(api.getRevisionCheckpoint(en)).rejects.toMatchObject(denied)
      await expect
        .soft(api.setRevisionCheckpoint({ ...en, name: 'Replaced' }))
        .rejects.toMatchObject(denied)
      expect
        .soft(await api.getRevisionCheckpoint({ ...en, context }))
        .toMatchObject({ name: 'Restricted label' })
      expect
        .soft(
          await api.findRevisions({ ...key, scope: 'locale', limit: 1, includeSummaries: true }),
        )
        .toMatchObject({ totalDocs: 1, totalPages: 1, docs: [{ id: pl.revisionId }] })
      const translator = {
        actor: { type: 'user', id: 'translator' },
        authorization: { superAdmin: false, roles: [], permissions: [] },
      }
      expect(await api.findRevision({ ...en, context: translator })).toMatchObject({
        snapshot: { title: 'Restricted' },
      })
      await expect(api.findRevision({ ...pl, context: translator })).rejects.toMatchObject(denied)
      const shared = (await api.findRevisions({ ...key, scope: 'shared', context })).docs[0]
      await expect(
        api.findRevisions({ ...key, locale: 'en', scope: 'shared', context: translator }),
      ).rejects.toMatchObject(denied)
      await expect(
        api.restoreRevision({
          ...key,
          locale: 'en',
          revisionId: shared.id,
          includeShared: true,
          expectedVersion: translated.version,
          context: translator,
        }),
      ).rejects.toMatchObject(denied)
      expect((await api.findById({ ...key, locale: 'en' })).version).toBe(translated.version)
      await api.setRevisionCheckpoint({
        ...key,
        revisionId: shared.id,
        context,
        name: 'Shared label',
      })
      await expect(
        api.findRevision({ ...key, revisionId: shared.id, context: translator }),
      ).rejects.toMatchObject(denied)
      expect(
        await api.findRevisions({
          ...key,
          locale: 'en',
          includeSummaries: true,
          context: translator,
        }),
      ).toMatchObject({ totalDocs: 1, docs: [{ id: en.revisionId }] })
    }),
  60000,
)

test('history omits removed and untracked nested values while reporting obsolete fields by stable row identity', () => {
  const reviews = defineModel({
    name: 'reviews',
    publishing: true,
    localization: 'none',
    fields: {
      info: group({ fields: { label: text(), hidden: text({ trackChanges: false }) } }),
      rows: array({ fields: { title: text(), privateNote: text({ trackChanges: false }) } }),
    },
  })
  return customScenario([reviews], async ({ services: { api }, sql }) => {
    const model = 'reviews'
    const { id, rows } = await api.create({
      model,
      data: {
        info: { label: 'Public', hidden: 'Secret' },
        rows: [{ title: 'Title', privateNote: 'Secret' }],
      },
    })
    const [revision] = (await api.findRevisions({ model, id })).docs
    const key = { model, id, revisionId: revision.id }
    const expected = { info: { label: 'Public' }, rows: [{ id: rows[0].id, title: 'Title' }] }
    expect((await api.findRevision(key)).snapshot).toEqual(expected)
    // Simulate fields removed after this version was saved.
    await sql`UPDATE reviews_revisions SET snapshot=jsonb_set(jsonb_set(snapshot,'{rows,0,retired}','"old"'),'{info,legacy}','"old"') WHERE id=${revision.id}`
    const detail = await api.findRevision(key)
    expect(detail.snapshot).toEqual(expected)
    expect(detail.unavailablePaths.sort()).toEqual([
      'info.legacy',
      'rows[' + rows[0].id + '].retired',
    ])
    expect((await api.findById({ model, id })).rows[0].privateNote).toBe('Secret')
  })
}, 60000)

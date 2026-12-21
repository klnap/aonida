import { expect, test } from 'vite-plus/test'
import { Model, text, array, group } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'
const context = {
  actor: { type: 'user', id: 'reviewer' },
  authorization: { superAdmin: true, roles: [], permissions: [] },
}
const journals = Model.collection({
  name: 'journals',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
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
        (await api.findRevisions({ ...key, locale, context })).results[0].id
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
          await api.findRevisions({ ...key, pagination: { limit: 1, total: true }, includeSummaries: true }),
        )
        .toMatchObject({ pagination: { total: { items: 1, pages: 1 } }, results: [{ id: pl.revisionId }] })
      const translator = {
        actor: { type: 'user', id: 'translator' },
        authorization: { superAdmin: false, roles: [], permissions: [] },
      }
      expect(await api.findRevision({ ...en, context: translator })).toMatchObject({
        snapshot: { title: 'Restricted' },
      })
      await expect(api.findRevision({ ...pl, context: translator })).rejects.toMatchObject(denied)
      await expect(
        api.findRevisions({ ...key, locale: 'pl', context: translator }),
      ).rejects.toMatchObject(denied)
      await expect(
        api.restoreRevision({
          ...key,
          locale: 'en',
          revisionId: pl.revisionId,
          includeShared: true,
          expectedVersion: translated.version,
          context: translator,
        }),
      ).rejects.toMatchObject(denied)
      expect((await api.findById({ ...key, locale: 'en' })).version).toBe(translated.version)
      await api.setRevisionCheckpoint({
        ...key,
        revisionId: pl.revisionId,
        context,
        name: 'Polish label',
      })
      await expect(
        api.findRevision({ ...key, revisionId: pl.revisionId, context: translator }),
      ).rejects.toMatchObject(denied)
      expect(
        await api.findRevisions({
          pagination: { total: true },
          ...key,
          locale: 'en',
          includeSummaries: true,
          context: translator,
        }),
      ).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id: en.revisionId }] })
    }),
  60000,
)

test('history omits removed and untracked nested values while reporting obsolete fields by stable row identity', () => {
  const reviews = Model.collection({
    name: 'reviews',
    lifecycle: { drafts: true, revisions: true },
    localization: 'none',
    fields: {
      internalCode: text({ sensitive: true }),
      info: group({ fields: { label: text(), hidden: text({ trackChanges: false }) } }),
      rows: array({ fields: { title: text(), privateNote: text({ trackChanges: false }) } }),
    },
  })
  return customScenario([reviews], async ({ services: { api }, sql }) => {
    const model = 'reviews'
    const { id, rows } = await api.create({
      model,
      data: {
        internalCode: 'Customer reference',
        info: { label: 'Public', hidden: 'Secret' },
        rows: [{ title: 'Title', privateNote: 'Secret' }],
      },
    })
    const [revision] = (await api.findRevisions({ model, id })).results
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
    expect((await api.findById({ model, id })).internalCode).toBe('Customer reference')
    expect((await api.findById({ model, id })).rows[0].privateNote).toBe('Secret')
  })
}, 60000)

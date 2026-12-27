import { expect, test } from 'vite-plus/test'
import { Model, text, array, group, reference } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'
const context = {
  actor: { type: 'user', id: 'reviewer' },
  authorization: { superAdmin: true, roles: [], permissions: [] },
}
const journals = Model({
  name: 'journals',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: { series: text({ required: false }), title: text({ required: false, localized: true }), owner: text({ required: false, localized: true }) },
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
  const reviews = Model({
    name: 'reviews',
    lifecycle: { drafts: true, revisions: true },
    localization: 'none',
    schema: {
      internalCode: text({ required: false, sensitive: true }),
      info: group({ required: false, fields: { label: text({ required: false }), hidden: text({ required: false, trackChanges: false }) } }),
      rows: array({ required: false, fields: { title: text({ required: false }), privateNote: text({ required: false, trackChanges: false }) } }),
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

test('historical comparison requires current record access after permission changes', () => {
  let readable = true
  const model = 'brief'
  const brief = Model({ name: model, schema: { title: text({ required: false }) },
    lifecycle: { drafts: true, revisions: true }, access: { read: () => readable } })
  return customScenario([brief], async ({ services: { api }, login, request, anonymous, deliveries, password }) => {
    const email = 'historian@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Historian',
      permissions: ['documents:read', 'model.brief:read', 'field.brief.title:read', 'revisions:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Editorial', lastName: 'Staff' }, 201)
    const client = await login(email, true)
    const { id, version } = await api.create({ model, data: { title: 'Initial' } })
    await api.update({ model, id, expectedVersion: version, data: { title: 'Updated' } })
    const points = (await api.findRevisions({ model, id })).results.map(revision => 'revision:' + revision.id)
    const compare = () => client.getRevisionComparison(model, id, points[0], points[1])
    expect((await compare()).left.snapshot.title).toBe('Updated')
    readable = false
    await expect(compare()).rejects.toMatchObject({ status: 403 })
    await expect(api.findRevisions({ model, id })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.restoreRevision({ model, id, revisionId: points[1].slice(9), expectedVersion: version + 1, includeShared: true })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })
}, 30000)

test('a removed reference is omitted from both comparison snapshots and their change set', () => {
  const author = Model({ name: 'writer', localization: 'none', schema: { title: text({ required: false }) } })
  const post = Model({ name: 'bulletin', localization: 'none', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false }), writer: reference('writer', { required: false }) } })
  return customScenario([author, post], async ({ services: { api }, dashboard }) => {
    const client = await dashboard()
    const writer = await api.create({ model: 'writer', data: { title: 'Former author' } })
    const model = 'bulletin'
    const { id, version } = await api.create({ model, data: { title: 'First', writer: writer.id } })
    const point = 'revision:' + (await api.findRevisions({ model, id })).results[0].id
    await api.update({ model, id, expectedVersion: version, data: { title: 'Second', writer: null } })
    const compare = () => client.getRevisionComparison(model, id, point, 'draft')
    expect((await compare()).left.snapshot.writer).toBe(writer.id)
    await api.delete({ model: 'writer', id: writer.id, expectedVersion: writer.version })
    const result = await compare()
    expect(JSON.stringify(result)).not.toContain(writer.id)
    expect(result.left.snapshot).not.toHaveProperty('writer')
    expect(result.right.snapshot).not.toHaveProperty('writer')
    expect(result.diff.changedFields).toEqual(['title'])
  })
}, 30000)

test('editor compares safe group siblings in both directions without a target model grant', () => {
  const writer = Model({ name: 'writer', localization: 'none', schema: { title: text({ required: false }) } })
  const model = 'brief'
  const brief = Model({ name: model, localization: 'none', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false }), details: group({ required: false, fields: { label: text({ required: false }), supplier: reference('writer', { required: false }) } }),
      rows: array({ required: false, fields: { owner: reference('writer', { required: false }) } }) } })
  return customScenario([writer, brief], async ({ services: { api }, dashboard, login, request, anonymous, deliveries, password }) => {
    const email = 'reader@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Reader',
      permissions: ['documents:read', 'revisions:read', 'field.writer.title:read', 'model.brief:read',
        ...['title','details','details.label','details.supplier','rows','rows.owner'].map(path => 'field.brief.' + path + ':read')] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Editorial', lastName: 'Staff' }, 201)
    const client = await login(email, true)
    const target = await api.create({ model: 'writer', data: { title: 'Private writer' } })
    const { id, version } = await api.create({ model, data: { title: 'Example', details: { label: 'Before', supplier: target.id }, rows: [{ owner: target.id }] } })
    const point = 'revision:' + (await api.findRevisions({ model, id })).results[0].id
    await api.update({ model, id, expectedVersion: version, data: { details: { label: 'After', supplier: null }, rows: [] } })
    const compare = (left, right) => client.getRevisionComparison(model, id, left, right)
    expect((await (await dashboard()).getRevisionComparison(model, id, point, 'draft')).left.snapshot.details.supplier).toBe(target.id)
    for (const [left, right] of [[point, 'draft'], ['draft', point]]) {
      const result = await compare(left, right)
      expect(result.left.snapshot.details).toEqual({ label: left === point ? 'Before' : 'After' })
      expect(result.right.snapshot.details).toEqual({ label: right === point ? 'Before' : 'After' })
      expect(JSON.stringify(result)).not.toContain(target.id)
      expect(JSON.stringify(result)).not.toMatch(/supplier|rows|owner/)
    }
  })
}, 30000)

import { expect, test } from 'vite-plus/test'
import { fakeStorage } from '../src/testing/fakes.js'
import { scenario, customScenario } from './testing/management.mjs'
import { Model, text, group, array } from '../src/models/declarations.js'

const model = 'reports'
const reports = Model({
  name: model,
  localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    details: group({ required: false, fields: { title: text({ required: false }), notes: text({ required: false }) } }),
    rows: array({ required: false, fields: { amount: text({ required: false }), source: text({ required: false }) } }),
  },
})
const read = ['schema:read', 'documents:read', 'model.reports:read']
const paths = ['details', 'details.title', 'details.notes', 'rows', 'rows.amount', 'rows.source']
const fields = (paths, action) => paths.map((path) => 'field.reports.' + path + ':' + action)
const allRead = fields(paths, 'read')
const allWrite = fields(paths, 'write')
function exercise(name, work) {
  test(
    name,
    () =>
      customScenario(
        [reports],
        async ({ request, login, anonymous, deliveries, password, services: { api } }) => {
          const initial = {
            details: { title: 'Public', notes: 'Preserved' },
            rows: [{ amount: '13', source: 'Private' }],
          }
          const doc = await api.create({ model, data: initial })
          const collection = 'models/reports/documents'
          const path = collection + '/' + doc.id
          const { editor, grant } = await invite(
            { request, login, anonymous, deliveries, password },
            read,
            allRead,
          )
          const verify = async (expected) => {
            const list = await editor(collection)
            const { document } = await editor(path)
            expect(list.results[0].id).toBe(doc.id)
            expect(list.results[0].recordCapabilities).toEqual(document.recordCapabilities)
            expect(document.recordCapabilities).toMatchObject(expected)
            return document
          }
          const current = () => api.findById({ model, id: doc.id, stage: 'draft' })
          await work({ doc, grant, verify, current, initial, editor, path, api })
        },
      ),
    60000,
  )
}

exercise(
  'a scoped group edit stays available without exposing or replacing an ungranted sibling',
  async ({ doc, grant, verify, current, editor, path }) => {
    const visible = ['details', 'details.title']
    await grant([...fields(visible, 'read'), ...fields(visible, 'write'), 'model.reports:update'])
    const before = await verify({ update: true, delete: false, publish: false })
    expect(before.details).toEqual({ title: 'Public' })
    await editor(path, 'PATCH', {
      data: { details: { title: 'Updated' } },
      expectedVersion: doc.version,
    })
    expect(await current()).toMatchObject({
      details: { title: 'Updated', notes: 'Preserved' },
      version: doc.version + 1,
    })
  },
)

exercise(
  'global document write with one complete field is sufficient without a second model grant',
  async ({ doc, grant, verify, current, editor, path }) => {
    await grant([...allRead, ...allWrite, 'documents:write'])
    await verify({ update: true })
    await editor(path, 'PATCH', {
      data: { details: { title: 'New' } },
      expectedVersion: doc.version,
    })
    expect((await current()).details.title).toBe('New')
  },
)

exercise(
  'model grants alone do not permit trash changes and a rejected deletion retains the draft',
  async ({ api, doc, grant, verify, current, editor, path }) => {
    await grant([...allRead, ...allWrite, 'model.reports:delete', 'model.reports:update'])
    await verify({ delete: false, restore: false })
    const impactToken = (await api.previewImpact({ model, id: doc.id, operation: 'trash' })).token
    await editor(path + '/trash', 'POST', { expectedVersion: doc.version, impactToken }, 403)
    expect(await current()).toMatchObject(doc)
  },
)

exercise(
  'an incomplete row grant cannot authorize replacement or remove ungranted cells',
  async ({ doc, grant, verify, current, editor, path }) => {
    await grant([...allRead, ...fields(['rows', 'rows.amount'], 'write'), 'model.reports:update'])
    await verify({ update: false })
    await editor(path, 'PATCH', { expectedVersion: doc.version, data: { rows: [] } }, 403)
    expect(await current()).toMatchObject(doc)
  },
)

exercise(
  'withdrawal is independent from editing and publishing for a complete reader',
  async ({ doc, api, grant, verify, current, editor, path }) => {
    const published = await api.publish({ model, id: doc.id, expectedVersion: doc.version })
    await grant([...allRead, 'publication:unpublish', 'model.reports:unpublish'])
    await verify({ update: false, publish: false, unpublish: true })
    await editor(path + '/unpublish', 'POST', { expectedVersion: published.version })
    expect(await api.findById({ model, id: doc.id, stage: 'published' })).toBeNull()
    expect((await current()).details.title).toBe('Public')
  },
)

exercise(
  'trash restoration reflects grant changes on the same session and keeps the receipt usable after denial',
  async ({ api, doc, grant, verify, editor, path, current }) => {
    const permissions = [
      ...allRead,
      ...allWrite,
      'trash:read',
      'trash:write',
      'model.reports:delete',
      'model.reports:update',
    ]
    await grant(permissions)
    await verify({ delete: true, update: true })
    const token = async (operation) =>
      (await api.previewImpact({ model, id: doc.id, operation })).token
    await editor(path + '/trash', 'POST', {
      expectedVersion: doc.version,
      impactToken: await token('trash'),
    })
    const entry = async () => (await editor('trash?model=reports')).results[0]
    const original = await entry()
    expect(original.recordCapabilities).toEqual({
      update: false,
      delete: false,
      restore: true,
      publish: false,
      unpublish: false,
    })
    const confirmation = {
      impactToken: await token('restore'),
      trashedAt: original.trashedAt,
      expectedVersion: original.version,
    }
    for (const removed of [
      'trash:write',
      'model.reports:update',
      'field.reports.rows.source:write',
    ]) {
      await grant(permissions.filter((x) => x !== removed))
      expect((await entry()).recordCapabilities.restore).toBe(false)
      await editor(path + '/trash/restore', 'POST', confirmation, 403)
      expect(await entry()).toMatchObject({
        id: doc.id,
        version: original.version,
        trashedAt: original.trashedAt,
      })
    }
    await grant(permissions)
    await editor(path + '/trash/restore', 'POST', confirmation)
    expect(await current()).toMatchObject({ version: original.version + 1, details: doc.details })
  },
)

exercise(
  'publication requires both action grants and the full readable and writable document',
  async ({ doc, grant, verify, editor, path, api }) => {
    const permissions = [...allRead, ...allWrite, 'publication:publish', 'model.reports:publish']
    const publish = () => api.findById({ model, id: doc.id, stage: 'published' })
    for (const removed of [
      'publication:publish',
      'model.reports:publish',
      'field.reports.rows.source:write',
      'field.reports.details.notes:read',
    ]) {
      await grant(permissions.filter((x) => x !== removed))
      await verify({ publish: false })
      await editor(path + '/publish', 'POST', { expectedVersion: doc.version }, 403)
      expect(await publish()).toBeNull()
    }
    await grant(permissions)
    await verify({ publish: true })
    await editor(path + '/publish', 'POST', { expectedVersion: doc.version })
    expect(await publish()).toMatchObject({ details: doc.details })
  },
)

exercise(
  'revoking parent or leaf write access immediately disables edits in the current session',
  async ({ doc, grant, verify, current, editor, path }) => {
    for (const writable of [['details.title'], ['details'], []]) {
      await grant([...allRead, ...fields(writable, 'write'), 'documents:write'])
      await verify({ update: false })
      await editor(
        path,
        'PATCH',
        { data: { details: { title: 'Rejected' } }, expectedVersion: doc.version },
        403,
      )
      expect(await current()).toMatchObject(doc)
    }
  },
)

async function invite({ request, login, anonymous, deliveries, password }, base, initialRead) {
  let { role } = await request(
    'access/roles',
    'POST',
    { name: 'Writer', permissions: [...base, ...initialRead] },
    201,
  )
  const email = 'editor@example.test'
  await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
  await anonymous(
    '/api/invitations/accept',
    'POST',
    { token: deliveries[0].token, password, firstName: 'Desk', lastName: 'Staff' },
    201,
  )
  const editor = await login(email)
  const grant = async (permissions) => {
    const result = await request('access/roles/' + role.id, 'PUT', {
      name: role.name,
      expectedVersion: role.version,
      permissions: [...base, ...permissions],
    })
    role = result.role
  }

  return { editor, grant }
}
test('media metadata requires both media and model writes even with global document access', async () => {
  const asset = Model({
    name: 'asset',
    localization: 'none',
    upload: { mimeTypes: ['image/png'] },
    schema: { title: text({ required: false }) },
  })
  await scenario(
    async (context) => {
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      )
      const saved = await context.services.media.upload({
        model: 'asset',
        body: new Blob([bytes]).stream(),
        filename: 'source.png',
        data: { title: 'Original' },
      })
      const { editor, grant } = await invite(
        context,
        ['schema:read', 'media:read', 'model.asset:read', 'field.asset.title:read'],
        [],
      )
      const path = 'models/asset/documents/' + saved.document.id
      const current = async () => (await editor(path)).document
      const original = await current()
      const permissions = ['media:write', 'model.asset:update', 'field.asset.title:write']
      const write = (status) =>
        editor(
          'media/asset/' + saved.document.id + '/metadata',
          'PATCH',
          { expectedUpdatedAt: original.updatedAt, data: { title: 'Updated' } },
          status,
        )
      for (const removed of permissions) {
        await grant(['documents:write', ...permissions.filter((p) => p !== removed)])
        expect((await current()).recordCapabilities.update, removed).toBe(false)
        await write(403)
        expect(await current()).toMatchObject({ title: 'Original', updatedAt: original.updatedAt })
      }
      await grant(permissions)
      expect((await current()).recordCapabilities.update).toBe(true)
      await write(200)
      expect((await current()).title).toBe('Updated')
    },
    [],
    undefined,
    undefined,
    { storage: { default: fakeStorage().adapter } },
    { models: [asset] },
  )
}, 60000)

test('tag grants never imply resource reads, bulk access or content writes and revocation reaches an existing session', async () => {
  await scenario(async context => {
    const { editor,grant } = await invite(context, ['tags:read','tags:assignments-read'], ['tags:assign'])
    const { api } = context.services
    const doc = await api.create({ model,data:{ details:{title:'Private'} } })
    const other = await api.create({ model,data:{ details:{title:'Second'} } })
    const { tags:[tag] } = await context.request('tags','POST',{ action:'create',name:'Review',color:'#112233' })
    const assignment = { action:'assign',model,documentIds:[doc.id],ids:[tag.id] }
    await editor('tags','POST',assignment,403)
    await editor('tags','POST',{ ...assignment,action:'create' },400)
    await editor('tags','POST',{ action:'delete',id:tag.id },403)
    await grant([...read,...allRead,'tags:assign'])
    await editor('tags','POST',{ ...assignment,documentIds:[doc.id,other.id] },403)
    expect(await context.sql`SELECT * FROM public.aonida_tag_assignments`).toEqual([])
    const assigned = await editor('tags','POST',{ ...assignment, requestId:`${Date.now()}:${crypto.randomUUID()}` })
    expect(assigned.changed).toBe(1)
    expect(assigned.undo).toBeUndefined()
    await grant([...read,...allRead,'tags:assign','tags:remove','tags:bulk'])
    const tracked = await editor('tags','POST',{ ...assignment,documentIds:[doc.id,other.id],requestId:`${Date.now()}:${crypto.randomUUID()}` })
    const undo = { action:'undo',receipt:tracked.undo.receipt }
    await context.request('tags','POST',undo,409)
    await grant([...read,...allRead,'tags:remove'])
    await editor('tags','POST',undo,409)
    await grant([...read,...allRead])
    await editor('tags','POST',undo,409)
    expect(await context.sql`SELECT tag_id FROM public.aonida_tag_assignments`).toHaveLength(2)
    await editor('tags','POST',{ ...assignment,documentIds:[other.id] },403)
    await grant([])
    await editor('tags','POST',{ action:'assigned',model,documentIds:[doc.id] },403)
    expect(await context.sql`SELECT action FROM public.operation_logs WHERE action LIKE 'tags.%' ORDER BY created_at`).toEqual([
      { action:'tags.create' },{ action:'tags.assign' },{ action:'tags.assign' },
    ])
  }, [], undefined, undefined, undefined, { models:[reports], receiptScope:'tag-grants-test' })
},60000)

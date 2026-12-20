import { createAppHost } from '../src/application/instance.js'
import { aonidaRepositoryRoot, playgroundMigrations } from '../../../tooling/testing/postgres/support.js'
import { test, expect } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const disabled = action => ({ code: 'LIFECYCLE_ACTION_DISABLED', params: { action } })
const model = (name, actions, { single, ...options } = {}) => (single ? Model.singleton : Model.collection)({
  name, localization: 'none', fields: { title: text() },
  lifecycle: { drafts: true, revisions: true, actions }, ...options,
})
const data = { title: 'Initial' }

test('disabled mutations roll back the enclosing transaction and leave an independent publication available', async () => {
  let hooks = 0
  const hook = { model: 'proof', beforeUpdate() { hooks++ }, beforeDelete() { hooks++ } }
  await customScenario([model('proof', { update: false, delete: false, duplicate: false, unpublish: false, discardDraft: false, restore: false }),
    model('locked', { create: false, duplicate: true })], async ({ services: { api } }) => {
    const input = { model: 'proof', data }
    const { id, version } = await api.create(input)
    const key = { model: input.model, id, expectedVersion: version }
    await expect(api.transaction(async tx => {
      await tx.create(input)
      await tx.delete({ ...key, context: { actor: { type: 'system', id: 'maintenance' } } })
    })).rejects.toMatchObject(disabled('delete'))
    expect((await api.find({ pagination: { total: true }, model: input.model, stage: 'draft' })).pagination.total.items).toBe(1)
    await expect(api.update({ ...key, mode: 'autosave', data })).rejects.toMatchObject(disabled('update'))
    await expect(api.update({ model: input.model, id, atomic: true, data })).rejects.toMatchObject(disabled('update'))
    await expect(api.create({ ...input, duplicate: true })).rejects.toMatchObject(disabled('duplicate'))
    await expect(api.create({ ...input, model: 'locked', duplicate: true })).rejects.toMatchObject(disabled('create'))
    await expect(api.restoreRevision({ ...key, revisionId: 'unused' })).rejects.toMatchObject(disabled('restore'))
    await expect(api.discardDraft(key)).rejects.toMatchObject(disabled('discardDraft'))
    expect(hooks).toBe(0)
    const published = await api.publish(key)
    expect(published.version).toBe(version + 1)
    await expect(api.unpublish({ ...key, expectedVersion: published.version })).rejects.toMatchObject(disabled('unpublish'))
    expect(await api.findById({ ...key, stage: 'published' })).toMatchObject(data)
  }, [{ name: 'observer', hooks: [hook] }])
}, 30000)

test('singleton upserts check the selected branch and locale changes cannot bypass update', async () => {
  await customScenario([model('emptysettings', { create: false }, { single: true }),
    model('settings', { update: false }, { single: true }), model('translations', { update: false }, { localization: 'document' })],
  async ({ services: { api } }) => {
    await expect(api.update({ model: 'emptysettings', data })).rejects.toMatchObject(disabled('create'))
    expect(await api.get({ model: 'emptysettings', stage: 'draft' })).toBeNull()
    const singleton = await api.update({ model: 'settings', data })
    await expect(api.update({ model: 'settings', data, expectedVersion: singleton.version })).rejects.toMatchObject(disabled('update'))
    const { id, version } = await api.create({ model: 'translations', data, locale: 'en' })
    const key = { model: 'translations', id, expectedVersion: version }
    await expect(api.createLocale({ ...key, locale: 'pl', data })).rejects.toMatchObject(disabled('update'))
    await expect(api.deleteLocale({ ...key, locale: 'en' })).rejects.toMatchObject(disabled('update'))
  })
}, 30000)

test('Management, stale Dashboard clients, leases, bulk previews and schedules enforce the compiled model', async () => {
  const name = 'protectedposts'
  const actions = { update: false, delete: false, publish: false, duplicate: false }
  await customScenario([model(name, actions, { localization: 'document' })],
    async ({ request, dashboard, anonymous, services: { api, publicationSchedules }, owner, sql }) => {
      const client = await dashboard()
      const { id, version } = await api.create({ model: name, data, locale: 'en' })
      const key = { locale: 'en', expectedVersion: version }
      const path = 'models/' + name + '/documents/' + id
      const input = { ...key, scope: 'localized', data: { title: 'Forbidden' } }
      const metadata = (await client.getBootstrap()).models.find(item => item.id === name)
      expect(metadata.lifecycle.actions).toMatchObject(actions)
      expect((await request('models/' + name)).model.lifecycle.actions).toMatchObject(actions)
      expect((await request(path, 'PATCH', input, 400)).error).toMatchObject(disabled('update'))
      expect((await anonymous(path, 'PATCH', input, 'raw')).status).toBe(401)
      const { secret } = await client.createCredential({ name: 'Author', kind: 'secret', permissions: ['documents:read', 'documents:write'],
        models: [name], locales: ['en'], expiresInDays: 1, fieldGrants: [{ model: name, fields: [{ path: 'title', read: true, write: true }] }] })
      expect((await anonymous(path, 'PATCH', input, 400, { 'x-api-key': secret })).error.code).toBe('LIFECYCLE_ACTION_DISABLED')
      await expect(client.updateDocument(name, id, input)).rejects.toMatchObject({ code: 'LIFECYCLE_ACTION_DISABLED' })
      await expect(client.createDocument(name, { locale: 'en', data, duplicate: true })).rejects.toMatchObject({ code: 'LIFECYCLE_ACTION_DISABLED' })
      await expect(client.coordinateDocument(name, id, { action: 'acquire', paths: [['title']], locale: 'en', clientId: crypto.randomUUID() }))
        .rejects.toMatchObject({ code: 'LIFECYCLE_ACTION_DISABLED' })
      expect((await request('models/' + name + '/collection-changes/preview', 'POST', { ids: [id], change: { kind: 'trash' } }, 400)).error.code)
        .toBe('LIFECYCLE_ACTION_DISABLED')
      await expect(publicationSchedules.create({ model: name, documentId: id, action: 'publish', locales: ['en'],
        expectedVersion: version, timeZone: 'UTC', startsAt: new Date(Date.now() + 600000).toISOString() }, owner.id))
        .rejects.toMatchObject(disabled('publish'))
      expect(await sql`SELECT path FROM aonida_content.field_leases WHERE document_id=${id}`).toEqual([])
      expect(await api.findById({ model: name, id, locale: 'en', stage: 'draft' })).toMatchObject({ ...data, version })
    })
}, 30000)

test('a worker starting with new configuration fails an old schedule without publishing the draft', async () => {
  const name = 'scheduledposts'
  await customScenario([model(name, {})], async ({ url, services, sql, owner }) => {
    const { id, version } = await services.api.create({ model: name, data })
    const { token } = await services.api.previewImpact({ model: name, id, operation: 'publish', includeShared: false })
    const pending = await services.publicationSchedules.create({ model: name, documentId: id, expectedVersion: version,
      action: 'publish', locales: [], timeZone: 'UTC', startsAt: new Date(Date.now() + 600000).toISOString(),
      includeShared: false, impactTokens: [{ token }] }, owner.id)
    const release = await services.contentReleases.create({ name: 'Pending', entries: [{
      model: name, documentId: id, operation: 'publish', locales: [], expectedVersion: version, includeShared: true,
    }] }, owner.id)
    const queued = await services.contentReleases.schedule(release.id, release.version, new Date(Date.now() + 600000), 'UTC', owner.id)
    const next = await createAppHost({ models: [model(name, { publish: false, delete: false })],
      database: { url, migrations: playgroundMigrations },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
    }, { root: aonidaRepositoryRoot, production: false })
    try {
      await sql`UPDATE aonida_publication.cms_publication_schedule SET starts_at=now()-interval '1 minute' WHERE id=${pending.id}::uuid`
      await sql`UPDATE aonida_jobs.cms_job_execution SET scheduled_at=now()-interval '1 minute' WHERE id=${pending.startExecutionId}::uuid`
      expect(await next.services.contentReleases.cancel(queued.id, queued.version, owner.id)).toMatchObject({ status: 'cancelled' })
      await next.services.jobs.processBatch({ limit: 10 })
      expect(await next.services.publicationSchedules.get(pending.id)).toMatchObject({
        status: 'failed', failure: { code: 'LIFECYCLE_ACTION_DISABLED' },
      })
      expect(await next.services.api.findById({ model: name, id, stage: 'published' })).toBeNull()
      await expect(next.services.api.delete({ model: name, id, expectedVersion: version })).rejects.toMatchObject(disabled('delete'))
      expect(await next.services.api.findById({ model: name, id, stage: 'draft' })).toMatchObject({ ...data, version })
    } finally { await next.close() }
  })
}, 30000)

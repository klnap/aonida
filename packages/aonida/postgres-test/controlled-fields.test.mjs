import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { Operation } from '../src/application/instance.js'
import { Model, text, group, array } from '../src/models/declarations.js'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { customScenario } from './testing/management.mjs'

test('effective mutation protection includes draft replacement, publication, singleton, hooks, translation and transfer', async () => {
  const model = 'approval'
  const access = { write: { operations: ['review.approve'] } }
  const state = text({ access, defaultValue: 'pending' })
  const lifecycle = { drafts: true, revisions: true }
  const item = Model({ name: model, localization: 'none', lifecycle, schema: {
    title: text({ required: false }), state, detail: group({ required: false, access, fields: { reason: text({ required: false }) } }),
    lines: array({ required: false, access, fields: { reason: text({ required: false }) } }),
  } })
  const single = Model({ singleton: true, name: 'policy', localization: 'none', schema: { state, title: text({ required: false }) } })
  const translated = Model({ name: 'localized', localization: 'document', schema: { state, title: text({ required: false }) } })
  const approve = Operation.mutation({ name: 'review.approve', access: { permission: 'human' }, management: true,
    input: z.object({ id: z.string(), version: z.number() }), output: z.object({ version: z.number() }),
    run: ({ ctx, input }) => ctx.documents.update({ model, id: input.id, expectedVersion: input.version, data: { state: 'approved' } }),
  })
  const hook = { model, beforeUpdate({ data }) { if (data.title === 'hook') return { ...data, state: 'approved' } } }
  await customScenario([item, single, translated], async ({ request, dashboard, services: { api } }) => {
    const client = await dashboard()
    const denied = { code: 'RECORD_ACCESS_DENIED' }
    const data = { state: 'approved' }
    for (const duplicate of [true, false]) await expect(api.create({ model, data, duplicate })).rejects.toMatchObject(denied)
    const created = await api.create({ model, data: { title: 'Review' } })
    const key = { model, id: created.id }
    expect(created.state).toBe('pending')
    const unchanged = await api.update({ ...key, data: { state: 'pending' }, expectedVersion: created.version })
    const expectedVersion = unchanged.version
    for (const patch of [data, { state: null }, { title: 'hook' }, { detail: { reason: 'replacement' } }, { lines: [{ reason: 'replacement' }] }]) {
      await expect(api.update({ ...key, expectedVersion, data: patch })).rejects.toMatchObject(denied)
    }
    await expect(api.update({ ...key, expectedVersion, mode: 'autosave', data })).rejects.toMatchObject(denied)
    await expect(client.updateDocument(model, key.id, { data, expectedVersion })).rejects.toMatchObject(denied)
    await request('models/approval/collection-changes/preview', 'POST',
      { ids: [key.id], change: { kind: 'set', field: 'state', value: 'approved' } }, 400)
    await expect(api.update({ model: 'policy', data })).rejects.toMatchObject(denied)
    const singleton = await api.update({ model: 'policy', data: { title: 'Policy' } })
    await request('models/policy/singleton', 'PUT', { expectedVersion: singleton.version, data }, 403)
    expect(await api.get({ model: 'policy' })).toMatchObject({ state: 'pending' })
    const local = await api.create({ model: 'localized', locale: 'en', data: { title: 'English' } })
    const translation = { model: 'localized', id: local.id, locale: 'pl', expectedVersion: local.version }
    await expect(api.createLocale({ ...translation, data })).rejects.toMatchObject(denied)
    expect(await api.createLocale({ ...translation, data: { title: 'Polish' } })).toMatchObject({ state: 'pending' })
    const published = await api.publish({ ...key, expectedVersion })
    const original = (await api.findRevisions(key)).results.at(-1)
    const approved = await client.execute(approve.name, { id: key.id, version: published.version })
    const next = { ...key, expectedVersion: approved.version }
    await expect(api.restoreRevision({ ...next, revisionId: original.id })).rejects.toMatchObject(denied)
    await expect(api.discardDraft(next)).rejects.toMatchObject(denied)
    expect(await api.findById({ ...key, stage: 'published' })).toMatchObject({ state: 'pending' })
    const selection = { scope: 'selected', ids: [key.id], format: 'json' }
    const archive = JSON.parse(await (await client.exportContentTransfer(model, selection)).blob.text())
    delete archive.documents[0].id
    archive.documents[0].data.state = 'approved'
    const file = new File([JSON.stringify(archive)], 'import.json', { type: 'application/json' })
    const result = await client.importContentTransfer(model, file, { mode: 'create' })
    expect(result.created).toBe(0)
    expect((await api.find({ model })).results).toHaveLength(1)
    expect(await api.publish(next)).toMatchObject({ state: 'approved' })
  }, [{ name: 'review', operations: [approve], hooks: [hook] }, importExportModule])
}, 45000)

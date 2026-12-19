import { test, expect } from 'vite-plus/test'
import { defineModel, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const disabled = action => ({ code: 'LIFECYCLE_ACTION_DISABLED', params: { action } })
const model = (name, actions, options = {}) => defineModel({
  name, localization: 'none', fields: { title: text() },
  lifecycle: { drafts: true, revisions: true, actions }, ...options,
})
const data = { title: 'Initial' }

test('disabled mutations roll back the enclosing transaction and leave an independent publication available', async () => {
  await customScenario([model('proof', { update: false, delete: false, duplicate: false, unpublish: false, discardDraft: false, restore: false }),
    model('locked', { create: false, duplicate: true })], async ({ services: { api } }) => {
    const input = { model: 'proof', data }
    const { id, version } = await api.create(input)
    const key = { model: input.model, id, expectedVersion: version }
    await expect(api.transaction(async tx => {
      await tx.create(input)
      await tx.delete({ ...key, context: { actor: { type: 'system', id: 'maintenance' } } })
    })).rejects.toMatchObject(disabled('delete'))
    expect((await api.find({ model: input.model, stage: 'draft' })).totalDocs).toBe(1)
    await expect(api.update({ ...key, mode: 'autosave', data })).rejects.toMatchObject(disabled('update'))
    await expect(api.update({ model: input.model, id, atomic: true, data })).rejects.toMatchObject(disabled('update'))
    await expect(api.create({ ...input, duplicate: true })).rejects.toMatchObject(disabled('duplicate'))
    await expect(api.create({ ...input, model: 'locked', duplicate: true })).rejects.toMatchObject(disabled('create'))
    await expect(api.restoreRevision({ ...key, revisionId: 'unused' })).rejects.toMatchObject(disabled('restore'))
    await expect(api.discardDraft(key)).rejects.toMatchObject(disabled('discardDraft'))
    const published = await api.publish(key)
    expect(published.version).toBe(version + 1)
    await expect(api.unpublish({ ...key, expectedVersion: published.version })).rejects.toMatchObject(disabled('unpublish'))
    expect(await api.findById({ ...key, stage: 'published' })).toMatchObject(data)
  })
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

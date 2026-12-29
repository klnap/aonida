import { expect, test } from 'vite-plus/test'
import { editorialStore } from '../../packages/modules/editorial/postgres/definitions.js'
import { editorialModule } from '../../packages/aonida/src/index.js'
import { migrateRegisteredOwners } from '../../packages/aonida/src/database/postgres/registered-owners.js'
import { migrate, postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { compileAppSchema, createAppServices } from '../../packages/aonida/src/application/app-services.js'
import Categories from '../../apps/playground/models/categories.js'
import { withDatabase, playgroundMigrations as folder } from '../../tooling/testing/postgres/support.js'

const draft = {
  id: 'release', name: 'Release', expectedVersion: 1, modelIds: ['articles', 'pages'], languageReview: 'joint',
  steps: ['copy', 'legal'].map(id => ({
    id, name: id, reviewers: [{ type: 'role', id: 'editors' }], approvalThreshold: 1,
    editPolicy: 'no-edit', authorMayApprove: false, returnTo: 'draft', rejectionReason: 'required',
    tasks: { enabled: true, notifications: false },
  })),
}
const connect = (url, modules = [editorialModule]) => postgres({ url }).initialize(compileAppSchema({ models: [], modules }))

test('editorial owner preserves the active snapshot across restart, stale edits and binding conflicts', () =>
  withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const baseline = await connect(url, [])
    try { expect(editorialStore(baseline)).toBeUndefined() } finally { await baseline.close() }
    const schema = compileAppSchema({ models: [], modules: [editorialModule] })
    expect(() => compileAppSchema({ models: [], modules: [{ ...editorialModule, postgresStore: () => {} }] }))
      .toThrow('Unknown declaration property')
    const disabled = compileAppSchema({ models: [], modules: [{ ...editorialModule, enabled: false }] })
    expect(disabled.owners).toBeUndefined()
    expect(await migrateRegisteredOwners(schema, { url, folder })).toHaveLength(1)
    expect(await migrateRegisteredOwners(schema, { url, folder })).toEqual([])
    let database = await connect(url)
    try {
      expect(database).not.toHaveProperty('moduleStores')
      await database.transaction(async tx => {
        expect(tx).not.toHaveProperty('moduleStores')
        expect(tx).not.toHaveProperty('editorial')
        expect(editorialStore(tx)).toBeDefined()
        await tx.savepoint(async nested => {
          expect(editorialStore(nested)).toBeDefined()
          expect(editorialStore(nested)).not.toBe(editorialStore(tx))
        })
      })
      const first = editorialStore(database)
      await first.write({ action: 'create', draft }, 'admin')
      const activation = { action: 'activate', id: draft.id, expectedVersion: 1 }
      const race = await Promise.all([first.write(activation, 'admin'), database.transaction(tx => editorialStore(tx).write(activation, 'other'))])
      expect(race.filter(Boolean)).toHaveLength(1)
      const active = race.find(Boolean).active
      expect(active.draft).toEqual({ ...draft, expectedVersion: 2 })
      expect(await first.write({ action: 'save', draft }, 'other')).toBeNull()
      const edit = { ...draft, name: 'Changed', expectedVersion: 2, steps: [...draft.steps].reverse() }
      const edits = await Promise.all(['admin', 'other'].map(actor => first.write({ action: 'save', draft: edit }, actor)))
      expect(edits.filter(Boolean)).toHaveLength(1)
      await database.close()
      database = await connect(url)
      const store = editorialStore(database)
      const after = await store.read(draft.id)
      expect(after.current.draft).toEqual({ ...edit, expectedVersion: 3 })
      expect(after.active).toEqual(active)
      expect(await store.list()).toEqual([{ id: draft.id, name: 'Changed', version: 3, activeVersion: 2, archived: false }])
      expect(await store.list(draft.id)).toEqual([])
      for (const model of draft.modelIds) expect(await store.forModel(model)).toEqual(active)
      expect(await store.forModel('other')).toBeNull()
      const clone = await store.write({ action: 'clone', id: draft.id, expectedVersion: 3, newId: 'copy', name: 'Copy' }, 'other')
      expect(clone).toMatchObject({ active: null, current: { actor: 'other', draft: { id: 'copy', modelIds: [] } } })
      await store.write({ action: 'save', draft: { ...clone.current.draft, modelIds: ['about', 'pages'] } }, 'other')
      expect(await store.write({ action: 'activate', id: 'copy', expectedVersion: 2 }, 'other')).toBeNull()
      expect(await store.forModel('about')).toBeNull()
      expect(await store.version('copy', 3)).toBeNull()
      expect(await sql`SELECT model_id FROM editorial_binding ORDER BY model_id`).toEqual([{ model_id: 'articles' }, { model_id: 'pages' }])
      expect(await store.write({ action: 'archive', id: draft.id, expectedVersion: 3 }, 'admin')).toMatchObject({ archived: true, active: null })
      expect(await store.forModel('pages')).toBeNull()
      expect(await store.version(draft.id, 2)).toEqual(active)
    } finally { await database.close() }
  }), 30000)

test('registering Editorial preserves published content and leaves an unbound model publishable', () =>
  withDatabase(async url => {
    await migrate({ url, folder })
    const config = { models: [Categories], database: postgres({ url, migrations: { folder } }) }
    const original = await createAppServices(config)
    const model = 'categories', locale = 'en'
    let published
    try {
      await original.project.initialize({ projectName: 'Editorial', locale: { code: locale } })
      const item = await original.api.create({ model, locale, data: { identifier: 'press', name: 'Press', slug: 'press' } })
      published = await original.api.publish({ model, locale, id: item.id, expectedVersion: item.version, includeShared: true })
    } finally { await original.close() }
    const upgraded = { ...config, modules: [editorialModule] }
    await migrateRegisteredOwners(compileAppSchema(upgraded), { url, folder })
    const app = await createAppServices(upgraded)
    try {
      const key = { model, locale, id: published.id }
      expect(await app.api.findById({ ...key, stage: 'published' })).toMatchObject({ name: 'Press', id: published.id })
      const edited = await app.api.update({ ...key, data: { name: 'News' }, expectedVersion: published.version })
      await app.api.publish({ ...key, expectedVersion: edited.version, includeShared: true })
      expect(await app.api.findById({ ...key, stage: 'published' })).toMatchObject({ name: 'News' })
    } finally { await app.close() }
  }), 30000)

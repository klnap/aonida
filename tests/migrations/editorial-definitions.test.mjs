import { expect, test } from 'vite-plus/test'
import { editorialStore } from '../../packages/modules/editorial/postgres/definitions.js'
import { authorizeModuleAccess, editorialModule, reviewsModule, PermissionRegistry, Workflow } from '../../packages/aonida/src/index.js'
import { migrateRegisteredOwners, moduleOwner } from '../../packages/aonida/src/database/postgres/registered-owners.js'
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
const connect = (url, modules = [reviewsModule]) => postgres({ url }).initialize(compileAppSchema({ models: [], modules }))

test('omitting Reviews registers no migration owner or review permissions', () => {
  const schema = compileAppSchema({ models: [] })
  expect(schema.owners).toBeUndefined()
  expect(schema.retainedOwners).toBeUndefined()
  const permissions = new PermissionRegistry()
  for (const action of ['administer', 'participate']) {
    expect(permissions.has(`editorial:${action}`)).toBe(false)
    expect(permissions.has(`reviews:${action}`)).toBe(false)
  }
})

test('Reviews keeps one migration history and both issued permission identifiers', () => {
  expect(reviewsModule.name).toBe('reviews')
  expect(editorialModule).toBe(reviewsModule)
  const schema = compileAppSchema({ models: [], modules: [reviewsModule] })
  expect(schema.owners?.map(entry => entry.owner)).toEqual(['module:editorial'])
  expect(moduleOwner(schema, 'reviews')).toBe('module:editorial')
  expect(moduleOwner(schema, 'editorial')).toBe('module:editorial')
  const disabled = { ...reviewsModule, enabled: false }
  expect(new PermissionRegistry([disabled]).has('editorial:administer')).toBe(false)
  expect(compileAppSchema({ models: [], modules: [disabled] }).retainedOwners?.map(entry => entry.owner))
    .toEqual(['module:editorial'])
  const copied = { ...reviewsModule, migrations: new URL(reviewsModule.migrations) }
  expect(() => compileAppSchema({ models: [], modules: [copied] })).toThrow(/original "reviews" module descriptor/)
  const permissions = new PermissionRegistry([reviewsModule])
  for (const action of ['administer', 'participate']) {
    expect(permissions.ownerOf(`editorial:${action}`)).toBe('reviews')
    expect(permissions.has(`reviews:${action}`)).toBe(false)
    const actor = { type: 'user', superAdmin: false, permissions: [`editorial:${action}`] }
    for (const requested of ['administer', 'participate']) {
      const rule = { permission: `editorial:${requested}` }
      expect(authorizeModuleAccess(actor, permissions, 'reviews', rule, {}).allowed).toBe(action === requested)
    }
  }
  for (const other of [editorialModule, { name: 'editorial' }])
    expect(() => compileAppSchema({ models: [], modules: [reviewsModule, other] })).toThrow(/registered|conflict/)
  const custom = { name: 'reviews', permissions: { administer: 'Manage custom reviews' } }
  for (const modules of [[custom, reviewsModule], [reviewsModule, custom]]) {
    expect(() => compileAppSchema({ models: [], modules })).toThrow(expect.objectContaining({
      code: 'DUPLICATE_MODULE',
      message: expect.stringMatching(/"reviews".*rename the custom module and update references to it/i),
    }))
  }
  expect(new PermissionRegistry([custom]).has('editorial:administer')).toBe(false)
  expect(moduleOwner(compileAppSchema({ models: [], modules: [custom] }), 'reviews')).toBe('module:reviews')
  const directory = new URL('file:///custom/reviews/')
  Object.defineProperty(directory, Symbol.for('aonida.module.identity.v1'), {
    value: { name: 'reviews', persistedName: 'editorial', directory: directory.href },
  })
  expect(new PermissionRegistry([{ ...custom, migrations: directory }]).has('editorial:administer')).toBe(false)
})

test('Reviews reopens the editorial ledger without rewriting grants, bindings or history', () =>
  withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const legacy = {
      ...compileAppSchema({ models: [], modules: [] }),
      owners: [{ owner: 'module:editorial', directory: reviewsModule.migrations.href }],
    }
    expect(await migrateRegisteredOwners(legacy, { url, folder })).toHaveLength(1)
    await sql`INSERT INTO cms_roles (id, name, permissions) VALUES
      ('review-admin', 'Review administrator', '["editorial:administer"]'),
      ('review-participant', 'Review participant', '["editorial:participate"]')`
    const initial = await connect(url, [editorialModule])
    try {
      const store = editorialStore(initial)
      await store.write({ action: 'create', draft }, 'admin')
      await store.write({ action: 'activate', id: draft.id, expectedVersion: 1 }, 'publisher')
      await store.write({ action: 'clone', id: draft.id, expectedVersion: 2, newId: 'old', name: 'Old' }, 'admin')
      await store.write({ action: 'archive', id: 'old', expectedVersion: 1 }, 'admin')
    } finally { await initial.close() }
    const snapshot = async () => ({
      definitions: await sql`SELECT * FROM editorial_definition ORDER BY id`,
      history: await sql`SELECT * FROM editorial_change ORDER BY definition_id, version`,
      bindings: await sql`SELECT * FROM editorial_binding ORDER BY model_id`,
      roles: await sql`SELECT * FROM cms_roles WHERE id IN ('review-admin', 'review-participant') ORDER BY id`,
    })
    const before = await snapshot()
    expect(before.history).toHaveLength(4)
    expect(before.bindings).toHaveLength(2)
    expect(before.roles).toHaveLength(2)
    for (let restart = 0; restart < 2; restart++) {
      const schema = compileAppSchema({ models: [], modules: [reviewsModule] })
      expect(await migrateRegisteredOwners(schema, { url, folder })).toEqual([])
      const database = await connect(url)
      try {
        const store = editorialStore(database)
        expect(await store.read('old')).toMatchObject({ archived: true, active: null })
        expect(await store.forModel('pages')).toEqual(await store.version(draft.id, 2))
        const after = await snapshot()
        expect(after).toEqual(before)
        const registry = new PermissionRegistry([reviewsModule])
        for (const role of after.roles) {
          const actor = { type: 'user', superAdmin: false, permissions: role.permissions }
          for (const permission of ['editorial:administer', 'editorial:participate']) {
            const allowed = authorizeModuleAccess(actor, registry, 'reviews', { permission }, {}).allowed
            expect(allowed).toBe(permission === (role.id === 'review-admin' ? 'editorial:administer' : 'editorial:participate'))
          }
        }
      } finally { await database.close() }
    }
  }), 30000)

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

test('registering Reviews preserves published content and leaves an unbound model publishable', () =>
  withDatabase(async url => {
    await migrate({ url, folder })
    const config = { models: [Categories], database: postgres({ url, migrations: { folder } }) }
    const original = await createAppServices(config)
    const model = 'categories', locale = 'en'
    let published
    try {
      expect(original.permissions.has('editorial:administer')).toBe(false)
      expect(original.permissions.has('editorial:participate')).toBe(false)
      await original.project.initialize({ projectName: 'Editorial', locale: { code: locale } })
      const item = await original.api.create({ model, locale, data: { identifier: 'press', name: 'Press', slug: 'press' } })
      published = await original.api.publish({ model, locale, id: item.id, expectedVersion: item.version, includeShared: true })
    } finally { await original.close() }
    const workflow = Workflow({
      name: 'catalog.sync', version: 1, input: { parse: String }, access: { permission: 'documents:read' },
      async run({ input }) { return input },
    })
    const upgraded = { ...config, modules: [reviewsModule, { name: 'catalog', workflows: [workflow] }] }
    await migrateRegisteredOwners(compileAppSchema(upgraded), { url, folder })
    const app = await createAppServices(upgraded)
    try {
      expect((await app.diagnostics()).checks).toContainEqual(expect.objectContaining({
        capability: 'workflows', status: 'healthy',
      }))
      expect(app.permissions.ownerOf('editorial:administer')).toBe('reviews')
      expect(app.permissions.ownerOf('editorial:participate')).toBe('reviews')
      const key = { model, locale, id: published.id }
      expect(await app.api.findById({ ...key, stage: 'published' })).toMatchObject({ name: 'Press', id: published.id })
      const edited = await app.api.update({ ...key, data: { name: 'News' }, expectedVersion: published.version })
      await app.api.publish({ ...key, expectedVersion: edited.version, includeShared: true })
      expect(await app.api.findById({ ...key, stage: 'published' })).toMatchObject({ name: 'News' })
    } finally { await app.close() }
  }), 30000)

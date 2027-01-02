import { Model, text, media as mediaField } from '../../packages/aonida/src/models/declarations.js'
import { fakeStorage } from '../../packages/aonida/src/testing/fakes.js'
import { diffSchema } from '../../packages/aonida/src/database/postgres/migrations.js'
import { expect, test } from 'vite-plus/test'
import { normalizePagination } from 'aonida/internal'
import { Client } from 'pg'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { login } from '../../packages/aonida/postgres-test/testing/workflows.js'
import { editorialStore } from '../../packages/modules/editorial/postgres/definitions.js'
import { validateEditorialDraft } from '../../packages/modules/editorial/validation.js'
import { config as playground } from '../../apps/playground/config.js'
import { authorizeModuleAccess, editorialModule, editorialWorkflowsModule, reviewsModule, PermissionRegistry, Workflow } from '../../packages/aonida/src/index.js'
import { migrateRegisteredOwners, moduleOwner } from '../../packages/aonida/src/database/postgres/registered-owners.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { migrate, postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { compileAppSchema, createAppServices } from '../../packages/aonida/src/application/app-services.js'
import Categories from '../../apps/playground/models/categories.js'
import { withDatabase, playgroundMigrations as folder } from '../../tooling/testing/postgres/support.js'

const draft = {
  id: 'release', name: 'Release', expectedVersion: 1, modelIds: ['articles', 'products'], languageReview: 'joint',
  steps: ['copy', 'legal'].map(id => ({
    id, name: id, reviewers: [{ type: 'role', id: 'editors' }], approvalThreshold: 1,
    editPolicy: 'no-edit', authorMayApprove: false, returnTo: 'draft', rejectionReason: 'required',
    tasks: { enabled: true, notifications: false },
  })),
}
const connect = (url, modules = [reviewsModule]) => postgres({ url }).initialize(compileAppSchema({ models: [], modules }))

test('omitting editorial-workflows registers no migration owner or review permissions', () => {
  const schema = compileAppSchema({ models: [] })
  expect(schema.owners).toBeUndefined()
  expect(schema.retainedOwners).toBeUndefined()
  const permissions = new PermissionRegistry()
  for (const action of ['administer', 'participate']) {
    expect(permissions.has(`editorial:${action}`)).toBe(false)
    expect(permissions.has(`reviews:${action}`)).toBe(false)
  }
})

test('editorial-workflows keeps one migration history and both issued permission identifiers', () => {
  expect(editorialWorkflowsModule).toBe(reviewsModule)
  expect(editorialWorkflowsModule.name).toBe('reviews')
  expect(editorialWorkflowsModule.title).toBe('editorial-workflows')
  expect(editorialModule).toBe(reviewsModule)
  const schema = compileAppSchema({ models: [], modules: [reviewsModule] })
  expect(schema.owners?.map(entry => entry.owner)).toEqual(['module:editorial'])
  expect(moduleOwner(schema, 'reviews')).toBe('module:editorial')
  expect(moduleOwner(schema, 'editorial')).toBe('module:editorial')
  const disabled = { ...reviewsModule, enabled: false }
  expect(new PermissionRegistry([disabled]).has('editorial:administer')).toBe(false)
  expect(compileAppSchema({ models: [], modules: [disabled] }).retainedOwners?.map(entry => entry.owner))
    .toEqual(['module:editorial'])
  expect(reviewsModule.operations.find(op => op.name === 'reviews.activate')).toMatchObject({
    access: { permission: 'editorial:administer', humanOnly: true },
  })
  // Isolate descriptor identity from the operations' permission checks.
  const copied = { ...reviewsModule, operations: [], migrations: new URL(reviewsModule.migrations) }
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

test('editorial-workflows reopens the editorial ledger without rewriting grants, bindings or history', () =>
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
        expect(await store.forModel('products')).toEqual(await store.version(draft.id, 2))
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
    const schema = compileAppSchema({ ...playground, modules: [...playground.modules, reviewsModule] })
    const validate = async value => {
      expect(await validateEditorialDraft(value, {
        models: new Map(schema.models.map(model => [model.id, model])),
        resolveReviewerPool: selector => selector.type === 'role' && selector.id === 'editors'
          ? { principalKeys: ['user:editor'] } : undefined,
      })).toEqual([])
    }
    expect(() => compileAppSchema({ models: [], modules: [{ ...editorialModule, postgresStore: () => {} }] }))
      .toThrow('Unknown declaration property')
    const disabled = compileAppSchema({ models: [], modules: [{ ...editorialModule, enabled: false }] })
    expect(disabled.owners).toBeUndefined()
    await migrateRegisteredOwners(compileAppSchema(playground), { url, folder })
    expect(await migrateRegisteredOwners(schema, { url, folder })).toHaveLength(1)
    expect(await migrateRegisteredOwners(schema, { url, folder })).toEqual([])
    let database = await postgres({ url }).initialize(schema)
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
      await validate(draft)
      await first.write({ action: 'create', draft }, 'admin')
      // Activation is private to this disposable store test. It bypasses public command authorization.
      const activation = { action: 'activate', id: draft.id, expectedVersion: 1 }
      const race = await Promise.all([first.write(activation, 'admin'), database.transaction(tx => editorialStore(tx).write(activation, 'other'))])
      expect(race.filter(Boolean)).toHaveLength(1)
      const active = race.find(Boolean).active
      expect(active.draft).toEqual({ ...draft, expectedVersion: 2 })
      // Validation can race with another activation. A last binding conflict must roll back
      // the new definition version and activation history as well as leave existing bindings intact.
      const competing = { ...draft, id: 'competing', name: 'Competing', modelIds: ['products'] }
      await first.write({ action: 'create', draft: competing }, 'admin')
      const beforeConflict = {
        definitions: await sql`SELECT * FROM editorial_definition ORDER BY id`,
        history: await sql`SELECT * FROM editorial_change ORDER BY definition_id, version`,
        bindings: await sql`SELECT * FROM editorial_binding ORDER BY model_id`,
      }
      expect(await first.write({ action: 'activate', id: competing.id, expectedVersion: 1 }, 'other')).toBeNull()
      expect(await first.read(competing.id)).toMatchObject({
        current: { action: 'create', draft: competing }, active: null, archived: false,
      })
      expect({
        definitions: await sql`SELECT * FROM editorial_definition ORDER BY id`,
        history: await sql`SELECT * FROM editorial_change ORDER BY definition_id, version`,
        bindings: await sql`SELECT * FROM editorial_binding ORDER BY model_id`,
      }).toEqual(beforeConflict)
      expect(await first.write({ action: 'save', draft }, 'other')).toBeNull()
      const edit = { ...draft, name: 'Changed', expectedVersion: 2, steps: [...draft.steps].reverse(), modelIds: ['articles', 'categories'] }
      await validate(edit)
      const edits = await Promise.all(['admin', 'other'].map(actor => first.write({ action: 'save', draft: edit }, actor)))
      expect(edits.filter(Boolean)).toHaveLength(1)
      expect(await first.write({ action: 'save', draft: { ...edit, name: 'Stale' } }, 'other')).toBeNull()
      await database.close()
      database = await postgres({ url }).initialize(schema)
      const store = editorialStore(database)
      const after = await store.read(draft.id)
      expect(after.current.draft).toEqual({ ...edit, expectedVersion: 3 })
      expect(after.active).toEqual(active)
      expect(await store.list()).toEqual([
        { id: 'competing', name: 'Competing', version: 1, activeVersion: null, archived: false },
        { id: draft.id, name: 'Changed', version: 3, activeVersion: 2, archived: false },
      ])
      expect(await store.list(draft.id)).toEqual([])
      for (const model of draft.modelIds) expect(await store.forModel(model)).toEqual(active)
      expect(await store.forModel('categories')).toBeNull()
      const clone = await store.write({ action: 'clone', id: draft.id, expectedVersion: 3, newId: 'copy', name: 'Copy' }, 'other')
      expect(clone).toMatchObject({ active: null, current: { actor: 'other', draft: { id: 'copy', modelIds: [] } } })
      const conflicting = { ...clone.current.draft, modelIds: ['categories', 'products'] }
      await validate(conflicting)
      const saved = await store.write({ action: 'save', draft: conflicting }, 'other')
      const history = () => sql`SELECT * FROM editorial_change ORDER BY definition_id, version`
      const before = await history()
      expect(before.map(row => row.action)).toEqual(['create', 'clone', 'save', 'create', 'activate', 'save'])
      expect(await store.write({ action: 'activate', id: 'copy', expectedVersion: 2 }, 'other')).toBeNull()
      expect(await history()).toEqual(before)
      expect(await store.read('copy')).toEqual(saved)
      expect(await store.read(draft.id)).toEqual(after)
      for (const model of draft.modelIds) expect(await store.forModel(model)).toEqual(active)
      expect(await store.forModel('categories')).toBeNull()
      expect(await store.version('copy', 3)).toBeNull()
      expect(await sql`SELECT model_id FROM editorial_binding ORDER BY model_id`).toEqual([{ model_id: 'articles' }, { model_id: 'products' }])
      expect(await store.write({ action: 'archive', id: draft.id, expectedVersion: 3 }, 'admin')).toMatchObject({ archived: true, active: null })
      expect(await store.forModel('products')).toBeNull()
      expect(await store.version(draft.id, 2)).toEqual(active)
    } finally { await database.close() }
  }), 30000)

test('registered review commands keep publication bindings disabled even for administrators', () =>
  withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const config = {
      models: [Categories], modules: [reviewsModule({ allowedModelIds: ['categories'] })],
      database: { url, migrations: folder },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
    }
    await migrateRegisteredOwners(compileAppSchema(config), { url, folder })
    const host = await createAppHost(config, { production: false })
    try {
      const credentials = { name: 'Owner', email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin(credentials)
      const actor = await login(host, credentials.email, credentials.password)
      const access = host.services.accessManagement
      const [owner] = await access.lookupActiveUsers({ query: credentials.email, limit: 1 })
      if (!owner?.id) throw new Error('Expected the provisioned reviewer identity.')
      const actorId = owner.id
      async function invite(permission) {
        const role = await access.createRole({ name: permission, actorId, permissions: [`editorial:${permission}`] })
        const email = `${permission}@example.test`, password = crypto.randomUUID()
        const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId })
        const names = { firstName: 'Test', lastName: permission }
        const userId = await host.authentication.establishInvitedAccount({ email, password, ...names })
        await access.acceptInvitation({ token: invitation.token, userId, ...names })
        const user = await login(host, email, password)
        expect(user.superAdmin).not.toBe(true)
        return { user, userId }
      }
      const { user: admin } = await invite('administer')
      const { user: reviewer, userId } = await invite('participate')
      const run = (method, input, user = admin) => host.app.api.execute(`reviews.${method}`, input, { actor: user })
      const input = { ...draft, modelIds: ['categories'],
        steps: draft.steps.map(step => ({ ...step, reviewers: [{ type: 'user', id: userId }] })) }
      const revision = { id: draft.id, expectedVersion: 1 }
      await expect(host.app.api.execute('reviews.list', {})).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(run('create', input, reviewer)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(await run('validate', input)).toEqual([])
      const created = await run('create', input)
      expect(created.current.actor).toBe(admin.id)
      expect(await run('read', { id: draft.id })).toEqual(created)
      expect(await run('list', {})).toHaveLength(1)
      await expect(run('activate', revision, actor)).rejects.toThrow(/publication enforcement/)
      await expect(run('archive', revision)).rejects.toMatchObject({ code: 'BUSINESS_CONFLICT' })
      expect(await sql`SELECT * FROM editorial_binding`).toEqual([])
      expect(await run('clone', { ...revision, newId: 'copy', name: 'Copy' })).toMatchObject({
        active: null, current: { draft: { modelIds: [] } },
      })
      const bindings = await run('setBindings', { ...revision, modelIds: [] })
      expect(bindings.current.draft.languageReview).toBe('joint')
      const cleared = await run('setBindings', {
        id: draft.id, expectedVersion: 2, modelIds: [], languageReview: null,
      })
      expect(cleared.current.draft).not.toHaveProperty('languageReview')
      await access.assignRoles({ actorId, userId, roleIds: [] })
      await expect(run('saveDraft', input)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      await expect(run('clone', { ...revision, expectedVersion: 3, newId: 'blocked', name: 'Blocked' }))
        .rejects.toThrow('Invalid review definition.')
      expect(await run('read', { id: 'blocked' })).toBeNull()
      expect(await run('archive', { ...revision, expectedVersion: 3 })).toMatchObject({ archived: true })
    } finally { await host.close() }
  }), 30000)

test('review runs keep their original definition version while an unbound definition advances', () =>
  withDatabase(async url => {
    await migrate({ url, folder })
    const config = {
      models: [Categories], modules: [reviewsModule], database: { url, migrations: folder },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
    }
    await migrateRegisteredOwners(compileAppSchema(config), { url, folder })
    const host = await createAppHost(config, { production: false })
    const database = await connect(url)
    const client = new Client({ connectionString: url })
    await client.connect()
    const store = editorialStore(database)
    try {
      const credentials = { name: 'Owner', email: 'review-run@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin(credentials)
      const actor = await login(host, credentials.email, credentials.password)
      const access = host.services.accessManagement
      const [owner] = await access.lookupActiveUsers({ query: credentials.email, limit: 1 })
      const categoryModel = compileAppSchema(config).models.find(model => model.id === 'categories')
      if (!categoryModel) throw new Error('Expected the category model.')
      const permissions = ['editorial:participate', 'documents:read', 'documents:write', 'model.categories:read', 'model.categories:update',
        ...categoryModel.fields.flatMap(field => [`field.categories.${field.name}:read`, `field.categories.${field.name}:write`])]
      const role = await access.createRole({ name: 'reviewer', actorId: owner.id, permissions })
      const restricted = await access.createRole({ name: 'limited-reviewer', actorId: owner.id,
        permissions: permissions.filter(grant => grant !== 'field.categories.slug:read') })
      const email = 'reviewer-run@example.test', password = crypto.randomUUID()
      const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId: owner.id })
      const names = { firstName: 'Test', lastName: 'Reviewer' }
      const reviewerId = await host.authentication.establishInvitedAccount({ email, password, ...names })
      await access.acceptInvitation({ token: invitation.token, userId: reviewerId, ...names })
      const reviewer = await login(host, email, password)
      await host.app.locale.initialize({ projectName: 'Editorial run', locale: { code: 'en' } })
      const created = await host.app.api.create({ model: 'categories', locale: 'en', data: {
        name: 'Review item', slug: 'review-item', identifier: 'review-item',
      } }, { actor })
      const definition = version => ({ id: 'run-contract', name: 'Run contract', expectedVersion: version, modelIds: [],
        languageReview: 'joint',
        steps: [
          { id: version === 1 ? 'verify-v1' : 'verify-v2', name: 'Verify', reviewers: [{ type: 'user', id: reviewer.id }],
            approvalThreshold: 1, editPolicy: 'any-reviewer', authorMayApprove: true, returnTo: 'draft', rejectionReason: 'required',
            tasks: { enabled: false, notifications: false } },
          { id: version === 1 ? 'ready-v1' : 'ready-v2', name: 'Ready', reviewers: [{ type: 'role', id: role.id }],
            approvalThreshold: 1, editPolicy: 'any-reviewer', authorMayApprove: false,
            returnTo: version === 1 ? 'verify-v1' : 'verify-v2', rejectionReason: 'required',
            tasks: { enabled: false, notifications: false } },
        ] })
      await store.write({ action: 'create', draft: definition(1) }, actor.id)
      await host.app.api.execute('reviews.activate', { id: 'run-contract', expectedVersion: 1 }, { actor })
      const start = input => host.app.api.execute('reviews.startRun', input, { actor })
      const noEditDefinition = { ...definition(1), id: 'no-edit-contract', steps: definition(1).steps.map(step => ({ ...step, editPolicy: 'no-edit' })) }
      await store.write({ action: 'create', draft: noEditDefinition }, actor.id)
      await store.write({ action: 'activate', id: noEditDefinition.id, expectedVersion: 1 }, actor.id)
      const noEditRun = await start({ id: 'review-no-edit', definitionId: noEditDefinition.id, model: 'categories', documentId: created.id,
        locale: null, locales: ['en'], source: { kind: 'draft' } })
      await expect(start({ id: 'review-missing-locale', definitionId: 'run-contract', model: 'categories', documentId: created.id,
        locale: null, locales: ['en', 'pl'], source: { kind: 'draft' } })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const first = await start({ id: 'review-v1', definitionId: 'run-contract', model: 'categories', documentId: created.id,
        locale: null, locales: ['en'], source: { kind: 'draft' } })
      expect(first).toMatchObject({ definitionVersion: 2, status: 'in-review', definition: { steps: [{ id: 'verify-v1' }, { id: 'ready-v1' }] } })
      expect(await host.app.api.execute('reviews.getRun', { id: first.id }, { actor }))
        .toMatchObject({ candidateCurrent: true, candidateStatus: 'current', stepUnstaffed: false, permittedActions: ['cancel'] })

      await expect(host.app.api.update({ model: 'categories', id: created.id, locale: 'en', scope: 'localized', expectedVersion: created.version,
        data: { name: 'Blocked while review is active' } }, { actor }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.api.update({ model: 'categories', id: created.id, scope: 'shared', expectedVersion: created.version,
        data: { identifier: 'Blocked shared edit' } }, { actor: reviewer }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect((await host.app.api.findById({ model: 'categories', id: created.id, locale: 'en' }, { actor })).name).toBe('Review item')
      await host.app.api.execute('reviews.actOnRun', { action: 'cancel', id: noEditRun.id, expectedVersion: noEditRun.version }, { actor })

      const toolbar = () => host.app.api.execute('reviews.toolbar', {
        model: 'categories', documentId: created.id, locale: 'en',
      }, { actor })
      expect(await toolbar()).toEqual({ submit: false, joint: false, run: {
        id: first.id, version: 1, status: 'in-review', round: 1, step: 'Verify',
        candidateStatus: 'current', stepUnstaffed: false, permittedActions: ['cancel'],
      } })
      await store.write({ action: 'save', draft: definition(2) }, actor.id)
      await host.app.api.execute('reviews.activate', { id: 'run-contract', expectedVersion: 3 }, { actor })
      const second = await start({ id: 'review-v2', definitionId: 'run-contract', model: 'categories', documentId: created.id,
        locale: null, locales: ['en'], source: { kind: 'draft' } })
      expect(second).toMatchObject({ definitionVersion: 4, definition: { steps: [{ id: 'verify-v2' }, { id: 'ready-v2' }] } })
      await expect(start({ id: 'review-old-definition', definitionId: 'run-contract', definitionVersion: 2,
        model: 'categories', documentId: created.id, locale: null, locales: ['en'], source: { kind: 'draft' } }))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await expect(start({ id: 'review-version-without-definition', definitionVersion: 4,
        model: 'categories', documentId: created.id, locale: null, locales: ['en'], source: { kind: 'draft' } }))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await store.write({ action: 'create', draft: { ...definition(1), id: 'unactivated-review' } }, actor.id)
      await expect(start({ id: 'review-unactivated-definition', definitionId: 'unactivated-review',
        model: 'categories', documentId: created.id, locale: null, locales: ['en'], source: { kind: 'draft' } }))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await store.write({ action: 'create', draft: { ...definition(1), id: 'other-model-review', modelIds: ['articles'] } }, actor.id)
      await store.write({ action: 'activate', id: 'other-model-review', expectedVersion: 1 }, actor.id)
      await expect(start({ id: 'review-unbound-model', definitionId: 'other-model-review',
        model: 'categories', documentId: created.id, locale: null, locales: ['en'], source: { kind: 'draft' } }))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION' })

      const peerEmail = 'second-reviewer@example.test'
      const peerPassword = crypto.randomUUID()
      const peerInvite = await access.createInvitation({ email: peerEmail, roleIds: [role.id], expiresInDays: 2, actorId: owner.id })
      const peerId = await host.authentication.establishInvitedAccount({ email: peerEmail, password: peerPassword, ...names })
      await access.acceptInvitation({ token: peerInvite.token, userId: peerId, ...names })
      const peer = await login(host, peerEmail, peerPassword)
      const sharedStep = { ...definition(1).steps[0], reviewers: [{ type: 'role', id: role.id }, { type: 'user', id: reviewer.id }],
        approvalThreshold: 2, authorMayApprove: false }
      const coauthored = await host.app.api.create({ model: 'categories', locale: 'en', data: {
        name: 'Before review', slug: 'coauthored', identifier: 'coauthored',
      } }, { actor })
      await host.app.api.update({ model: 'categories', id: coauthored.id, locale: 'en', scope: 'localized',
        expectedVersion: coauthored.version, data: { name: 'Reviewer contribution' } }, { actor: reviewer })
      const coauthorDefinition = { ...definition(1), id: 'coauthor-rule', steps: [{ ...sharedStep, approvalThreshold: 1 }] }
      await store.write({ action: 'create', draft: coauthorDefinition }, actor.id)
      await host.app.api.execute('reviews.activate', { id: coauthorDefinition.id, expectedVersion: 1 }, { actor })
      const coauthorRun = await start({ id: 'coauthor-review', definitionId: coauthorDefinition.id, model: 'categories',
        documentId: coauthored.id, locale: null, locales: ['en'], source: { kind: 'draft' } })
      const coauthorVote = { action: 'approve', id: coauthorRun.id, expectedVersion: 1 }
      await expect(host.app.api.execute('reviews.actOnRun', coauthorVote, { actor: reviewer }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(await store.readRun(coauthorRun.id)).toMatchObject({ version: 1, votes: [], authors: [actor.id] })
      await expect(host.app.api.execute('reviews.actOnRun', coauthorVote, { actor: peer }))
        .resolves.toMatchObject({ status: 'ready' })

      const sharedDefinition = { ...definition(1), id: 'overlapping-pool', steps: [sharedStep] }
      await store.write({ action: 'create', draft: sharedDefinition }, actor.id)
      await store.write({ action: 'activate', id: sharedDefinition.id, expectedVersion: 1 }, actor.id)
      const submit = id => start({ id, definitionId: sharedDefinition.id, model: 'categories', documentId: created.id,
        locale: null, locales: ['en'], source: { kind: 'draft' } })
      const act = (who, id, expectedVersion, action = 'approve') => host.app.api.execute('reviews.actOnRun',
        { action, id, expectedVersion, ...(action === 'request-changes' ? { reason: 'Correct the title.' } : {}) }, { actor: who })
      const sharedRun = await submit('two-reviewers')
      const simultaneous = await Promise.allSettled([act(reviewer, sharedRun.id, 1), act(peer, sharedRun.id, 1)])
      expect(simultaneous.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      const partial = await store.readRun(sharedRun.id)
      expect(partial).toMatchObject({ version: 2, status: 'in-review', stepIndex: 0 })
      expect(partial.votes).toHaveLength(1)
      const remaining = partial.votes[0].userId === reviewer.id ? peer : reviewer
      const toolbarApproval = { action: 'approve', id: sharedRun.id, expectedVersion: 2 }
      expect(await host.app.api.execute('reviews.decide', toolbarApproval, { actor: remaining }))
        .toEqual({ id: sharedRun.id, version: 3 })
      await expect(host.app.api.execute('reviews.decide', toolbarApproval, { actor: remaining })).rejects.toThrow()
      const completed = await store.readRun(sharedRun.id)
      expect(completed).toMatchObject({ version: 3, status: 'ready', stepIndex: 1 })
      expect(completed.votes.map(vote => vote.userId).sort()).toEqual([reviewer.id, peer.id].sort())
      expect(completed.events.map(event => event.actorId)).toEqual([actor.id, partial.votes[0].userId, remaining.id])
      const disputed = await submit('disputed-review')
      await act(reviewer, disputed.id, 1)
      const outcomes = await Promise.allSettled([act(peer, disputed.id, 2), act(peer, disputed.id, 2, 'request-changes')])
      expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      const winner = await store.readRun(disputed.id)
      expect(winner.version).toBe(3)
      expect(winner.status).toBe(outcomes[0].status === 'fulfilled' ? 'ready' : 'changes-requested')
      expect(winner.events).toHaveLength(3)

      const reopened = await connect(url)
      try {
        expect(await editorialStore(reopened).readRun(disputed.id)).toEqual(winner)
      } finally { await reopened.close() }

      // A rejection leaves an author-only correction open. Close it before testing unrelated reviewer edits.
      if (winner.status === 'changes-requested')
        await host.app.api.execute('reviews.actOnRun', { action: 'cancel', id: winner.id, expectedVersion: winner.version }, { actor })

      const restrictedVote = await submit('human-review-only')
      await expect(act({ ...peer, type: 'integration' }, restrictedVote.id, 1))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const directory = await access.listUsers({ query: peerEmail, window: {
        plan: normalizePagination({ limit: 10 }), binding: {}, secret: undefined,
      } })
      const account = directory.results.find(user => user.userId === peerId)
      const inactive = await access.setUserStatus({ actorId: owner.id, userId: peerId,
        expectedVersion: account.version, status: 'inactive' })
      await expect(act(peer, restrictedVote.id, 1)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(await store.readRun(restrictedVote.id)).toMatchObject({ version: 1, votes: [] })
      await expect(host.app.api.execute('reviews.getRun', { id: restrictedVote.id }, { actor }))
        .resolves.toMatchObject({ stepUnstaffed: true })
      await access.setUserStatus({ actorId: owner.id, userId: peerId, expectedVersion: inactive.version, status: 'active' })

      const polish = await host.app.api.createLocale({ model: 'categories', id: created.id, locale: 'pl',
        expectedVersion: created.version, data: { name: 'Polish review item' } }, { actor })
      const retainedEn = (await host.services.api.findRevisions({ model: 'categories', id: created.id, locale: 'en' })).results[0]
      const retainedPl = (await host.services.api.findRevisions({ model: 'categories', id: created.id, locale: 'pl' })).results[0]
      const jointRetained = await start({ id: 'review-joint-retained', definitionId: 'run-contract', model: 'categories', documentId: created.id,
        locale: null, locales: ['en', 'pl'], source: { kind: 'revision', ids: { en: retainedEn.id, pl: retainedPl.id } } })
      expect(jointRetained.candidate).toMatchObject({ locales: ['en', 'pl'], source: { kind: 'revision', ids: { en: retainedEn.id, pl: retainedPl.id } } })
      expect(await host.app.api.execute('reviews.getRun', { id: jointRetained.id }, { actor }))
        .toMatchObject({ candidateCurrent: true, candidateStatus: 'current' })
      await expect(start({ id: 'review-joint-missing-revision', definitionId: 'run-contract', model: 'categories', documentId: created.id,
        locale: null, locales: ['en', 'pl'], source: { kind: 'revision', ids: { en: retainedEn.id } } }))
        .rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
      const independentDefinition = { ...definition(1), id: 'independent-review', name: 'Independent review', languageReview: 'independent' }
      await store.write({ action: 'create', draft: independentDefinition }, actor.id)
      await store.write({ action: 'activate', id: independentDefinition.id, expectedVersion: 1 }, actor.id)
      const polishRun = await start({ id: 'review-polish', definitionId: independentDefinition.id, model: 'categories',
        documentId: created.id, locale: 'pl', source: { kind: 'draft' } })
      const englishRun = await start({ id: 'review-english', definitionId: independentDefinition.id, model: 'categories',
        documentId: created.id, locale: 'en', source: { kind: 'draft' } })
      const reviewPolish = input => host.app.api.execute('reviews.actOnRun', input, { actor: reviewer })
      await reviewPolish({ action: 'approve', id: polishRun.id, expectedVersion: 1 })
      const approvedPolish = await reviewPolish({ action: 'approve', id: polishRun.id, expectedVersion: 2 })
      expect(approvedPolish).toMatchObject({ status: 'ready', candidate: { locale: 'pl' } })
      const joint = await start({ id: 'review-both-languages', definitionId: 'run-contract', model: 'categories',
        documentId: created.id, locale: null, locales: ['en', 'pl'], source: { kind: 'draft' } })
      await host.app.api.update({ model: 'categories', id: created.id, locale: 'en', scope: 'localized',
        expectedVersion: polish.version, data: { name: 'Changed English review item' } }, { actor: reviewer })
      await expect(host.app.api.execute('reviews.getRun', { id: first.id }, { actor }))
        .resolves.toMatchObject({ candidateCurrent: false })
      await expect(host.app.api.execute('reviews.getRun', { id: polishRun.id }, { actor }))
        .resolves.toMatchObject({ candidateCurrent: true, status: 'ready' })
      await expect(host.app.api.execute('reviews.getRun', { id: englishRun.id }, { actor }))
        .resolves.toMatchObject({ candidateCurrent: false })
      await expect(host.app.api.execute('reviews.getRun', { id: joint.id }, { actor }))
        .resolves.toMatchObject({ candidateCurrent: false })

      await access.assignRoles({ actorId: owner.id, userId: reviewerId, roleIds: [] })
      await expect(host.app.api.execute('reviews.getRun', { id: first.id }, { actor }))
        .resolves.toMatchObject({ stepUnstaffed: true })
      await access.assignRoles({ actorId: owner.id, userId: reviewerId, roleIds: [restricted.id] })
      const limitedReviewer = await login(host, email, password)
      await expect(host.app.api.findById({ model: 'categories', id: created.id, locale: 'en', stage: 'draft' }, { actor: limitedReviewer }))
        .resolves.toMatchObject({ name: 'Changed English review item' })
      await expect(host.app.api.execute('reviews.getRun', { id: first.id }, { actor: limitedReviewer })).resolves.toBeNull()
      await expect(host.app.api.execute('reviews.actOnRun', { action: 'approve', id: first.id, expectedVersion: 1 }, { actor: limitedReviewer }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await access.assignRoles({ actorId: owner.id, userId: reviewerId, roleIds: [role.id] })

      await expect(host.app.api.execute('reviews.getRun', { id: first.id }, { actor: reviewer }))
        .resolves.toMatchObject({ candidateCurrent: false, candidateStatus: 'stale', stepUnstaffed: false, permittedActions: ['cancel'] })
      const decide = input => host.app.api.execute('reviews.actOnRun', input, { actor: reviewer })
      let releaseEdit
      let editLocked
      const editGate = new Promise(resolve => { releaseEdit = resolve })
      const locked = new Promise(resolve => { editLocked = resolve })
      const categoryTables = compilePostgresSchema(compileAppSchema(config)).models.find(model => model.model.id === 'categories')
      if (!categoryTables?.revisionTable) throw new Error('Expected the category draft revision table.')
      const edit = (async () => {
        await client.query('BEGIN')
        await client.query(`SELECT id FROM "${categoryTables.document.name}" WHERE id=$1 FOR UPDATE`, [created.id])
        const updated = await client.query(`UPDATE "${categoryTables.revisionTable}"
          SET snapshot = jsonb_set(snapshot, '{name}', to_jsonb($1::text))
          WHERE document_id=$2 AND locale=$3 AND status='draft'`, ['Updated review item', created.id, 'en'])
        if (updated.rowCount !== 1) throw new Error('Expected the English draft to change.')
        editLocked()
        await editGate
        await client.query('COMMIT')
      })()
      await locked
      const staleDecision = decide({ action: 'approve', id: 'review-v1', expectedVersion: 1 })
      await new Promise(resolve => setTimeout(resolve, 25))
      releaseEdit()
      await edit
      const staleResult = await staleDecision.then(() => undefined, error => error)
      expect(staleResult).toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await store.readRun('review-v1')).toMatchObject({ version: 1, votes: [] })
      expect(await host.app.api.execute('reviews.getRun', { id: first.id }, { actor }))
        .toMatchObject({ candidateCurrent: false, permittedActions: ['resubmit', 'cancel'] })

      const resubmitted = await host.app.api.execute('reviews.actOnRun', {
        action: 'resubmit', id: first.id, expectedVersion: 1,
      }, { actor })
      expect(resubmitted).toMatchObject({ round: 2, version: 2, definitionVersion: 2, status: 'in-review' })
      const vote = { action: 'approve', id: first.id, expectedVersion: 2 }
      const submissions = await Promise.allSettled([decide(vote), decide(vote)])
      expect(submissions.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(await store.readRun(first.id)).toMatchObject({
        version: 3, status: 'in-review', stepIndex: 1, votes: [{ userId: reviewer.id, round: 2, stepId: 'verify-v1' }],
      })
      await expect(decide({ action: 'approve', id: first.id, expectedVersion: 3 }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const currentPeer = await login(host, peerEmail, peerPassword)
      const requested = await host.app.api.execute('reviews.actOnRun', {
        action: 'request-changes', id: first.id, expectedVersion: 3, reason: 'Correct the title.',
      }, { actor: currentPeer })
      expect(requested).toMatchObject({ version: 4, status: 'changes-requested', stepIndex: 0,
        events: [{ action: 'submit' }, { action: 'resubmit' }, { action: 'approve', stepId: 'verify-v1' },
          { action: 'request-changes', stepId: 'ready-v1', reason: 'Correct the title.' }] })
      for (const activeRun of [second, englishRun, joint, restrictedVote])
        await host.app.api.execute('reviews.actOnRun', { action: 'cancel', id: activeRun.id, expectedVersion: activeRun.version }, { actor })
      const needsCorrection = await host.app.api.findById({ model: 'categories', id: created.id, locale: 'en', stage: 'draft' }, { actor })
      await host.app.api.update({ model: 'categories', id: created.id, locale: 'en', scope: 'localized', expectedVersion: needsCorrection.version,
        data: { name: 'Corrected review item' } }, { actor })
      const corrected = await host.app.api.execute('reviews.actOnRun', { action: 'resubmit', id: first.id, expectedVersion: 4 }, { actor })
      expect(corrected).toMatchObject({ version: 5, round: 3, status: 'in-review', stepIndex: 0,
        definitionVersion: 2, definition: { steps: [{ id: 'verify-v1' }, { id: 'ready-v1' }] }, votes: [] })
      const verified = await decide({ action: 'approve', id: first.id, expectedVersion: 5 })
      expect(verified).toMatchObject({ version: 6, status: 'in-review', stepIndex: 1 })
      const ready = await decide({ action: 'approve', id: first.id, expectedVersion: 6 })
      expect(ready).toMatchObject({ version: 7, status: 'ready', stepIndex: 2 })
      const history = await store.readRun(first.id)
      expect(history.events.map(event => event.round)).toEqual([1, 2, 2, 2, 3, 3, 3])
      expect(history.events.filter(event => event.candidate).map(event => event.candidate))
        .toEqual([first.candidate, resubmitted.candidate, corrected.candidate])
      expect(await store.readRun(second.id)).toMatchObject({ version: 2, status: 'cancelled', definitionVersion: 4, votes: [] })
      const current = await host.app.api.findById({ model: 'categories', id: created.id, locale: 'en', stage: 'draft' }, { actor })
      await host.app.api.update({ model: 'categories', id: created.id, scope: 'shared',
        expectedVersion: current.version, data: { identifier: 'changed-shared-identifier' } }, { actor })
      await expect(host.app.api.execute('reviews.getRun', { id: first.id }, { actor }))
        .resolves.toMatchObject({ candidateCurrent: false, permittedActions: ['resubmit'] })
      await expect(host.app.api.execute('reviews.getRun', { id: polishRun.id }, { actor }))
        .resolves.toMatchObject({ candidateCurrent: false, status: 'ready' })
      expect(await host.app.api.findById({ model: 'categories', id: created.id, locale: 'en', stage: 'published' }, { actor })).toBeNull()
    } finally { await client.end(); await database.close(); await host.close() }
  }), 30000)

test('registering editorial-workflows preserves published content and leaves an unbound model publishable', () =>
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

test('reviewing the current asset follows replacement while a retained revision stays pinned', () =>
  withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const storage = fakeStorage()
    let unavailable = false
    const adapter = { ...storage.adapter, get: input => unavailable ? Promise.resolve(null) : storage.adapter.get(input) }
    const models = [
      Model({ name: 'asset', localization: 'none', upload: { mimeTypes: ['image/png'] }, schema: { title: text() } }),
      Model({ name: 'story', localization: 'none', lifecycle: { drafts: true, revisions: true },
        schema: { cover: mediaField({ required: false, to: 'asset' }) } }),
    ]
    const config = { models, modules: [reviewsModule], database: { url, migrations: folder },
      providers: { storage: { default: adapter } } }
    const schema = compileAppSchema(config)
    const plan = await diffSchema({ url, schema: compilePostgresSchema(schema) })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await migrateRegisteredOwners(schema, { url, folder })
    const host = await createAppHost(config, { production: false })
    const database = await connect(url)
    try {
      const credentials = { name: 'Owner', email: 'pin@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin(credentials)
      const actor = await login(host, credentials.email, credentials.password)
      const options = { actor }
      const store = editorialStore(database)
      const definition = { ...draft, id: 'media-review', modelIds: [], languageReview: 'independent',
        steps: [{ ...draft.steps[0], reviewers: [{ type: 'user', id: actor.id }], authorMayApprove: true }] }
      await store.write({ action: 'create', draft: definition }, actor.id)
      await store.write({ action: 'activate', id: definition.id, expectedVersion: 1 }, actor.id)
      const { media, api } = host.app
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
      const file = suffix => new File([bytes, suffix], 'cover.png', { type: 'image/png' })
      const { document } = await media.upload({ file: file(''), data: { title: 'Cover' } }, options)
      const asset = { model: 'asset', id: document.id }
      const expectedSourceVersion = (await media.inspect(asset, options)).sourceVersion
      const story = await api.create({ model: 'story', data: { cover: { model: 'asset', assetId: asset.id } } }, options)
      const key = { model: 'story', id: story.id }
      const revision = (await host.services.api.findRevisions(key)).results[0]
      await media.reconcile({}, options)
      const submit = (id, source) => api.execute('reviews.startRun', { id, source, model: key.model,
        documentId: key.id, locale: null, definitionId: definition.id }, options)
      const view = id => api.execute('reviews.getRun', { id }, options)
      const current = await submit('working-cover', { kind: 'draft' })
      const retained = await submit('retained-cover', { kind: 'revision', id: revision.id })
      for (const run of [current, retained]) {
        expect(Object.values(run.candidate.mediaVersions)).toEqual([expectedSourceVersion])
        await api.execute('reviews.actOnRun', { id: run.id, action: 'approve', expectedVersion: 1 }, options)
        expect(await view(run.id)).toMatchObject({ status: 'ready', candidateStatus: 'current' })
      }
      await api.update({ ...asset, expectedVersion: document.version, data: { title: 'Adjusted metadata' } }, options)
      const thumbnail = () => media.createRendition({ ...asset, recipe: { kind: 'image', output: { format: 'image/png' } },
        body: file('').stream(), filename: 'thumbnail.png' }, options)
      await thumbnail()
      await thumbnail()
      expect(await view(current.id)).toMatchObject({ candidateStatus: 'current' })
      expect(await view(retained.id)).toMatchObject({ candidateStatus: 'current' })
      await media.replace({ ...asset, expectedSourceVersion, file: file('different') }, options)
      expect(await view(current.id)).toMatchObject({ candidateStatus: 'stale', permittedActions: ['resubmit'] })
      expect(await view(retained.id)).toMatchObject({ candidateStatus: 'current', permittedActions: [] })
      unavailable = true
      expect(await view(retained.id)).toMatchObject({ candidateStatus: 'unavailable', status: 'ready', permittedActions: [] })
      unavailable = false
      expect(await view(retained.id)).toMatchObject({ candidateStatus: 'current', status: 'ready' })
    } finally { await database.close(); await host.close() }
  }), 60000)

test('campaign publication consumes approval for the exact checkpoints under the active definition', () =>
  withDatabase(async url => {
    await migrate({ url, folder })
    const config = {
      models: [Model({ name: 'categories', localization: 'field', lifecycle: { drafts: true, revisions: true },
        schema: { name: text({ localized: true }), slug: text({ localized: true }), identifier: text({ localized: false }) },
      })], modules: [reviewsModule], database: { url, migrations: folder },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
    }
    await migrateRegisteredOwners(compileAppSchema(config), { url, folder })
    const host = await createAppHost(config, { production: false })
    const database = await connect(url)
    try {
      const credentials = { name: 'Owner', email: 'campaign-review@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin(credentials)
      const actor = await login(host, credentials.email, credentials.password)
      const [owner] = await host.services.accessManagement.lookupActiveUsers({ query: credentials.email, limit: 1 })
      await host.app.locale.initialize({ projectName: 'Campaign', locale: { code: 'en' } })
      const model = 'categories'
      const created = await host.app.api.create({ model, locale: 'en', data: {
        name: 'Public', slug: 'public', identifier: 'public',
      } }, { actor })
      await host.app.api.publish({ model, id: created.id, locale: 'en', expectedVersion: created.version, includeShared: true }, { actor })
      const store = editorialStore(database)
      const definition = { id: 'release-review', name: 'Release review', expectedVersion: 1,
        modelIds: [model], languageReview: 'independent', steps: [{
          id: 'signoff', name: 'Sign off', reviewers: [{ type: 'user', id: actor.id }],
          approvalThreshold: 1, editPolicy: 'any-reviewer', authorMayApprove: true, returnTo: 'draft',
          rejectionReason: 'required', tasks: { enabled: false, notifications: false },
        }] }
      await store.write({ action: 'create', draft: definition }, actor.id)
      await store.write({ action: 'activate', id: definition.id, expectedVersion: 1 }, actor.id)
      const releases = host.services.contentReleases
      const release = await releases.create({ name: 'Summer', entries: [] }, owner.id)
      const added = await releases.campaign(release.id, { action: 'add', expectedVersion: release.version,
        model, documentId: created.id, scope: 'locale', locale: 'en', from: { kind: 'published' } }, owner.id)
      const approve = async member => {
        const run = await host.app.api.execute('reviews.startRun', { id: crypto.randomUUID(), model,
          documentId: created.id, locale: 'en', source: { kind: 'campaign', id: release.id, version: member.version } }, { actor })
        await host.app.api.execute('reviews.actOnRun', { id: run.id, expectedVersion: run.version, action: 'approve' }, { actor })
      }
      expect((await releases.review(release.id, added.releaseVersion, owner.id)).ready).toBe(false)
      await approve(added.member)
      expect((await releases.review(release.id, added.releaseVersion, owner.id)).ready).toBe(true)
      const changed = await releases.campaign(release.id, { action: 'patch', memberId: added.member.id,
        expectedMemberVersion: added.member.version, patch: { name: 'Summer' } }, owner.id)
      await expect(releases.publish(release.id, changed.releaseVersion, owner.id)).rejects.toThrow()
      await approve(changed.member)
      expect((await releases.publish(release.id, changed.releaseVersion, owner.id)).status).toBe('completed')
    } finally { await database.close(); await host.close() }
  }), 120000)

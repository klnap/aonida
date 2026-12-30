import { importExportModule } from '../../modules/content-transfer/module.js'
import { expect, test } from 'vite-plus/test'
import { scenario, indexSearch } from './testing/management.mjs'
test(
  'management validates writes, protects versions and revokes team-derived access on a live session',
  () =>
    scenario(
      async ({ request, anonymous, login, services, authentication, deliveries, password }) => {
        const roles = 'access/roles',
          teams = 'access/teams',
          users = 'access/users'
        const permissions = ['documents:read', 'model.categories:read']
        await anonymous(roles, 'GET', undefined, 401)
        const invalid = await request(teams, 'POST', { name: 'Untrusted' }, 403, {
          origin: 'https://other.example',
        })
        expect(invalid.error.code).toBe('ORIGIN_REJECTED')
        await request(teams, 'POST', { name: 'Injected', actorId: 'other' }, 400)
        expect((await request(teams + '?pagination={"total":true}')).pagination.total.items).toBe(0)
        const { role } = await request(roles, 'POST', { name: 'Reader', permissions }, 201)
        const { team } = await request(teams, 'POST', { name: 'Desk' }, 201)
        const t = teams + '/' + team.id,
          r = roles + '/' + role.id
        const change = {
          name: 'News Desk',
          description: 'Editorial',
          expectedVersion: team.version,
        }
        expect((await request(t, 'PUT', change)).team.version).toBe(team.version + 1)
        await request(t, 'PUT', { ...change, name: 'Stale' }, 409)
        expect(await request(teams + '?q=News&pagination={"limit":1,"total":true}')).toMatchObject({
          pagination: { total: { items: 1 } },
          results: [{ id: team.id, name: 'News Desk' }],
        })
        await request(t + '/roles', 'PUT', { addRoleIds: [role.id], removeRoleIds: [] })
        expect((await request(t + '/roles')).roles).toMatchObject([{ id: role.id }])
        expect((await request(r + '/teams')).results).toMatchObject([{ id: team.id }])
        const email = 'member@example.test'
        const { invitation } = await request(
          'access/invitations',
          'POST',
          { email, teamIds: [team.id], expiresInDays: 2 },
          201,
        )
        expect(invitation).not.toHaveProperty('token')
        const identity = { firstName: 'Editorial', lastName: 'Member' }
        const userId = await authentication.establishInvitedAccount({
          email,
          ...identity,
          password,
        })
        await services.accessManagement.acceptInvitation({
          token: deliveries[0].token,
          userId,
          ...identity,
        })
        const member = await login(email)
        await member(roles, 'GET', undefined, 403)
        expect(await request(t + '/members?q=member&pagination={"total":true}')).toMatchObject({
          pagination: { total: { items: 1 } },
          results: [{ userId, email }],
        })
        const matching = (assignment) =>
          request(users + '?roleId=' + role.id + '&roleAssignment=' + assignment + '&pagination={"total":true}')
        expect((await matching('direct')).pagination.total.items).toBe(0)
        expect((await matching('effective')).results).toMatchObject([
          { userId, permissions: expect.arrayContaining(permissions) },
        ])
        const doc = await services.api.create({
          model: 'categories',
          locale: 'en',
          data: { name: 'Markets', slug: 'markets', identifier: 'markets' },
        })
        const path = '/api/admin/models/categories/documents/' + doc.id + '?locale=en'
        await member(path, 'GET', undefined, 403)
        const upgrade = {
          name: role.name,
          expectedVersion: role.version,
          permissions: [
            ...permissions,
            ...['name', 'slug', 'identifier'].map((name) => 'field.categories.' + name + ':read'),
          ],
        }
        await request(r, 'PUT', upgrade)
        await request(r, 'PUT', upgrade, 409)
        expect((await member(path)).document).toMatchObject({ name: 'Markets', id: doc.id })
        await request(t + '/members', 'PUT', { addUserIds: [], removeUserIds: [userId] })
        expect((await matching('effective')).pagination.total.items).toBe(0)
        await member(path, 'GET', undefined, 403)
        await request(users + '/' + userId + '/teams', 'PUT', {
          addTeamIds: [team.id],
          removeTeamIds: [],
        })
        expect((await member(path)).document).toMatchObject({ name: 'Markets', id: doc.id })
        await request(t + '/roles', 'PUT', { addRoleIds: [], removeRoleIds: [role.id] })
        await member(path, 'GET', undefined, 403)
        await request(t + '/members', 'PUT', { addUserIds: [], removeUserIds: [userId] })
        expect((await request(t, 'DELETE')).deleted).toBe(true)
        expect((await request(r, 'DELETE')).deleted).toBe(true)
        expect((await request(teams + '?pagination={"total":true}')).pagination.total.items).toBe(0)
        expect((await request(roles)).roles.map((item) => item.id)).not.toContain(role.id)
      },
    ),
  120000,
)

test(
  'failed invitation delivery revokes the persisted invitation and keeps tokens out of responses',
  () =>
    scenario(async ({ request, deliveries }) => {
      const path = 'access/invitations'
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Reader', permissions: ['documents:read'] },
        201,
      )
      const input = { roleIds: [role.id], expiresInDays: 1, email: 'failure@example.test' }
      const failed = await request(path, 'POST', input, 500)
      expect(deliveries).toHaveLength(1)
      expect(JSON.stringify(failed)).not.toContain('private mail provider')
      expect(JSON.stringify(failed)).not.toContain(deliveries[0].token)
      expect((await request(path + '?status=pending&pagination={"total":true}')).pagination.total.items).toBe(0)
      expect(await request(path + '?status=revoked&pagination={"total":true}')).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [{ email: input.email }],
      })
      const { invitation } = await request(
        path,
        'POST',
        { ...input, email: 'next@example.test' },
        201,
      )
      expect((await request(path + '/' + invitation.id, 'DELETE')).revoked).toBe(true)
      const list = await request(path + '?status=revoked&pagination={"total":true,"limit":1,"page":2}')
      expect(list).toMatchObject({ pagination: { total: { items: 2 }, page: 2, limit: 1 } })
      expect(list.results).toHaveLength(1)
      for (const mail of deliveries) expect(JSON.stringify(list)).not.toContain(mail.token)
      for (const bad of [
        'invitations?status=unknown',
        'users?roleAssignment=hidden',
        'users?status=unknown',
        'users?withoutTeams=1',
        'teams?page=x',
      ]) {
        await request('access/' + bad, 'GET', undefined, 400)
      }
    }),
  120000,
)

test(
  'editorial writes preserve the published snapshot across conflicts and draft recovery',
  () =>
    scenario(async ({ request, services }) => {
      const collection = 'models/categories/documents',
        locale = 'en'
      const { result } = await request(
        collection,
        'POST',
        { locale, data: { name: 'Markets', slug: 'markets', identifier: 'markets' } },
        201,
      )
      const path = collection + '/' + result.id
      const read = (stage) =>
        services.api.findById({ model: 'categories', id: result.id, locale, stage })
      expect(await read('published')).toBeNull()
      expect(await read('draft')).toMatchObject({ name: 'Markets', version: result.version })
      const { result: live } = await request(path + '/publish', 'POST', {
        locale,
        expectedVersion: result.version,
      })
      const edit = {
        locale,
        scope: 'localized',
        expectedVersion: live.version,
        data: { name: 'Shares' },
      }
      await request(path, 'PATCH', { ...edit, scope: 'shared' }, 400)
      const { result: draft } = await request(path, 'PATCH', edit)
      await request(path, 'PATCH', { ...edit, data: { name: 'Lost update' } }, 409)
      expect(await read('draft')).toMatchObject({
        name: 'Shares',
        slug: 'markets',
        version: draft.version,
      })
      expect(await read('published')).toMatchObject({ name: 'Markets' })
      const admin = '/api/admin/' + path
      expect((await request(admin + '?locale=en&stage=draft')).document.name).toBe('Shares')
      expect((await request(admin + '?locale=en&stage=published')).document.name).toBe('Markets')
      await request(path + '/revisions?limit=101', 'GET', undefined, 400)
      const history = await request(path + '/revisions?locale=en&pagination={"limit":1,"total":true}')
      expect(history.result.pagination.total.items).toBeGreaterThan(1)
      const { result: restored } = await request(path + '/discard-draft', 'POST', {
        locale,
        expectedVersion: draft.version,
      })
      expect(await read('draft')).toMatchObject({ name: 'Markets', version: restored.version })
      await request(path + '/unpublish', 'POST', { locale, expectedVersion: restored.version })
      expect(await read('published')).toBeNull()
      expect((await read('draft')).name).toBe('Markets')
    }),
  120000,
)

test(
  'bulk preview binds literal replacements to selected versions and protects reviewed publication transitions',
  () =>
    scenario(async ({ dashboard, services }) => {
      const client = await dashboard()
      const model = 'categories',
        locale = 'en'
      const create = async (name, slug) =>
        (await client.createDocument(model, { locale, data: { name, slug, identifier: slug } }))
          .document
      const first = await create('Q.1 and q.1', 'first')
      const second = await create('QX1', 'second')
      const ids = [first.id, second.id]
      const read = (id, stage = 'draft') => services.api.findById({ model, id, locale, stage })
      const change = {
        kind: 'replace',
        field: 'name',
        locale,
        find: 'Q.1',
        replacement: 'Q2',
        caseSensitive: false,
      }
      const preview = await client.changeCollection(model, ids, change)
      expect(preview.records).toMatchObject([
        { id: first.id, status: 'ready', after: 'Q2 and Q2', matches: 2 },
        { id: second.id, status: 'unchanged' },
      ])
      expect((await read(first.id)).name).toBe(first.name)
      const reviewed = { token: preview.token, confirmShared: false }
      await expect(
        client.changeCollection(model, ids, { ...change, replacement: 'Other' }, reviewed),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      await client.updateDocument(model, second.id, {
        locale,
        scope: 'localized',
        expectedVersion: second.version,
        data: { name: 'New q.1' },
        mode: 'autosave',
      })
      await expect(client.changeCollection(model, ids, change, reviewed)).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
      })
      expect((await read(first.id)).name).toBe(first.name)
      async function apply(input) {
        const { token } = await client.changeCollection(model, ids, input)
        const execution = await client.changeCollection(model, ids, input, {
          token,
          confirmShared: true,
        })
        expect(execution.records.map((row) => row.status)).toEqual(['completed', 'completed'])
      }
      await apply(change)
      expect((await read(first.id)).name).toBe('Q2 and Q2')
      expect((await read(second.id)).name).toBe('New Q2')
      await apply({ kind: 'publish-all' })
      expect((await read(first.id, 'published')).name).toBe('Q2 and Q2')
      await apply({ kind: 'set', locale, field: 'name', value: 'Revised' })
      expect((await read(second.id, 'published')).name).toBe('New Q2')
      await apply({ kind: 'publish', locale })
      expect((await read(second.id, 'published')).name).toBe('Revised')
      await apply({ kind: 'unpublish', locale })
      expect(await read(first.id, 'published')).toBeNull()
      for (const invalid of [
        { ...change, locale: 'xx' },
        { ...change, field: 'identifier' },
        { ...change, find: '' },
        { kind: 'trash', locale },
        { kind: 'publish' },
        { kind: 'set', field: 'name', locale, value: 12 },
      ]) {
        await expect(client.changeCollection(model, ids, invalid)).rejects.toMatchObject({
          code: 'INVALID_OPERATION',
        })
      }
      await expect(
        client.changeCollection(model, [first.id, first.id], change),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await apply({ kind: 'trash' })
      expect(await read(first.id)).toBeNull()
      expect((await client.listTrash({ model, pagination: { total: true } })).pagination.total.items).toBe(2)
    }),
  120000,
)

test(
  'Dashboard history and trash restore the reviewed version without reviving stale edits',
  () =>
    scenario(async ({ dashboard, sql, url }) => {
      await indexSearch({ sql, url })
      const client = await dashboard()
      const model = 'categories',
        locale = 'en'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'Initial', slug: 'initial', identifier: 'initial' },
      })
      const id = document.id
      const { document: edited } = await client.updateDocument(model, id, {
        locale,
        scope: 'localized',
        data: { name: 'Changed' },
        expectedVersion: document.version,
      })
      const results = await client.listDocuments(model, {
        locale,
        pagination: { page: 1, limit: 10 },
        search: 'Changed',
      })
      expect(results.results).toMatchObject([{ id, name: 'Changed' }])
      const history = await client.getRevisions(model, id, locale)
      const original = history.results.find(
        (item) => item.locale === locale && item.version === document.version,
      )
      expect(original).toBeDefined()
      const revision = await client.getRevision(model, id, original.id)
      expect(revision.snapshot).toMatchObject({ name: 'Initial' })
      await client.saveRevisionCheckpoint(model, id, original.id, 'First draft')
      expect(JSON.stringify(await client.getRevisionCheckpoint(model, id, original.id))).toContain(
        'First draft',
      )
      const { document: restored } = await client.restoreRevision(model, id, original.id, {
        locale,
        expectedVersion: edited.version,
      })
      expect(restored.name).toBe('Initial')
      const find = (search) => client.listDocuments(model, { locale, pagination: { page: 1, limit: 10, total: true }, search })
      expect((await find('Changed')).pagination.total.items).toBe(0)
      expect((await find('Initial')).pagination.total.items).toBe(1)
      const { trashReceipt } = await client.moveToTrash(model, id, restored.version)
      expect((await find('Initial')).pagination.total.items).toBe(0)
      expect((await client.listTrash({ model, pagination: true })).results).toMatchObject([
        { id, trashedAt: trashReceipt.trashedAt },
      ])
      const receipt = {
        model,
        id,
        trashedAt: trashReceipt.trashedAt,
        expectedVersion: trashReceipt.version,
      }
      await expect(
        client.restoreTrash({ ...receipt, expectedVersion: restored.version }),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await client.restoreTrash(receipt)).toBe(true)
      expect((await find('Initial')).pagination.total.items).toBe(1)
      expect((await client.listTrash({ model, pagination: { total: true } })).pagination.total.items).toBe(0)
      expect((await client.getDocument(model, id, locale)).document.name).toBe('Initial')
    }),
  120000,
)

test(
  'locale policy conflicts and missing translations never overwrite the existing locale',
  () =>
    scenario(async ({ dashboard }) => {
      const client = await dashboard()
      const model = 'categories'
      const code = 'nl'
      await client.registerLocale({ code, label: 'Dutch' })
      expect(await client.updateLocale({ code, label: 'Nederlands' })).toMatchObject({
        code,
        label: 'Nederlands',
      })
      const initial = await client.getModelLocalePolicy(model)
      const selected = { mode: 'selected', locales: ['en', code] }
      await client.setModelLocalePolicy(model, selected, initial.policy)
      await expect(
        client.setModelLocalePolicy(model, { mode: 'selected', locales: ['en'] }, initial.policy),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect((await client.getModelLocalePolicy(model)).policy).toEqual(selected)
      const { document } = await client.createDocument(model, {
        locale: 'en',
        data: { name: 'Weather', identifier: 'weather', slug: 'weather' },
      })
      const id = document.id
      const change = { kind: 'set', field: 'name', value: 'Overwrite', locale: code }
      expect((await client.changeCollection(model, [id], change)).records).toMatchObject([
        { id, status: 'blocked' },
      ])
      const { document: translation } = await client.createLocale(model, id, {
        locale: code,
        expectedVersion: document.version,
        data: { name: 'Weer', slug: 'weer' },
      })
      expect(translation).toMatchObject({ name: 'Weer', identifier: 'weather' })
      expect((await client.getDocument(model, id, 'en')).document.name).toBe('Weather')
      const publication = await client.publishAll(model, id, translation.version, true)
      expect(publication.publishedLocales.sort()).toEqual(['en', code])
      await expect(client.deleteLocale(model, id, code, publication.version)).rejects.toMatchObject(
        { code: 'RELATIONSHIP_CONFLICT' },
      )
      expect(
        (await client.getDocument(model, id, code, undefined, 'published')).document.name,
      ).toBe('Weer')
      await client.lifecycleAction(model, id, 'unpublish', {
        locale: code,
        expectedVersion: publication.version,
      })
      const current = await client.getDocument(model, id, code)
      expect(await client.deleteLocale(model, id, code, current.document.version)).toBe(true)
      expect(
        (await client.getDocument(model, id, 'en', undefined, 'published')).document.name,
      ).toBe('Weather')
      expect((await client.resetModelLocalePolicy(model, selected)).policy).toEqual({ mode: 'all' })
    }),
  120000,
)

test(
  'Dashboard transfer validates before writing and limits export to reviewed records and fields',
  () =>
    scenario(
      async ({ dashboard, services }) => {
        const client = await dashboard()
        const model = 'categories',
          locale = 'en'
        const file = new File(
          ['Title,Code,Path\n"News, local",news,local\nWeather,weather,sunny\n'],
          'news.csv',
          { type: 'text/csv' },
        )
        const config = {
          mode: 'create',
          mapping: [
            { column: 'Title', field: 'name' },
            { column: 'Code', field: 'identifier' },
            { column: 'Path', field: 'slug' },
          ],
        }
        const all = () => services.api.find({ model, locale, pagination: { total: true } })
        expect(await client.inspectContentTransfer(model, file, locale)).toMatchObject({
          items: 2,
          headers: ['Title', 'Code', 'Path'],
        })
        expect(await client.validateContentTransfer(model, file, config, locale)).toMatchObject({
          valid: 2,
          invalid: 0,
          creates: 2,
        })
        expect((await all()).pagination.total.items).toBe(0)
        await expect(client.queueContentImport(model, file, config, locale)).rejects.toMatchObject({
          code: 'CAPABILITY_NOT_CONFIGURED',
        })
        const result = await client.importContentTransfer(model, file, config, locale)
        expect(result).toMatchObject({ created: 2, failed: 0, unknown: 0 })
        const rows = (await all()).results
        expect(rows).toHaveLength(2)
        const news = rows.find((row) => row.identifier === 'news')
        expect(news).toMatchObject({ name: 'News, local', slug: 'local' })
        const selection = { format: 'csv', scope: 'selected', fields: ['name'], ids: [news.id] }
        await expect(
          client.exportContentTransfer(model, { ...selection, ids: [] }, locale),
        ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        const download = await client.exportContentTransfer(model, selection, locale)
        expect(download.count).toBe(1)
        const csv = await download.blob.text()
        expect(csv).toContain('"News, local"')
        expect(csv).not.toContain('Weather')
        expect(csv).not.toContain('slug')
        const updated = new File(['id,Name\n' + news.id + ',Regional\n'], 'edit.csv', {
          type: 'text/csv',
        })
        const patch = {
          mode: 'update',
          idColumn: 'id',
          mapping: [{ field: 'name', column: 'Name' }],
        }
        expect(await client.importContentTransfer(model, updated, patch, locale)).toMatchObject({
          updated: 1,
          created: 0,
          failed: 0,
        })
        expect(await services.api.findById({ model, locale, id: news.id })).toMatchObject({
          name: 'Regional',
          slug: 'local',
          identifier: 'news',
        })
        expect((await all()).pagination.total.items).toBe(2)
      },
      [importExportModule],
    ),
  120000,
)

test(
  'account administration distinguishes direct and inherited roles, revokes sessions and rejects stale profile writes',
  () =>
    scenario(async ({ dashboard, authentication, services, login, deliveries, password }) => {
      const client = await dashboard()
      const profile = await client.getOwnProfile()
      const edit = {
        firstName: 'Desk',
        lastName: 'Owner',
        profile: {},
        expectedVersion: profile.version,
      }
      await client.updateOwnProfile(edit)
      await expect(
        client.updateOwnProfile({ ...edit, lastName: 'Outdated' }),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect((await client.getOwnProfile()).lastName).toBe('Owner')
      const email = 'writer@example.test'
      const role = await client.createAccessRole({
        name: 'Authors',
        description: 'Editorial',
        permissions: ['documents:read'],
      })
      const team = await client.createAccessTeam({ name: 'Editors', description: 'Main desk' })
      await client.changeAccessTeamRoles(team.id, { addRoleIds: [role.id], removeRoleIds: [] })
      await client.createAccessInvitation({ email, roleIds: [role.id], expiresInDays: 1 })
      const name = { firstName: 'Local', lastName: 'Writer' }
      const userId = await authentication.establishInvitedAccount({ ...name, email, password })
      await services.accessManagement.acceptInvitation({
        ...name,
        token: deliveries[0].token,
        userId,
      })
      const member = await login(email, true)
      const page = { page: 1, limit: 10 }
      const read = async () => (await client.listAccessUsers({ ...page, query: email })).results[0]
      await client.changeUserMemberships({ add: [{ userId, teamId: team.id }], remove: [] })
      expect((await client.listAccessTeamMembers(team.id, page)).results).toMatchObject([
        { userId, email },
      ])
      await client.changeUsersDirectRoles({
        userIds: [userId],
        addRoleIds: [],
        removeRoleIds: [role.id],
      })
      expect(await read()).toMatchObject({
        roles: [],
        permissions: expect.arrayContaining(['documents:read']),
      })
      await client.changeAccessUserTeams(userId, { removeTeamIds: [team.id], addTeamIds: [] })
      expect((await read()).permissions).not.toContain('documents:read')
      await client.replaceUserRoles(userId, [role.id])
      expect((await read()).roles).toMatchObject([{ id: role.id }])
      const sessions = await client.listAccessUserSessions(userId)
      expect(sessions).toHaveLength(1)
      expect(sessions[0]).not.toHaveProperty('token')
      expect(await client.revokeAccessUserSession(userId, sessions[0].id)).toBe(true)
      expect(await client.listAccessUserSessions(userId)).toEqual([])
      await expect(member.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      const active = await read()
      await client.setUserStatus(userId, active.version, 'inactive')
      expect((await read()).status).toBe('inactive')
      await client.setUserStatus(userId, (await read()).version, 'active')
      expect((await read()).status).toBe('active')
    }),
  120000,
)

test(
  'configuration plans are read-only, tamper evident, stale-safe and idempotent after replanning',
  () =>
    scenario(async ({ request, dashboard }) => {
      const client = await dashboard()
      const current = async () => (await request('configuration')).configuration
      const plan = async (configuration) =>
        (await request('configuration/plan', 'POST', { configuration })).plan
      const apply = async (plan, status = 200) =>
        request('configuration/apply', 'POST', { plan }, status)
      const initial = await current()
      const selected = { mode: 'selected', locales: ['en', 'nl'] }
      const desired = {
        version: 1,
        localization: {
          locales: [{ code: 'nl', label: 'Dutch', direction: 'ltr', flag: 'NL' }],
          defaultLocale: 'nl',
        },
        models: { categories: { locales: selected } },
      }
      const review = await plan(desired)
      expect(review.eligible).toBe(true)
      expect(review.changes.map((change) => change.op)).toEqual([
        'locale.register',
        'default.set',
        'model.policy',
      ])
      expect(await current()).toEqual(initial)
      const altered = structuredClone(review)
      altered.desired.localization.locales[0].label = 'Modified'
      expect((await apply(altered, 400)).error.code).toBe('INVALID_OPERATION')
      expect(await current()).toEqual(initial)
      await client.registerLocale({ code: 'nl', label: 'Nederlands' })
      expect((await apply(review, 409)).error.code).toBe('CONCURRENCY_CONFLICT')
      const afterConflict = await current()
      expect(afterConflict.localization.defaultLocale).toBe(initial.localization.defaultLocale)
      expect(afterConflict.models).toEqual(initial.models)
      const corrected = await plan(desired)
      expect(corrected.changes[0].op).toBe('locale.update')
      expect((await apply(corrected)).result.status).toBe('applied')
      const saved = await current()
      expect(saved.models.categories.locales).toEqual(selected)
      expect(saved.localization.defaultLocale).toBe('nl')
      expect(saved.localization.locales).toContainEqual({
        code: 'nl',
        label: 'Dutch',
        flag: 'NL',
        direction: 'ltr',
      })
      const repeated = await plan(saved)
      expect(repeated).toMatchObject({ eligible: true, changesRequired: false, changes: [] })
      expect((await apply(repeated)).result).toEqual({
        status: 'no-op',
        changes: [],
        configuration: saved,
      })
      const clear = await plan({
        version: 1,
        localization: { locales: [{ code: 'nl', flag: null }] },
      })
      expect((await apply(clear)).result.configuration.localization.locales).toContainEqual({
        code: 'nl',
        label: 'Dutch',
        flag: null,
        direction: 'ltr',
      })
    }),
  120000,
)

test(
  'invalid configurations and policy exclusions with persisted documents leave the registry unchanged',
  () =>
    scenario(async ({ request, dashboard }) => {
      const client = await dashboard()
      await client.createDocument('categories', {
        locale: 'en',
        data: { name: 'Protected', slug: 'protected', identifier: 'protected' },
      })
      const initial = (await request('configuration')).configuration
      for (const configuration of [
        { version: 2 },
        { version: 1, extra: true },
        { version: 1, localization: { locales: [{ code: 'en' }, { code: 'en' }] } },
        { version: 1, models: { categories: { locales: { mode: 'selected', locales: [] } } } },
      ]) {
        await request('configuration/plan', 'POST', { configuration }, 400)
      }
      const configuration = {
        version: 1,
        localization: { defaultLocale: 'de-AT', locales: [{ code: 'nl' }] },
        models: {
          categories: { locales: { mode: 'selected', locales: ['nl'] } },
          absent: { locales: { mode: 'all' } },
        },
      }
      const { plan } = await request('configuration/plan', 'POST', { configuration })
      expect(plan.eligible).toBe(false)
      expect(plan.blockers.map((entry) => entry.code)).toEqual(
        expect.arrayContaining(['DEFAULT_LOCALE_REQUIRED', 'LOCALE_IN_USE', 'OPERATION_NOT_FOUND']),
      )
      await request('configuration/apply', 'POST', { plan }, 400)
      expect((await request('configuration')).configuration).toEqual(initial)
    }),
  120000,
)

test('locale omission preserves published and draft translations and a stale exclusion cannot remove them', () =>
  scenario(async ({ request, dashboard }) => {
    const client = await dashboard()
    const model = 'categories'
    const current = async () => (await request('configuration')).configuration
    const plan = async configuration => (await request('configuration/plan', 'POST', { configuration })).plan
    const initial = await current()
    const change = {
      version: 1,
      localization: { locales: [{ code: 'nl', label: 'Dutch' }] },
      models: { categories: { locales: { mode: 'selected', locales: ['en'] } } },
    }
    const before = await plan(change)
    expect(before.eligible).toBe(true)
    const { document } = await client.createDocument(model, {
      locale: 'en', data: { name: 'City', slug: 'city', identifier: 'stable' },
    })
    const { id } = document
    const translation = await client.createLocale(model, id, {
      locale: 'pl', expectedVersion: document.version, data: { name: 'Miasto', slug: 'miasto' },
    })
    await client.publishAll(model, id, translation.document.version, true)
    const live = (await client.getDocument(model, id, 'pl')).document
    await client.updateDocument(model, id, {
      locale: 'pl', scope: 'localized', expectedVersion: live.version, data: { name: 'Projekt' },
    })
    const snapshot = async () => {
      const read = async (locale, stage) => (await client.getDocument(model, id, locale, undefined, stage)).document
      const revisions = await request('models/categories/documents/' + id + '/revisions?locale=pl')
      return {
        english: await read('en', 'published'),
        live: await read('pl', 'published'),
        draft: await read('pl', 'draft'),
        history: revisions.result,
      }
    }
    const saved = await snapshot()
    expect(saved).toMatchObject({
      english: { id, name: 'City', slug: 'city' },
      live: { id, name: 'Miasto', slug: 'miasto' },
      draft: { id, name: 'Projekt', slug: 'miasto' },
    })
    const omitted = await plan({ version: 1, localization: { locales: [{ code: 'en' }] } })
    expect((await request('configuration/apply', 'POST', { plan: omitted })).result.status).toBe('no-op')
    expect(await current()).toEqual(initial)
    expect(await snapshot()).toEqual(saved)
    const denied = await request('configuration/apply', 'POST', { plan: before }, 409)
    expect(denied.error.code).toBe('LOCALE_IN_USE')
    expect((await plan(change)).blockers).toContainEqual(expect.objectContaining({ code: 'LOCALE_IN_USE' }))
    expect(await current()).toEqual(initial)
    expect(await snapshot()).toEqual(saved)

    const policy = {
      version: 1,
      localization: { locales: [{ code: 'pl', label: 'Polish' }] },
      models: { categories: { locales: { mode: 'selected', locales: ['en', 'pl'] } } },
    }
    const inclusivePolicy = await plan(policy)
    expect(inclusivePolicy.eligible).toBe(true)
    expect((await request('configuration/apply', 'POST', { plan: inclusivePolicy })).result.status).toBe('applied')
    expect((await current()).models.categories.locales).toEqual({ mode: 'selected', locales: ['en', 'pl'] })
    expect(await snapshot()).toEqual(saved)
    const repeated = await plan(policy)
    expect(repeated).toMatchObject({ eligible: true, changesRequired: false, changes: [] })
    expect((await request('configuration/apply', 'POST', { plan: repeated })).result.status).toBe('no-op')
    expect(await snapshot()).toEqual(saved)
  }), 60000)

test('locale plan rechecks concurrent registry and publication changes atomically', () =>
  scenario(async ({ request, dashboard }) => {
    const client = await dashboard()
    const model = 'categories'
    const current = async () => (await request('configuration')).configuration
    const plan = async configuration => (await request('configuration/plan', 'POST', { configuration })).plan
    const apply = async (value, status = 200) => request('configuration/apply', 'POST', { plan: value }, status)
    const initial = await current()
    const change = {
      version: 1,
      localization: { locales: [{ code: 'nl', label: 'Dutch' }] },
      models: { categories: { locales: { mode: 'selected', locales: ['en'] } } },
    }
    const stale = await plan(change)
    expect(stale.eligible).toBe(true)

    await client.registerLocale({ code: 'nl', label: 'Dutch' })
    const { document } = await client.createDocument(model, {
      locale: 'en', data: { name: 'Weather', slug: 'weather', identifier: 'stable' },
    })
    const { document: translation } = await client.createLocale(model, document.id, {
      locale: 'pl', expectedVersion: document.version, data: { name: 'Pogoda', slug: 'pogoda' },
    })
    const publication = await client.publishAll(model, document.id, translation.version, true)
    expect(publication.publishedLocales.sort()).toEqual(['en', 'pl'])
    const concurrentConfiguration = await current()
    const published = async () => Promise.all(['en', 'pl'].map(async locale =>
      (await client.getDocument(model, document.id, locale, undefined, 'published')).document))
    const concurrentDocuments = await published()
    expect(concurrentDocuments.map(item => [item.id, item.name, item.slug])).toEqual([
      [document.id, 'Weather', 'weather'], [document.id, 'Pogoda', 'pogoda'],
    ])

    const conflict = await apply(stale, 409)
    expect(conflict.error.code).toBe('CONCURRENCY_CONFLICT')
    expect(await current()).toEqual(concurrentConfiguration)
    expect(await published()).toEqual(concurrentDocuments)

    const revalidated = await plan(change)
    expect(revalidated.eligible).toBe(false)
    expect(revalidated.blockers).toContainEqual(expect.objectContaining({ code: 'LOCALE_IN_USE' }))
    expect(await apply(revalidated, 400)).toMatchObject({ error: { code: 'INVALID_OPERATION' } })
    expect(await current()).toEqual(concurrentConfiguration)
    expect(await published()).toEqual(concurrentDocuments)
    expect(concurrentConfiguration).not.toEqual(initial)
  }), 60000)

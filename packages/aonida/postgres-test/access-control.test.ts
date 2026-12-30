import { createHash } from 'node:crypto'
import { normalizePagination } from 'aonida/internal'
import { createAppServices } from 'aonida/internal'
import { describe, expect, test } from 'vite-plus/test'
import { migrate, postgres } from 'aonida/database/postgres'
import { postgresAccessControl } from '../../modules/auth/postgres/access-control.js'
import { createAuthentication } from '../../modules/auth/authentication.js'
import { createOrm, databaseOf } from '../src/database/postgres/orm/index.js'
import { migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('native access-control persistence', () => {
  test('incoming dependency inspection filters protected source records and reference fields', async () => {
    const migrations = await migrationFolder(undefined, true, 'Migration20261212060000_managed_media')
    try { await withDatabase(async (url, sql) => {
      await migrate({ url, folder: migrations.folder })
      await sql.unsafe('ALTER TABLE public.categories ADD COLUMN code text')
      await sql.unsafe('ALTER TABLE public.articles ADD COLUMN visibility boolean NOT NULL DEFAULT true')
      const runtime = await createAppServices({ models: [
        { id: 'categories', localization: 'none', access: { read: { code: { eq: 'visible-target' } } }, fields: [{ name: 'code', type: 'text' }] },
        { id: 'articles', localization: 'none', access: { read: { visibility: { eq: true } } }, fields: [
          { name: 'visibility', type: 'checkbox' },
          { name: 'category', type: 'relationship', relationTo: 'categories' },
        ] },
      ], database: postgres({ url, maxConnections: 4 }) })
      try {
        const category = await runtime.api.create({ model: 'categories', data: { code: 'visible-target' } })
        const visible = await runtime.api.create({ model: 'articles', data: { visibility: true, category: category.id } })
        const hidden = await runtime.api.create({ model: 'articles', data: { visibility: false, category: category.id } })
        await runtime.api.reindexReferences({ model: 'articles', context: { source: 'system', actor: { type: 'system' } } })
        const context = (permissions: string[]) => ({ actor: { type: 'user' as const, id: 'editor' }, authorization: {
          roles: ['editor'], superAdmin: false, models: '*' as const, permissions,
        } })
        const result = await runtime.api.inspectDependencies({ model: 'categories', id: category.id, direction: 'incoming', stage: 'draft', context: context([
          'model.categories:read', 'model.articles:read', 'field.articles.category:read',
        ]) })
        expect(result.entries).toHaveLength(1)
        expect(result.entries[0]).toMatchObject({ sourceId: visible.id, sourceTitle: visible.id })
        expect(result.entries.map(entry => entry.sourceId)).not.toContain(hidden.id)
        const deniedField = await runtime.api.inspectDependencies({ model: 'categories', id: category.id, direction: 'incoming', stage: 'draft', context: context([
          'model.categories:read', 'model.articles:read',
        ]) })
        expect(deniedField.entries).toEqual([])
        await expect(runtime.api.inspectDependencies({ model: 'categories', id: category.id, direction: 'incoming', stage: 'draft', context: context([
          'model.articles:read', 'field.articles.category:read',
        ]) })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const protectedCategory = await runtime.api.create({ model: 'categories', data: { code: 'protected-target' } })
        const referencingArticle = await runtime.api.create({ model: 'articles', data: { visibility: true, category: protectedCategory.id } })
        await expect(runtime.api.inspectDependencies({ model: 'articles', id: referencingArticle.id, direction: 'outgoing', stage: 'draft', context: context([
          'model.articles:read', 'field.articles.category:read', 'model.categories:read',
        ]) })).resolves.toMatchObject({ entries: [] })
      } finally { await runtime.close() }
    }) } finally { await migrations.dispose() }
  }, 180_000)

  test('computed relationship values require current related-record and field grants', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql.unsafe('ALTER TABLE public.categories ADD COLUMN code text')
        const runtime = await createAppServices({ models: [
          { id: 'categories', localization: 'none', access: { read: { code: { eq: 'visible-secret' } } }, fields: [
            { name: 'code', type: 'text' },
          ] },
          { id: 'articles', localization: 'none', fields: [
            { name: 'category', type: 'relationship', relationTo: 'categories' },
            { name: 'categoryCode', type: 'computed', resultType: 'string', expression: { op: 'lookup', relation: 'category', field: 'code' } },
          ] },
        ], database: postgres({ url, maxConnections: 4 }) })
        try {
          const visible = await runtime.api.create({ model: 'categories', data: { code: 'visible-secret' } })
          const hidden = await runtime.api.create({ model: 'categories', data: { code: 'hidden-secret' } })
          const article = await runtime.api.create({ model: 'articles', data: { category: visible.id } })
          const sourceGrants = ['model.articles:read', 'field.articles.category:read', 'field.articles.categoryCode:read', 'model.categories:read']
          const context = (permissions: string[], models: '*' | readonly string[] = '*') =>
            ({ authorization: { superAdmin: false, roles: ['editor'], permissions, models } })

          expect((await runtime.api.findById({ model: 'articles', id: article.id, context: context(sourceGrants) }))?.categoryCode).toBeNull()
          expect((await runtime.api.findById({ model: 'articles', id: article.id, context: context([...sourceGrants, 'field.categories.code:read'], ['articles']) }))?.categoryCode).toBeNull()
          expect((await runtime.api.findById({ model: 'articles', id: article.id, context: context([...sourceGrants, 'field.categories.code:read']) }))?.categoryCode).toBe('visible-secret')

          const hiddenArticle = await runtime.api.create({ model: 'articles', data: { category: hidden.id } })
          expect((await runtime.api.findById({ model: 'articles', id: hiddenArticle.id, context: context([...sourceGrants, 'field.categories.code:read']) }))?.categoryCode).toBeNull()
        } finally { await runtime.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('fresh first-administrator provisioning creates an active protected Super Admin identity', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        const authentication = createAuthentication({
          databaseUrl: url,
          baseURL: 'http://127.0.0.1:4173',
          trustedOrigins: ['http://127.0.0.1:4173'],
          secret: 'test-secret-'.repeat(4),
          production: false,
          logger: () => {},
        })
        try {
          await authentication.provisionSuperAdmin({
            name: 'First Super Admin',
            email: 'first-owner@example.test',
            password: 'a-long-test-password-2026',
          })
          const [identity] = await sql`SELECT u.id, c.status,
            EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS "superAdmin"
            FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id WHERE u.email = 'first-owner@example.test'`
          expect(identity).toMatchObject({ status: 'active', superAdmin: true })
        } finally { await authentication.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('resolves dynamic team roles once with complete direct and inherited provenance', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES
          ('team-owner', 'Super Admin', 'team-owner@example.test', false),
          ('team-manager', 'Manager', 'team-manager@example.test', false),
          ('team-user-one', 'Avery One', 'avery@example.test', false),
          ('team-user-two', 'Blair Two', 'blair@example.test', false),
          ('team-user-three', 'Casey Three', 'casey@example.test', false)`
        await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('team-owner', 'first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES
          ('team-owner', 'Super Admin', ''), ('team-manager', 'Manager', ''), ('team-user-one', 'Avery', 'One'), ('team-user-two', 'Blair', 'Two'), ('team-user-three', 'Casey', 'Three')`
        const orm = await createOrm({ url, maxConnections: 4 })
        try {
          const access = postgresAccessControl(databaseOf(orm.em))
          const registeredPermissionIds = ['teams:read', 'teams:write', 'documents:read', 'documents:write']
          const protectedPermissionIds = ['access:owner']
          const change = (actorId: string) => ({ actorId, registeredPermissionIds, protectedPermissionIds })
          const readRole = await access.createRole({ id: 'team-read-role', name: 'Content Reader', description: '', permissions: ['documents:read'], actorId: 'team-owner' })
          const writeRole = await access.createRole({ id: 'team-write-role', name: 'Content Writer', description: '', permissions: ['documents:write'], actorId: 'team-owner' })
          const managerRole = await access.createRole({ id: 'team-manager-role', name: 'Team Manager', description: '', permissions: ['documents:read', 'teams:write'], actorId: 'team-owner' })
          await access.replaceUserRoles({ userId: 'team-manager', roleIds: [managerRole.id], actorId: 'team-owner' })
          await access.replaceUserRoles({ userId: 'team-user-one', roleIds: [readRole.id], actorId: 'team-owner' })
          const marketing = await access.createTeam({ id: 'team-marketing', name: 'Marketing', description: 'Content review' })
          const design = await access.createTeam({ id: 'team-design', name: 'Design', description: '' })
          expect(await access.changeTeamRoles({ teamId: marketing.id, addRoleIds: [readRole.id], removeRoleIds: [], ...change('team-owner') })).toBe('updated')
          expect(await access.changeTeamRoles({ teamId: design.id, addRoleIds: [readRole.id], removeRoleIds: [], ...change('team-owner') })).toBe('updated')
          expect(await access.changeTeamRoles({ teamId: marketing.id, addRoleIds: [writeRole.id], removeRoleIds: [], ...change('team-manager') })).toBe('forbidden')
          expect(await access.changeTeamMembers({ teamId: marketing.id, addUserIds: ['team-user-one'], removeUserIds: [], ...change('team-manager') })).toBe('updated')
          expect(await access.changeUserTeams({ userId: 'team-user-one', addTeamIds: [design.id], removeTeamIds: [], ...change('team-manager') })).toBe('updated')
          expect(await access.changeUserTeams({ userId: 'team-user-two', addTeamIds: [design.id], removeTeamIds: [], ...change('team-manager') })).toBe('updated')

          const userOne = await access.getUserAuthorization('team-user-one')
          expect(userOne?.roles.map(item => item.id)).toEqual([readRole.id])
          expect(userOne?.effectiveRoleAssignments).toEqual([{ role: readRole, direct: true, teams: [{ id: design.id, name: design.name }, { id: marketing.id, name: marketing.name }] }])
          const userTwo = await access.getUserAuthorization('team-user-two')
          expect(userTwo?.roles).toEqual([])
          expect(userTwo?.effectiveRoleAssignments).toEqual([{ role: readRole, direct: false, teams: [{ id: design.id, name: design.name }] }])
          const secret = crypto.randomUUID()
          const readUsers = (after?: string) => access.listUsers({ window: {
            plan: normalizePagination({ mode: 'cursor', limit: 2, after }), secret, binding: { operation: 'users' },
          } })
          const firstUsers = await readUsers()
          if (!firstUsers.pagination || firstUsers.pagination.mode !== 'cursor') throw new Error('Expected user cursors')
          expect(firstUsers.pagination.total).toBeUndefined()
          const moreUsers = await readUsers(firstUsers.pagination.nav.cursors.next!)
          expect(new Set([...firstUsers.results, ...moreUsers.results].map(row => row.userId)).size).toBe(4)
          expect((await access.listUsers({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined }, roleId: readRole.id, roleAssignment: 'direct' })).results.map(item => item.userId)).toEqual(['team-user-one'])
          expect((await access.listUsers({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined }, roleId: readRole.id, roleAssignment: 'effective' })).results.map(item => item.userId).sort()).toEqual(['team-user-one', 'team-user-two'])
          expect((await access.listUsers({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined }, teamId: design.id })).results.map(item => item.userId).sort()).toEqual(['team-user-one', 'team-user-two'])
          expect((await access.listUsers({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined }, withoutTeams: true })).results.map(item => item.userId).sort()).toEqual(['team-manager', 'team-owner', 'team-user-three'])
          expect(await access.listTeamRoles(marketing.id)).toMatchObject([{ id: readRole.id }])
          expect(await access.listRoleTeams({ roleId: readRole.id, query: 'ign', window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined } })).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id: design.id }] })
          expect(await access.deleteRole(readRole.id)).toBe('assigned')

          expect(await access.changeUserRoleAssignments({ userIds: ['team-user-two'], addRoleIds: [writeRole.id], removeRoleIds: [], actorId: 'team-owner' })).toBe('updated')
          expect((await access.getUserAuthorization('team-user-two'))?.effectiveRoleAssignments.map(item => item.role.id).sort()).toEqual([readRole.id, writeRole.id].sort())
          expect(await access.changeUserRoleAssignments({ userIds: ['team-user-two'], addRoleIds: [], removeRoleIds: [writeRole.id], actorId: 'team-owner' })).toBe('updated')
          expect((await access.getUserAuthorization('team-user-two'))?.effectiveRoleAssignments).toMatchObject([{ role: { id: readRole.id }, direct: false, teams: [{ id: design.id }] }])
          expect(await access.changeUserMemberships({ add: [{ userId: 'team-user-three', teamId: design.id }], remove: [], ...change('team-owner') })).toBe('updated')
          expect(await access.changeUserMemberships({ add: [{ userId: 'team-user-three', teamId: marketing.id }], remove: [{ userId: 'team-user-three', teamId: design.id }], ...change('team-owner') })).toBe('updated')
          expect((await access.getUserProfile('team-user-three'))?.teamMemberships).toEqual([{ id: marketing.id, name: marketing.name }])
          expect(await access.changeUserMemberships({ add: [], remove: [{ userId: 'team-user-three', teamId: marketing.id }], ...change('team-owner') })).toBe('updated')
          expect((await access.getUserProfile('team-user-three'))).toMatchObject({ roles: [], teamMemberships: [], effectiveRoleAssignments: [] })

          const updatedRole = await access.updateRole({ id: readRole.id, expectedVersion: 1, name: 'Content Reader', description: '', permissions: ['documents:read', 'documents:write'], actorId: 'team-owner' })
          if (typeof updatedRole !== 'object' || !updatedRole) throw new Error('Expected successful updatedRole result')
          expect((await access.getUserAuthorization('team-user-two'))?.effectiveRoleAssignments[0]?.role).toMatchObject({ permissions: ['documents:read', 'documents:write'], version: updatedRole.version })
          expect(await access.changeTeamRoles({ teamId: marketing.id, addRoleIds: [], removeRoleIds: [readRole.id], ...change('team-owner') })).toBe('updated')
          expect((await access.getUserAuthorization('team-user-one'))?.effectiveRoleAssignments[0]?.teams).toEqual([{ id: design.id, name: design.name }])
          expect((await access.getUserAuthorization('team-user-two'))?.effectiveRoleAssignments).toHaveLength(1)

          const memberless = await access.createTeam({ id: 'team-empty', name: 'Empty', description: '' })
          expect(await access.listTeamRoles(memberless.id)).toEqual([])
          const multiRoleTeam = await access.createTeam({ id: 'team-multi-role', name: 'Multi role', description: '' })
          expect(await access.changeTeamRoles({ teamId: multiRoleTeam.id, addRoleIds: [readRole.id, writeRole.id], removeRoleIds: [], ...change('team-owner') })).toBe('updated')
          expect(await access.listTeamRoles(multiRoleTeam.id)).toMatchObject([{ id: readRole.id }, { id: writeRole.id }])
          expect(await access.deleteTeam(multiRoleTeam.id)).toBe('deleted')
          expect(await access.deleteTeam(marketing.id)).toBe('deleted')
          expect((await access.getUserAuthorization('team-user-one'))?.roles.map(item => item.id)).toEqual([readRole.id])
          expect(await access.getUserProfile('team-user-two')).toMatchObject({ userId: 'team-user-two', roles: [], effectiveRoleAssignments: [{ role: { id: readRole.id }, teams: [{ id: design.id }] }] })
          expect(Number((await sql`SELECT count(*)::int AS count FROM public.cms_roles WHERE id = ${readRole.id}`)[0]?.count)).toBe(1)
          expect(Number((await sql`SELECT count(*)::int AS count FROM public.cms_users WHERE user_id = 'team-user-two'`)[0]?.count)).toBe(1)
          expect(await access.deleteTeam(design.id)).toBe('deleted')
          expect((await access.getUserAuthorization('team-user-two'))?.effectiveRoleAssignments).toEqual([])
          expect(await access.replaceUserRoles({ userId: 'team-user-one', roleIds: [], actorId: 'team-owner' })).toBe('updated')
          expect(await access.deleteRole(readRole.id)).toBe('deleted')
        } finally { await orm.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('serializes simultaneous membership and team-role grants and checks protected grants', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES
          ('team-lock-owner', 'Super Admin', 'team-lock-owner@example.test', false), ('team-lock-member', 'Member', 'team-lock-member@example.test', false)`
        await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('team-lock-owner', 'first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES ('team-lock-owner', 'Super Admin', ''), ('team-lock-member', 'Member', '')`
        const orm = await createOrm({ url, maxConnections: 4 })
        try {
          const access = postgresAccessControl(databaseOf(orm.em))
          const role = await access.createRole({ id: 'team-lock-role', name: 'Reader', description: '', permissions: ['documents:read'], actorId: 'team-lock-owner' })
          const protectedRole = await access.createRole({ id: 'team-protected-role', name: 'Invalid Super Admin', description: '', permissions: ['access:owner'], actorId: 'team-lock-owner' })
          const team = await access.createTeam({ id: 'team-lock', name: 'Concurrent', description: '' })
          const options = { actorId: 'team-lock-owner', registeredPermissionIds: ['teams:write', 'documents:read', 'access:owner'], protectedPermissionIds: ['access:owner'] }
          expect(await access.changeTeamRoles({ teamId: team.id, addRoleIds: [protectedRole.id], removeRoleIds: [], ...options })).toBe('forbidden')
          const concurrentChanges = [
            () => access.changeTeamRoles({ teamId: team.id, addRoleIds: [role.id], removeRoleIds: [], ...options }),
            () => access.changeTeamMembers({ teamId: team.id, addUserIds: ['team-lock-member'], removeUserIds: [], ...options }),
          ] as const
          const results = await Promise.allSettled(concurrentChanges.map(change => change()))
          for (const [index, result] of results.entries()) {
            if (result.status === 'fulfilled') expect(result.value).toBe('updated')
            else {
              expect((result.reason as { code?: string }).code).toMatch(/^(40001|40P01)$/)
              expect(await concurrentChanges[index]!()).toBe('updated')
            }
          }
          expect((await access.getUserAuthorization('team-lock-member'))?.effectiveRoleAssignments).toMatchObject([{ role: { id: role.id }, direct: false, teams: [{ id: team.id }] }])
          expect(Number((await sql`SELECT count(*)::int AS count FROM public.cms_team_roles WHERE team_id = ${team.id} AND role_id = ${role.id}`)[0]?.count)).toBe(1)
        } finally { await orm.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('persists scoped keys and enforces update, expiry, rotation, revocation and legacy compatibility', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ('key-owner', 'Super Admin', 'keys@example.test', false)`
        await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('key-owner', 'first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES ('key-owner', 'Super Admin', '')`
        const auth = createAuthentication({ databaseUrl: url, baseURL: 'http://127.0.0.1:4178', trustedOrigins: ['http://127.0.0.1:4178'], production: false, logger: () => {} })
        const actorFor = (key: string) => auth.actor(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { 'x-api-key': key } }))
        try {
          // A deployed provider-format key has one admission left in the current window.
          const prior = 'sk_' + crypto.randomUUID().replaceAll('-', '') + 'a'.repeat(16)
          const hash = createHash('sha256').update(prior).digest('base64url')
          await sql`INSERT INTO public.apikey (id, "configId", "referenceId", key, enabled, "createdAt", "updatedAt",
            "rateLimitEnabled", "rateLimitMax", "rateLimitTimeWindow", "requestCount", "lastRequest", permissions, metadata)
            VALUES ('prior','default','key-owner',${hash},true,now(),now(),true,600,60000,599,now(),
              '{"documents":["read"]}','{"models":"*","locales":"*"}')`
          const admissions = await Promise.all([actorFor(prior), actorFor(prior)])
          expect(admissions.map(result => result.status).sort()).toEqual(['ok', 'rate-limited'])
          expect((await actorFor(prior)).status).toBe('rate-limited')
          await sql`UPDATE public.apikey SET "lastRequest" = now() - interval '61 seconds' WHERE id = 'prior'`
          expect((await actorFor(prior)).status).toBe('ok')
          expect(await auth.revokeCredential('prior')).toBe(true)
          expect((await actorFor(prior)).status).toBe('unauthenticated')
          const grants = [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: true }] }]
          const original = await auth.createCredential('key-owner', { kind: 'secret', name: 'editor', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          expect(original.secret).toMatch(/^sk_/)
          const originalActor = await actorFor(original.secret)
          expect(originalActor).toMatchObject({ status: 'ok', actor: {
            type: 'machine', kind: 'secret',
            access: { permissions: ['documents:read'], models: ['articles'], locales: ['en'], fields: grants },
          } })
          const listing = await auth.listCredentials()
          expect(originalActor.status).toBe('ok')
          const keyId = originalActor.status === 'ok' ? originalActor.actor.id.slice(4) : ''
          expect(originalActor.status === 'ok' ? originalActor.actor.id : '').toMatch(/^key:/)
          const listed = listing.find(item => item.id === keyId)
          expect(listed).toMatchObject({ kind: 'secret', name: 'editor', fieldGrants: grants, status: 'active' })
          expect(listed?.prefix).toMatch(/^sk_/)
          expect(listed?.prefix?.length).toBeLessThan(original.secret.length)
          expect(listed).not.toHaveProperty('secret')

          expect(await auth.updateCredential(keyId, { name: 'editor updated', expiresInDays: 1,
            permissions: ['documents:read', 'documents:write'], models: ['articles'], locales: ['en'],
            fieldGrants: [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: false }] }] })).toBe(true)
          expect(await actorFor(original.secret)).toMatchObject({ status: 'ok', actor: {
            access: { permissions: ['documents:read', 'documents:write'], fields: [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: false }] }] },
          } })

          const rotated = await auth.rotateCredential(keyId)
          if (typeof rotated !== 'object' || !rotated) throw new Error('Expected successful rotated result')
          expect(rotated.secret).toMatch(/^sk_/)
          expect(await actorFor(original.secret)).toMatchObject({ status: 'unauthenticated' })
          expect(await actorFor(rotated.secret)).toMatchObject({ status: 'ok', actor: {
            access: { permissions: ['documents:read', 'documents:write'], fields: [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: false }] }] },
          } })
          expect(await auth.revokeCredential(rotated.id)).toBe(true)
          expect(await actorFor(rotated.secret)).toMatchObject({ status: 'unauthenticated' })

          const concurrent = await auth.createCredential('key-owner', { kind: 'secret', name: 'concurrent', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          const rotations = await Promise.all([auth.rotateCredential(concurrent.id), auth.rotateCredential(concurrent.id)])
          expect(rotations.filter(result => typeof result === 'object')).toHaveLength(1)
          expect(rotations.filter(result => result === 'busy' || result === undefined)).toHaveLength(1)
          expect(await actorFor(concurrent.secret)).toMatchObject({ status: 'unauthenticated' })
          const [activeReplacements] = await sql`SELECT count(*)::int AS count FROM public.apikey
            WHERE enabled = true AND name = 'concurrent' AND id <> ${concurrent.id}`
          expect(Number(activeReplacements?.count)).toBe(1)

          const shortLived = await auth.createCredential('key-owner', { kind: 'secret', name: 'short-lived', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          await sql`UPDATE public.apikey SET "expiresAt" = now() + interval '12 hours' WHERE id = ${shortLived.id}`
          const shortRotation = await auth.rotateCredential(shortLived.id)
          if (typeof shortRotation !== 'object' || !shortRotation) throw new Error('Expected successful shortRotation result')
          expect(shortRotation.secret).toMatch(/^sk_/)
          expect(await actorFor(shortLived.secret)).toMatchObject({ status: 'unauthenticated' })
          expect(await actorFor(shortRotation.secret)).toMatchObject({ status: 'ok', actor: { access: { permissions: ['documents:read'] } } })
          const [shortExpiry] = await sql`SELECT "expiresAt" FROM public.apikey WHERE id = ${shortRotation.id}`
          expect(new Date(String(shortExpiry?.expiresAt)).getTime() - Date.now()).toBeGreaterThan(11 * 60 * 60 * 1000)
          expect(new Date(String(shortExpiry?.expiresAt)).getTime() - Date.now()).toBeLessThanOrEqual(12 * 60 * 60 * 1000)

          const legacy = await auth.createCredential('key-owner', { kind: 'secret', name: 'legacy', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          await sql`UPDATE public.apikey SET metadata = ${JSON.stringify({ models: ['articles'], locales: ['en'] })} WHERE id = ${legacy.id}`
          expect(await actorFor(legacy.secret)).toMatchObject({ status: 'ok', actor: {
            type: 'machine', kind: 'secret', id: `key:${legacy.id}`, access: { permissions: ['documents:read'], models: ['articles'], locales: ['en'] },
          } })
          expect((await auth.listCredentials()).find(item => item.id === legacy.id)?.fieldGrants).toBeUndefined()

          const expiring = await auth.createCredential('key-owner', { kind: 'secret', name: 'expiring', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          await sql`UPDATE public.apikey SET "expiresAt" = now() - interval '1 second' WHERE id = ${expiring.id}`
          expect((await auth.listCredentials()).find(item => item.id === expiring.id)?.status).toBe('expired')
          expect(await auth.updateCredential(expiring.id, { name: 'resurrected', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })).toBe(false)
          expect(await actorFor(expiring.secret)).toMatchObject({ status: 'unauthenticated' })
          expect((await auth.listCredentials()).some(item => item.id === expiring.id)).toBe(false)
        } finally { await auth.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('migrates existing identities, composes role assignments and checks versions atomically', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES
          ('owner-user', 'Super Admin', 'owner@example.test', false),
          ('editor-user', 'Editor', 'editor@example.test', false)`
        await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('owner-user', 'first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES
          ('owner-user', 'Super Admin', ''), ('editor-user', 'Editor', '')`

        const orm = await createOrm({ url, maxConnections: 1 })
        try {
          const access = postgresAccessControl(databaseOf(orm.em))
          const editor = await access.createRole({ id: 'editor-role', name: 'Editor', description: 'Draft edits', permissions: ['documents:read', 'documents:write'], actorId: 'owner-user' })
          const publisher = await access.createRole({ id: 'publisher-role', name: 'Publisher', description: '', permissions: ['publication:publish'], actorId: 'owner-user' })
          expect((await access.listRoles()).map(role => role.id)).toEqual(['editor-role', 'publisher-role'])
          expect(await access.updateRole({ id: editor.id, expectedVersion: 1, name: 'Senior editor', description: '', permissions: ['documents:read'], actorId: 'owner-user' })).toMatchObject({ version: 2, name: 'Senior editor' })
          expect(await access.updateRole({ id: editor.id, expectedVersion: 1, name: 'Stale', description: '', permissions: [], actorId: 'owner-user' })).toBe('conflict')
          expect(await access.replaceUserRoles({ userId: 'editor-user', roleIds: [editor.id, publisher.id], actorId: 'owner-user' })).toBe('updated')
          expect((await access.getUserAuthorization('editor-user'))?.roles.map(role => role.id)).toEqual(['publisher-role', 'editor-role'])
          expect(await access.listRoleMembers(publisher.id)).toEqual([{ id: 'editor-user', name: 'Editor', email: 'editor@example.test' }])
          expect(await access.deleteRole(publisher.id)).toBe('assigned')
          expect((await access.getUserAuthorization('owner-user'))?.superAdmin).toBe(true)
          expect(await access.getUserProfile('owner-user')).toMatchObject({ firstName: 'Super Admin', superAdmin: true, version: 1 })
          expect(await access.updateOwnUserProfile({ userId: 'owner-user', expectedVersion: 1, firstName: 'Super Admin', lastName: 'One', profile: { title: 'Founder' } })).toMatchObject({ name: 'Super Admin One', profile: { title: 'Founder' }, superAdmin: true, version: 2 })
          expect(await access.updateUser({ userId: 'owner-user', expectedVersion: 2, firstName: 'Changed', lastName: 'Super Admin', profile: {}, actorId: 'owner-user' })).toBe('protected-super-admin')
          expect((await access.listUsers({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined }, query: 'editor@example.test' })).results).toMatchObject([
            { userId: 'editor-user', firstName: 'Editor', status: 'active', superAdmin: false, roles: [{ id: 'publisher-role' }, { id: 'editor-role' }] },
          ])
          expect(await access.listEligibleUsers({ query: 'editor@example.test', limit: 10 })).toEqual([{ id: 'editor-user', name: 'Editor', email: 'editor@example.test' }])
          const updated = await access.updateUser({ userId: 'editor-user', expectedVersion: 1, firstName: 'Alex', lastName: 'Editor', profile: { title: 'Reviewer' }, actorId: 'owner-user' })
          expect(updated).toMatchObject({ firstName: 'Alex', lastName: 'Editor', name: 'Alex Editor', profile: { title: 'Reviewer' }, version: 2 })
          expect(await access.updateOwnUserProfile({ userId: 'editor-user', expectedVersion: 2, firstName: 'Alex', lastName: 'Editor', profile: { title: 'Author' } })).toMatchObject({ profile: { title: 'Author' }, version: 3 })
          expect(await access.updateUser({ userId: 'editor-user', expectedVersion: 1, firstName: 'Stale', lastName: '', profile: {}, actorId: 'owner-user' })).toBe('conflict')
          expect(await access.setUserStatus({ userId: 'editor-user', expectedVersion: 3, status: 'inactive', actorId: 'owner-user' })).toMatchObject({ status: 'inactive', version: 4 })
          expect(await access.updateOwnUserProfile({ userId: 'editor-user', expectedVersion: 4, firstName: 'Alex', lastName: 'Editor', profile: {} })).toBe('not-found')
          expect((await access.getUserAuthorization('editor-user'))?.status).toBe('inactive')
          expect((await access.listEligibleUsers({ limit: 10 })).map(user => user.id)).toEqual(['owner-user'])
          expect(await access.setUserStatus({ userId: 'owner-user', expectedVersion: 1, status: 'inactive', actorId: 'owner-user' })).toBe('protected-super-admin')
          expect(await access.replaceUserRoles({ userId: 'owner-user', roleIds: [], actorId: 'owner-user' })).toBe('protected-super-admin')
          expect(await access.replaceUserRoles({ userId: 'editor-user', roleIds: [], actorId: 'owner-user' })).toBe('updated')
          const firstDigest = new Uint8Array(32).fill(11)
          const secondDigest = new Uint8Array(32).fill(22)
          const expiry = new Date(Date.now() + 86_400_000).toISOString()
          const invitedTeam = await access.createTeam({ id: 'invite-team', name: 'Invited team', description: '' })
          expect(await access.createInvitation({ id: 'invite-old', email: 'invitee@example.test', roleIds: [editor.id], teamIds: [], tokenDigest: firstDigest, expiresAt: expiry, actorId: 'owner-user' })).toMatchObject({ status: 'pending', roleIds: [editor.id] })
          expect(await access.createInvitation({ id: 'invite-new', email: 'invitee@example.test', roleIds: [editor.id], teamIds: [invitedTeam.id], tokenDigest: secondDigest, expiresAt: expiry, actorId: 'owner-user' })).toMatchObject({ status: 'pending', teamIds: [invitedTeam.id] })
          expect((await access.inspectInvitation(firstDigest))?.status).toBe('revoked')
          const auth = createAuthentication({ databaseUrl: url, baseURL: 'http://127.0.0.1:4178', trustedOrigins: ['http://127.0.0.1:4178'], production: false, logger: () => {} })
          try {
            expect((await auth.handle(new Request('http://127.0.0.1:4178/api/auth/sign-up/email', { method: 'POST' }), '127.0.0.1')).status).toBe(404)
            const password = 'Invited Test Password 2026!'
            const userId = await auth.establishInvitedAccount({ email: 'invitee@example.test', firstName: 'Invited', lastName: 'Writer', password })
            expect(await access.acceptInvitation({ tokenDigest: secondDigest, userId, firstName: 'Invited', lastName: 'Writer' })).toMatchObject({ status: 'accepted', acceptedAt: expect.any(String) })
            expect((await access.getUserAuthorization(userId))?.roles.map(role => role.id)).toEqual([editor.id])
            expect((await access.getUserProfile(userId))?.teamMemberships).toEqual([{ id: invitedTeam.id, name: invitedTeam.name }])
            expect(await access.acceptInvitation({ tokenDigest: secondDigest, userId, firstName: 'Invited', lastName: 'Writer' })).toBe('already-accepted')
            const signedIn = await auth.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', { method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'invitee@example.test', password }) }), '127.0.0.1')
            expect(signedIn.status).toBe(200)
            const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
            expect((await auth.actor(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { cookie } }))).status).toBe('forbidden')
            expect((await auth.humanActor(new Request('http://127.0.0.1:4178/api/admin/bootstrap', { headers: { cookie } }))).status).toBe('forbidden')
            expect(await auth.sessionIdentity(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { cookie } }))).toMatchObject({ status: 'ok', user: { id: userId, email: 'invitee@example.test' } })
            expect(Number((await sql`SELECT count(*)::int AS count FROM public."session" WHERE "userId" = ${userId}`)[0]?.count)).toBeGreaterThan(0)
            const sessions = await auth.listUserSessions(userId)
            expect(sessions.length).toBeGreaterThan(0)
            expect(sessions[0]).not.toHaveProperty('token')
            expect(await auth.revokeUserSession(userId, sessions[0]!.id)).toBe(true)
            expect(await auth.listUserSessions(userId)).toHaveLength(0)
            const signedInAgain = await auth.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', { method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'invitee@example.test', password }) }), '127.0.0.1')
            expect(signedInAgain.status).toBe(200)
            await auth.revokeUserSessions(userId)
            expect(Number((await sql`SELECT count(*)::int AS count FROM public."session" WHERE "userId" = ${userId}`)[0]?.count)).toBe(0)
          } finally { await auth.close() }
          expect((await access.listInvitations({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined }, status: 'revoked' })).results.map(invite => invite.id)).toEqual(['invite-old'])
          const temporary = await access.createRole({ id: 'temporary-role', name: 'Temporary', description: '', permissions: [], actorId: 'owner-user' })
          const pendingDigest = new Uint8Array(32).fill(33)
          const pendingTeam = await access.createTeam({ id: 'pending-team', name: 'Pending team', description: '' })
          await access.createInvitation({ id: 'invite-pending-role', email: 'pending@example.test', roleIds: [temporary.id], teamIds: [pendingTeam.id], tokenDigest: pendingDigest, expiresAt: expiry, actorId: 'owner-user' })
          expect(await access.deleteTeam(pendingTeam.id)).toBe('pending-invitation')
          expect(await access.deleteRole(temporary.id)).toBe('assigned')
          expect(await access.revokeInvitation('invite-pending-role')).toBe('revoked')
          expect(await access.deleteRole(temporary.id)).toBe('deleted')
          expect(await access.deleteRole(publisher.id)).toBe('deleted')
        } finally { await orm.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)
})

test('personal table perspectives isolate identities and enforce revisions', async () => {
  const migrations = await migrationFolder(undefined, true)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: migrations.folder })
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES
        ('perspective-one', 'First Editor', 'perspective-one@example.test', false),
        ('perspective-two', 'Second Editor', 'perspective-two@example.test', false)`
      const auth = createAuthentication({ databaseUrl: url, baseURL: 'http://127.0.0.1:4173', trustedOrigins: ['http://127.0.0.1:4173'], production: false, logger: () => {} })
      try {
        const scope = 'content.collection.articles'
        const preference = { version: 1, items: [{ id: 'my-view', name: 'My view',
          columns: { order: ['title'], visibility: { title: true }, widths: { title: 220 } },
          filters: {}, filterExpression: [{ field: 'title', operator: 'contains', value: 'A' },
            { field: 'title', operator: 'contains', value: 'B', join: 'or' }], sorting: { id: 'title', desc: false },
        }] } as const
        expect(await auth.layouts.saveTable(scope, 'perspective-one', preference, null)).toEqual({ revision: 1, preference })
        expect(await auth.layouts.getTable(scope, 'perspective-one')).toEqual({ revision: 1, preference })
        expect(await auth.layouts.getTable(scope, 'perspective-two')).toEqual({ revision: null, preference: { version: 1, items: [] } })
        expect(await auth.layouts.saveTable(scope, 'perspective-one', preference, null)).toBe('conflict')
        const empty = { version: 1, items: [] } as const
        expect(await auth.layouts.saveTable(scope, 'perspective-one', empty, 1)).toEqual({ revision: 2, preference: empty })
        expect(await auth.layouts.saveTable(scope, 'perspective-one', preference, 1)).toBe('conflict')
        expect(await auth.layouts.getTable(scope, 'perspective-one')).toEqual({ revision: 2, preference: empty })

        const first = 'perspective-one'
        const second = 'perspective-two'
        const base = { version: 1, zones: { main: ['title'] }, hidden: [] } as const
        const custom = { ...base, hidden: ['summary'] }
        expect(await auth.layouts.get(scope, first)).toEqual({})
        expect(await auth.layouts.saveProject(scope, first, base, null)).toEqual({ preference: base, revision: 1 })
        expect(await auth.layouts.saveProject(scope, second, custom, null)).toBe('conflict')
        const personal = await auth.layouts.savePersonal(scope, first, custom)
        expect(personal).toEqual({ preference: custom, revision: 1 })
        const project = { preference: base, revision: 1 }
        expect(await auth.layouts.get(scope, first)).toEqual({ project, personal })
        expect(await auth.layouts.get(scope, second)).toEqual({ project })

        const writers = await Promise.all([
          auth.layouts.saveProject(scope, first, custom, 1),
          auth.layouts.saveProject(scope, second, base, 1),
        ])
        expect(writers.filter(result => result === 'conflict')).toHaveLength(1)
        const winner = { preference: writers[0] === 'conflict' ? base : custom, revision: 2 }
        expect(await auth.layouts.deleteProject(scope, 1)).toBe('conflict')
        expect(await auth.layouts.get(scope, second)).toEqual({ project: winner })
        expect(await auth.layouts.savePersonal(scope, first, base)).toEqual({ preference: base, revision: 2 })
        await sql`UPDATE public.layout_preference SET payload = '{"version":99}'::jsonb WHERE scope = ${scope} AND "userId" = ${first}`
        expect(await auth.layouts.get(scope, first)).toEqual({ project: winner })
        await auth.layouts.deletePersonal(scope, first)
        expect(await auth.layouts.savePersonal(scope, first, custom)).toEqual(personal)
        expect(await auth.layouts.deleteProject(scope, 2)).toBe('ok')
        expect(await auth.layouts.get(scope, first)).toEqual({ personal })
        expect(await auth.layouts.get(scope, second)).toEqual({})
        expect(await auth.layouts.getTable(scope, first)).toEqual({ revision: 2, preference: empty })
      } finally { await auth.close() }
    })
  } finally { await migrations.dispose() }
}, 180_000)

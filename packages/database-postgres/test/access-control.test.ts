import { describe, expect, test } from 'bun:test'
import { migrate } from '../src/migrations.js'
import { postgresAccessControl } from '../src/access-control.js'
import { createAuthentication } from '../src/authentication.js'
import { createOrm, databaseOf } from '../src/orm/index.js'
import { migrationFolder, withDatabase } from './support.js'

describe('native access-control persistence', () => {
  test('persists searchable team memberships independently of user roles and preserves users and roles on deletion', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES
          ('team-user-one', 'Avery One', 'avery@example.test', false),
          ('team-user-two', 'Blair Two', 'blair@example.test', false)`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES
          ('team-user-one', 'Avery', 'One'), ('team-user-two', 'Blair', 'Two')`
        const orm = await createOrm({ url, maxConnections: 1 })
        try {
          const access = postgresAccessControl(databaseOf(orm.em))
          const role = await access.createRole({ id: 'team-independent-role', name: 'Editor', description: '', permissions: ['documents:read'], actorId: 'team-user-one' })
          await access.replaceUserRoles({ userId: 'team-user-one', roleIds: [role.id], actorId: 'team-user-one' })
          const created = await access.createTeam({ id: 'team-editors', name: 'Editors', description: 'Content review' })
          expect(created).toMatchObject({ name: 'Editors', memberCount: 0, version: 1 })
          expect(await access.changeTeamMembers({ teamId: created.id, addUserIds: ['team-user-one', 'team-user-two'], removeUserIds: [] })).toBe('updated')
          expect(await access.listTeams({ query: 'review', page: 1, limit: 10 })).toMatchObject({ total: 1, teams: [{ id: created.id, memberCount: 2 }] })
          expect(await access.listTeamMembers({ teamId: created.id, query: 'avery', page: 1, limit: 10 })).toMatchObject({ total: 1, members: [{ userId: 'team-user-one' }] })
          expect(await access.listUserTeams({ userId: 'team-user-two', query: 'edit', page: 1, limit: 10 })).toMatchObject({ total: 1, teams: [{ id: created.id }] })
          expect((await access.getUserAuthorization('team-user-two'))?.roles).toEqual([])
          expect((await access.getUserAuthorization('team-user-one'))?.roles.map(item => item.id)).toEqual([role.id])
          expect(await access.updateTeam({ id: created.id, expectedVersion: 1, name: 'Editorial', description: '' })).toMatchObject({ name: 'Editorial', memberCount: 2, version: 2 })
          expect(await access.updateTeam({ id: created.id, expectedVersion: 1, name: 'Stale', description: '' })).toBe('conflict')
          expect(await access.deleteTeam(created.id)).toBe('deleted')
          expect(await access.getUserProfile('team-user-one')).toMatchObject({ userId: 'team-user-one', roles: [{ id: role.id }] })
          expect(await access.getUserProfile('team-user-two')).toMatchObject({ userId: 'team-user-two', roles: [] })
          expect(Number((await sql`SELECT count(*)::int AS count FROM public.cms_team_members WHERE team_id = ${created.id}`)[0]?.count)).toBe(0)
        } finally { await orm.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('persists scoped keys and enforces update, expiry, rotation, revocation and legacy compatibility', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: migrations.folder })
        await sql`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ('key-owner', 'Owner', 'keys@example.test', false)`
        await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('key-owner', 'first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES ('key-owner', 'Owner', '')`
        const auth = createAuthentication({ databaseUrl: url, baseURL: 'http://127.0.0.1:4178', trustedOrigins: ['http://127.0.0.1:4178'], production: false, logger: () => {} })
        const principalFor = (key: string) => auth.principal(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { 'x-api-key': key } }))
        try {
          const grants = [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: true }] }]
          const original = await auth.createCredential('key-owner', { kind: 'secret', name: 'editor', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          expect(original.secret).toMatch(/^sk_/)
          const originalPrincipal = await principalFor(original.secret)
          expect(originalPrincipal).toMatchObject({ status: 'ok', principal: {
            type: 'machine', kind: 'secret', id: expect.stringMatching(/^key:/),
            access: { permissions: ['documents:read'], models: ['articles'], locales: ['en'], fields: grants },
          } })
          const listing = await auth.listCredentials()
          expect(originalPrincipal.status).toBe('ok')
          const keyId = originalPrincipal.status === 'ok' ? originalPrincipal.principal.id.slice(4) : ''
          const listed = listing.find(item => item.id === keyId)
          expect(listed).toMatchObject({ kind: 'secret', prefix: 'sk_', name: 'editor', fieldGrants: grants, status: 'active' })
          expect(listed).not.toHaveProperty('secret')

          expect(await auth.updateCredential(keyId, { name: 'editor updated', expiresInDays: 1,
            permissions: ['documents:read', 'documents:write'], models: ['articles'], locales: ['en'],
            fieldGrants: [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: false }] }] })).toBe(true)
          expect(await principalFor(original.secret)).toMatchObject({ status: 'ok', principal: {
            access: { permissions: ['documents:read', 'documents:write'], fields: [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: false }] }] },
          } })

          const rotated = await auth.rotateCredential(keyId)
          expect(rotated?.secret).toMatch(/^sk_/)
          expect(await principalFor(original.secret)).toMatchObject({ status: 'unauthenticated' })
          expect(await principalFor(rotated!.secret)).toMatchObject({ status: 'ok', principal: {
            access: { permissions: ['documents:read', 'documents:write'], fields: [{ model: 'articles', fields: [{ path: 'profile', read: true, write: true }, { path: 'profile.name', read: true, write: false }] }] },
          } })
          expect(await auth.revokeCredential(rotated!.id)).toBe(true)
          expect(await principalFor(rotated!.secret)).toMatchObject({ status: 'unauthenticated' })

          const concurrent = await auth.createCredential('key-owner', { kind: 'secret', name: 'concurrent', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          const rotations = await Promise.all([auth.rotateCredential(concurrent.id), auth.rotateCredential(concurrent.id)])
          expect(rotations.filter(result => typeof result === 'object')).toHaveLength(1)
          expect(rotations.filter(result => result === 'busy' || result === undefined)).toHaveLength(1)
          expect(await principalFor(concurrent.secret)).toMatchObject({ status: 'unauthenticated' })
          const [activeReplacements] = await sql`SELECT count(*)::int AS count FROM apikey
            WHERE enabled = true AND name = 'concurrent' AND id <> ${concurrent.id}`
          expect(Number(activeReplacements?.count)).toBe(1)

          const shortLived = await auth.createCredential('key-owner', { kind: 'secret', name: 'short-lived', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          await sql`UPDATE apikey SET "expiresAt" = now() + interval '12 hours' WHERE id = ${shortLived.id}`
          const shortRotation = await auth.rotateCredential(shortLived.id)
          expect(shortRotation?.secret).toMatch(/^sk_/)
          expect(await principalFor(shortLived.secret)).toMatchObject({ status: 'unauthenticated' })
          expect(await principalFor(shortRotation!.secret)).toMatchObject({ status: 'ok', principal: { access: { permissions: ['documents:read'] } } })
          const [shortExpiry] = await sql`SELECT "expiresAt" FROM apikey WHERE id = ${shortRotation!.id}`
          expect(new Date(String(shortExpiry?.expiresAt)).getTime() - Date.now()).toBeGreaterThan(11 * 60 * 60 * 1000)
          expect(new Date(String(shortExpiry?.expiresAt)).getTime() - Date.now()).toBeLessThanOrEqual(12 * 60 * 60 * 1000)

          const legacy = await auth.createCredential('key-owner', { kind: 'secret', name: 'legacy', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          await sql`UPDATE apikey SET metadata = ${JSON.stringify({ models: ['articles'], locales: ['en'] })} WHERE id = ${legacy.id}`
          expect(await principalFor(legacy.secret)).toMatchObject({ status: 'ok', principal: {
            type: 'machine', kind: 'secret', id: `key:${legacy.id}`, access: { permissions: ['documents:read'], models: ['articles'], locales: ['en'] },
          } })
          expect((await auth.listCredentials()).find(item => item.id === legacy.id)?.fieldGrants).toBeUndefined()

          const expiring = await auth.createCredential('key-owner', { kind: 'secret', name: 'expiring', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })
          await sql`UPDATE apikey SET "expiresAt" = now() - interval '1 second' WHERE id = ${expiring.id}`
          expect((await auth.listCredentials()).find(item => item.id === expiring.id)?.status).toBe('expired')
          expect(await auth.updateCredential(expiring.id, { name: 'resurrected', expiresInDays: 1,
            permissions: ['documents:read'], models: ['articles'], locales: ['en'], fieldGrants: grants })).toBe(false)
          expect(await principalFor(expiring.secret)).toMatchObject({ status: 'unauthenticated' })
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
        await sql`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES
          ('owner-user', 'Owner', 'owner@example.test', false),
          ('editor-user', 'Editor', 'editor@example.test', false)`
        await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('owner-user', 'first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES
          ('owner-user', 'Owner', ''), ('editor-user', 'Editor', '')`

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
          expect((await access.getUserAuthorization('owner-user'))?.owner).toBe(true)
          expect(await access.getUserProfile('owner-user')).toMatchObject({ firstName: 'Owner', owner: true, version: 1 })
          expect(await access.updateOwnUserProfile({ userId: 'owner-user', expectedVersion: 1, firstName: 'Owner', lastName: 'One', profile: { title: 'Founder' } })).toMatchObject({ name: 'Owner One', profile: { title: 'Founder' }, owner: true, version: 2 })
          expect(await access.updateUser({ userId: 'owner-user', expectedVersion: 2, firstName: 'Changed', lastName: 'Owner', profile: {}, actorId: 'owner-user' })).toBe('protected-owner')
          expect((await access.listUsers({ page: 1, limit: 10, query: 'editor@example.test' })).users).toMatchObject([
            { userId: 'editor-user', firstName: 'Editor', status: 'active', owner: false, roles: [{ id: 'publisher-role' }, { id: 'editor-role' }] },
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
          expect(await access.setUserStatus({ userId: 'owner-user', expectedVersion: 1, status: 'inactive', actorId: 'owner-user' })).toBe('protected-owner')
          expect(await access.replaceUserRoles({ userId: 'owner-user', roleIds: [], actorId: 'owner-user' })).toBe('protected-owner')
          expect(await access.replaceUserRoles({ userId: 'editor-user', roleIds: [], actorId: 'owner-user' })).toBe('updated')
          const firstDigest = new Uint8Array(32).fill(11)
          const secondDigest = new Uint8Array(32).fill(22)
          const expiry = new Date(Date.now() + 86_400_000).toISOString()
          expect(await access.createInvitation({ id: 'invite-old', email: 'invitee@example.test', roleIds: [editor.id], tokenDigest: firstDigest, expiresAt: expiry, actorId: 'owner-user' })).toMatchObject({ status: 'pending', roleIds: [editor.id] })
          expect(await access.createInvitation({ id: 'invite-new', email: 'invitee@example.test', roleIds: [editor.id], tokenDigest: secondDigest, expiresAt: expiry, actorId: 'owner-user' })).toMatchObject({ status: 'pending' })
          expect((await access.inspectInvitation(firstDigest))?.status).toBe('revoked')
          const auth = createAuthentication({ databaseUrl: url, baseURL: 'http://127.0.0.1:4178', trustedOrigins: ['http://127.0.0.1:4178'], production: false, logger: () => {} })
          try {
            expect((await auth.handle(new Request('http://127.0.0.1:4178/api/auth/sign-up/email', { method: 'POST' }), '127.0.0.1')).status).toBe(404)
            const password = 'Invited Test Password 2026!'
            const userId = await auth.establishInvitedAccount({ email: 'invitee@example.test', firstName: 'Invited', lastName: 'Writer', password })
            expect(await access.acceptInvitation({ tokenDigest: secondDigest, userId, firstName: 'Invited', lastName: 'Writer' })).toMatchObject({ status: 'accepted', acceptedAt: expect.any(String) })
            expect((await access.getUserAuthorization(userId))?.roles.map(role => role.id)).toEqual([editor.id])
            expect(await access.acceptInvitation({ tokenDigest: secondDigest, userId, firstName: 'Invited', lastName: 'Writer' })).toBe('already-accepted')
            const signedIn = await auth.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', { method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'invitee@example.test', password }) }), '127.0.0.1')
            expect(signedIn.status).toBe(200)
            const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
            expect((await auth.principal(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { cookie } }))).status).toBe('forbidden')
            expect((await auth.humanPrincipal(new Request('http://127.0.0.1:4178/api/admin/bootstrap', { headers: { cookie } }))).status).toBe('forbidden')
            expect(await auth.sessionIdentity(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { cookie } }))).toMatchObject({ status: 'ok', user: { id: userId, email: 'invitee@example.test' } })
            expect(Number((await sql`SELECT count(*)::int AS count FROM auth."session" WHERE "userId" = ${userId}`)[0]?.count)).toBeGreaterThan(0)
            const sessions = await auth.listUserSessions(userId)
            expect(sessions.length).toBeGreaterThan(0)
            expect(sessions[0]).not.toHaveProperty('token')
            expect(await auth.revokeUserSession(userId, sessions[0]!.id)).toBe(true)
            expect(await auth.listUserSessions(userId)).toHaveLength(0)
            const signedInAgain = await auth.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', { method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'invitee@example.test', password }) }), '127.0.0.1')
            expect(signedInAgain.status).toBe(200)
            await auth.revokeUserSessions(userId)
            expect(Number((await sql`SELECT count(*)::int AS count FROM auth."session" WHERE "userId" = ${userId}`)[0]?.count)).toBe(0)
          } finally { await auth.close() }
          expect((await access.listInvitations({ page: 1, limit: 10, status: 'revoked' })).invitations.map(invite => invite.id)).toEqual(['invite-old'])
          const temporary = await access.createRole({ id: 'temporary-role', name: 'Temporary', description: '', permissions: [], actorId: 'owner-user' })
          const pendingDigest = new Uint8Array(32).fill(33)
          await access.createInvitation({ id: 'invite-pending-role', email: 'pending@example.test', roleIds: [temporary.id], tokenDigest: pendingDigest, expiresAt: expiry, actorId: 'owner-user' })
          expect(await access.deleteRole(temporary.id)).toBe('assigned')
          expect(await access.revokeInvitation('invite-pending-role')).toBe('revoked')
          expect(await access.deleteRole(temporary.id)).toBe('deleted')
          expect(await access.deleteRole(publisher.id)).toBe('deleted')
        } finally { await orm.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)
})

import { describe, expect, test } from 'bun:test'
import { migrate } from '../src/migrations.js'
import { postgresAccessControl } from '../src/access-control.js'
import { createOrm, databaseOf } from '../src/orm/index.js'
import { migrationFolder, withDatabase } from './support.js'

describe('native access-control persistence', () => {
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
          expect((await access.listUsers({ page: 1, limit: 10, query: 'editor@example.test' })).users).toMatchObject([
            { userId: 'editor-user', firstName: 'Editor', status: 'active', owner: false, roles: [{ id: 'publisher-role' }, { id: 'editor-role' }] },
          ])
          expect(await access.listEligibleUsers({ query: 'editor@example.test', limit: 10 })).toEqual([{ id: 'editor-user', name: 'Editor', email: 'editor@example.test' }])
          const updated = await access.updateUser({ userId: 'editor-user', expectedVersion: 1, firstName: 'Alex', lastName: 'Editor', profile: { title: 'Reviewer' }, actorId: 'owner-user' })
          expect(updated).toMatchObject({ firstName: 'Alex', lastName: 'Editor', name: 'Alex Editor', profile: { title: 'Reviewer' }, version: 2 })
          expect(await access.updateUser({ userId: 'editor-user', expectedVersion: 1, firstName: 'Stale', lastName: '', profile: {}, actorId: 'owner-user' })).toBe('conflict')
          expect(await access.setUserStatus({ userId: 'editor-user', expectedVersion: 2, status: 'inactive', actorId: 'owner-user' })).toMatchObject({ status: 'inactive', version: 3 })
          expect((await access.getUserAuthorization('editor-user'))?.status).toBe('inactive')
          expect((await access.listEligibleUsers({ limit: 10 })).map(user => user.id)).toEqual(['owner-user'])
          expect(await access.setUserStatus({ userId: 'owner-user', expectedVersion: 1, status: 'inactive', actorId: 'owner-user' })).toBe('protected-owner')
          expect(await access.replaceUserRoles({ userId: 'owner-user', roleIds: [], actorId: 'owner-user' })).toBe('protected-owner')
          expect(await access.replaceUserRoles({ userId: 'editor-user', roleIds: [], actorId: 'owner-user' })).toBe('updated')
          expect(await access.deleteRole(publisher.id)).toBe('deleted')
        } finally { await orm.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)
})

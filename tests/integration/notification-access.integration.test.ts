import { expect, test } from 'vite-plus/test'
import { Notification } from 'aonida'
import { createAppServices, actorOperationContext } from 'aonida/internal'
import type { NotificationPage, NotificationResource } from 'aonida'
import { createAdminAPI } from '../../packages/aonida/src/api/admin-api.js'
import type { AdminAuthentication } from '../../packages/modules/auth/authentication.js'
import { postgres, migrate } from 'aonida/database/postgres'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('notification routes apply current document, locale, comment and team grants before reading or mutating', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    for (const id of ['inbox-owner', 'inbox-user', 'inbox-peer']) {
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${id}, ${id}, ${`${id}@example.test`}, true)`
      await sql`INSERT INTO public.cms_users (user_id) VALUES (${id})`
    }
    await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('inbox-owner', 'first-administrator')`
    const requestFailures: unknown[] = []
    const runtime = await createAppServices({
      models: [{ id: 'categories', lifecycle: { drafts: true, revisions: true }, localization: 'field', fields: [
        { name: 'identifier', type: 'text', localized: false }, { name: 'name', type: 'text', localized: true },
      ], access: { read: ({ locale }) => locale === 'en' && { identifier: { eq: 'shown' } } } }],
      logger: entry => { if (entry.level === 'error') requestFailures.push(entry) },
      modules: [{ name: 'fixture', notifications: [Notification({
        name: 'fixture.notice', category: 'fixture.notice', channels: ['inApp'], messageKey: 'fixture.notice',
        validate: (value): value is Record<string, never> => Boolean(value && typeof value === 'object' && !Object.keys(value).length),
      })] }],
      database: postgres({ url, maxConnections: 2 }),
    })
    const authentication: Pick<AdminAuthentication, 'actor' | 'sessionIdentity'> = {
      actor: async (request: Request) => request.headers.get('x-fixture-user') === 'inbox-owner'
        ? { status: 'ok', actor: { type: 'user', id: 'user:inbox-owner', name: 'Owner', email: 'inbox-owner@example.test', superAdmin: true, permissions: [] }, setCookies: [] }
        : { status: 'forbidden' },
      sessionIdentity: async (request: Request) => {
        const id = request.headers.get('x-fixture-user') ?? 'inbox-user'
        return { status: 'ok', user: { id, name: id, email: `${id}@example.test` }, setCookies: [] }
      },
    }
    const app = createAdminAPI(runtime, { authentication: authentication as AdminAuthentication, allowLocalMutations: true,
      runRequest: (actor, source, work) => actor
        ? runtime.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
        : Promise.reject(new Error('Fixture request has no authenticated actor.')),
      comments: (_request, actor) => ({
      actor: { id: actor.id, name: actor.name }, allows: () => true,
      mentionable: async () => (await runtime.accessManagement.lookupActiveUsers()).map(user => ({ id: `user:${user.id}`, name: user.name })),
    }) })
    const request = (path = '', body?: object, user = 'inbox-user') => app.request(`http://localhost/api/admin/notifications${path}`, {
      headers: { host: 'localhost', 'x-fixture-user': user, ...(body ? { origin: 'http://localhost', 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    const page = async (query = ''): Promise<NotificationPage> => {
      const response = await request(query)
      expect(response.status).toBe(200)
      return await response.json() as NotificationPage
    }
    const actorId = 'inbox-owner'
    const ownerContext = { actor: { type: 'user' as const, id: 'user:inbox-owner' }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    try {
      const role = await runtime.accessManagement.createRole({ name: 'Inbox reader', permissions: [
        'documents:read', 'model.categories:read', 'field.categories.name:read',
      ], actorId })
      const team = await runtime.accessManagement.createTeam({ name: 'Inbox team' })
      await runtime.accessManagement.changeTeamRoles({ teamId: team.id, addRoleIds: [role.id], removeRoleIds: [], actorId })
      await runtime.accessManagement.changeTeamMembers({ teamId: team.id, addUserIds: ['inbox-user'], removeUserIds: [], actorId })
      const shown = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Shown', identifier: 'shown' } })
      const hidden = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Hidden', identifier: 'hidden' } })
      if (shown.version === undefined) throw Error('Expected a versioned category.')
      await runtime.api.createLocale({ model: 'categories', id: shown.id, locale: 'pl', data: { name: 'Polish' }, expectedVersion: shown.version, context: ownerContext })
      const doc = { kind: 'document', model: 'categories', id: shown.id, locale: 'en', stage: 'draft' } as const
      const anchor = { scope: 'localized', locale: 'en', path: ['name'] } as const
      const threadId = crypto.randomUUID(), commentId = crypto.randomUUID()
      await runtime.database!.transaction(async database => {
        await database.comments!.create({ model: doc.model, id: doc.id, threadId, anchor, root: {
          id: commentId, author: { id: 'user:inbox-owner', name: 'Owner' }, content: [{ type: 'text', text: 'Comment' }],
          createdAt: new Date().toISOString(), editedAt: null, version: 1,
        } })
      })
      const comment = { ...doc, kind: 'document.comment', threadId, commentId, anchor } as const
      const send = async (idempotencyKey: string, resource?: NotificationResource) => runtime.notifications.send({
        type: 'fixture.notice', recipients: ['user:inbox-user', 'user:inbox-peer'], data: {}, idempotencyKey,
        ...(resource ? { resource } : {}),
      })
      await send('document', doc)
      await send('comment', comment)
      await send('hidden', { ...doc, id: hidden.id })
      await send('locale', { ...doc, locale: 'pl' })
      await send('missing-comment', { ...comment, commentId: crypto.randomUUID() })
      await send('unlinked')
      await sql`UPDATE public.cms_notifications SET created_at = CASE WHEN resource IS NULL
        THEN date_trunc('second', now()) + interval '500 microseconds' ELSE date_trunc('second', now()) + interval '400 microseconds' END`
      const one = await page('?limit=1&category=fixture.notice')
      expect(one).toMatchObject({ unreadCount: 3, items: [{ resource: null }] })
      const two = await page(`?limit=1&type=fixture.notice&cursor=${encodeURIComponent(one.nextCursor!)}`)
      const three = await page(`?limit=1&cursor=${encodeURIComponent(two.nextCursor!)}`)
      expect([two.items[0]?.resource?.kind, three.items[0]?.resource?.kind].sort()).toEqual(['document', 'document.comment'])
      expect(three.nextCursor).toBeNull()
      const current = await page()
      const accessible = current.items.find(item => item.resource?.kind === 'document.comment')!
      expect((await request(`/${accessible.id}`)).status).toBe(200)
      expect((await request(`/${accessible.id}`, undefined, 'inbox-peer')).status).toBe(404)
      const unavailable = await sql`SELECT id FROM public.cms_notifications WHERE recipient_id = 'inbox-user' AND resource->>'id' = ${hidden.id}`
      expect(unavailable).toHaveLength(1)
      expect(await (await request('/read-state', { action: 'read', ids: [unavailable[0]!.id] })).json()).toEqual({ changed: 0 })

      const reduced = await runtime.accessManagement.updateRole({ id: role.id, name: role.name, expectedVersion: role.version,
        permissions: ['documents:read', 'model.categories:read'], actorId })
      expect((await page()).unreadCount).toBe(2)
      expect((await request(`/${accessible.id}`)).status).toBe(404)
      await runtime.accessManagement.updateRole({ id: role.id, name: role.name, expectedVersion: reduced.version,
        permissions: role.permissions, actorId })

      await runtime.accessManagement.changeTeamMembers({ teamId: team.id, addUserIds: [], removeUserIds: ['inbox-user'], actorId })
      expect((await page()).unreadCount).toBe(1)
      expect((await request(`/${accessible.id}`)).status).toBe(404)
      expect(await (await request('/read-state', { action: 'allRead' })).json()).toEqual({ changed: 1 })
      await runtime.accessManagement.changeTeamMembers({ teamId: team.id, addUserIds: ['inbox-user'], removeUserIds: [], actorId })
      expect((await page('?unread=true')).unreadCount).toBe(2)
      expect(await (await request('/read-state', { action: 'allRead' })).json()).toEqual({ changed: 2 })
      expect((await page('?unread=true')).items).toEqual([])

      const commentUrl = `http://localhost/api/admin/models/categories/documents/${shown.id}/comments?stage=draft&locale=en`
      const post = await app.request(commentUrl, {
        method: 'POST', headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', 'x-fixture-user': 'inbox-owner' },
        body: JSON.stringify({ action: 'create', anchor: { scope: 'document' }, content: [{ type: 'mention', id: 'user:inbox-user' }] }),
      })
      expect(post.status).toBe(200)
      const posted = await post.json() as { threadId: string; commentId: string }
      const mention = await page('?type=comment.mentioned')
      expect(mention).toMatchObject({ unreadCount: 1, items: [{ resource: { threadId: posted.threadId, commentId: posted.commentId, kind: 'document.comment', locale: 'en' } }] })
      const discussion = await app.request(`${commentUrl}&view=thread&thread=${posted.threadId}`, { headers: { host: 'localhost' } })
      expect(discussion.status).toBe(200)
      const deleteRequest = (user: string) => app.request(commentUrl, {
        method: 'POST', headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', 'x-fixture-user': user },
        body: JSON.stringify({ action: 'delete', threadId: posted.threadId, commentId: posted.commentId, version: 1 }),
      })
      expect((await deleteRequest('inbox-user')).status).toBe(403)
      const deletedComment = await deleteRequest('inbox-owner')
      expect([deletedComment.status, await deletedComment.text(), requestFailures]).toEqual([200, '{"ok":true}', []])
      expect((await app.request(`${commentUrl}&view=thread&thread=${posted.threadId}`, { headers: { host: 'localhost' } })).status).toBe(404)

      expect(await page('?type=comment.mentioned')).toMatchObject({ unreadCount: 0, items: [], nextCursor: null })
      const grouped = (idempotencyKey: string) => runtime.notifications.send({
        type: 'fixture.notice', recipients: ['user:inbox-user'], data: {}, idempotencyKey, groupKey: 'shipments',
      })
      expect(await grouped('first')).toMatchObject({ created: 1 })
      expect(await grouped('first')).toMatchObject({ duplicates: 1 })
      expect(await grouped('second')).toMatchObject({ created: 1 })
      const recent = await page('?unread=true&limit=1')
      expect(recent).toMatchObject({ unreadCount: 2, items: [{ groupKey: 'shipments' }] })
      const older = await page(`?unread=true&limit=1&cursor=${encodeURIComponent(recent.nextCursor!)}`)
      expect(older).toMatchObject({ unreadCount: 2, items: [{ groupKey: 'shipments' }], nextCursor: null })
      expect(older.items[0]!.id).not.toBe(recent.items[0]!.id)
      await sql`UPDATE public.cms_notifications SET created_at = now() - interval '100 days' WHERE id = ${older.items[0]!.id}`
      expect(await runtime.notifications.prune({ retentionDays: 90, batchSize: 1 })).toBe(1)
      expect(await page('?unread=true&limit=1')).toMatchObject({
        unreadCount: 1, items: [{ id: recent.items[0]!.id }], nextCursor: null,
      })

      await sql`UPDATE public.cms_users SET status = 'inactive' WHERE user_id = 'inbox-user'`
      expect((await request()).status).toBe(403)
    } finally { await runtime.close() }
  })
}, 25_000)

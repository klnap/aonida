import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const scope = 'content.collection.categories'

test(
  'personal and project defaults have independent revision and reset boundaries',
  () =>
    scenario(async ({ dashboard }) => {
      const a = await dashboard(),
        b = await dashboard()
      const base = { version: 1, zones: { main: ['name'] }, hidden: [] }
      const custom = { ...base, hidden: ['slug'] }
      expect((await a.getLayouts(scope)).layouts).toEqual({})
      const project = (await a.saveProjectLayout(scope, base, null)).saved
      const personal = (await a.savePersonalLayout(scope, custom)).saved
      expect((await b.getLayouts(scope)).layouts).toEqual({ project, personal })
      const next = (await b.saveProjectLayout(scope, custom, project.revision)).saved
      await expect(a.saveProjectLayout(scope, base, project.revision)).rejects.toMatchObject({
        status: 409,
      })
      await expect(a.resetProjectLayout(scope, project.revision)).rejects.toMatchObject({
        status: 409,
      })
      await expect(a.resetProjectLayout(scope, 0)).rejects.toMatchObject({ status: 400 })
      await expect(a.savePersonalLayout(scope, { version: 99 })).rejects.toMatchObject({
        status: 400,
      })
      await expect(a.getLayouts('grid.secret')).rejects.toMatchObject({ status: 400 })
      await a.resetPersonalLayout(scope)
      expect((await b.getLayouts(scope)).layouts).toEqual({ project: next })
      await b.resetProjectLayout(scope, next.revision)
      expect((await a.getLayouts(scope)).layouts).toEqual({})
    }),
  60000,
)

test(
  'a human without administrator privileges retains a private inbox and table views across sessions',
  () =>
    scenario(async ({ dashboard, services, authentication, login, deliveries, password }) => {
      const owner = await dashboard()
      const email = 'reader@example.test'
      const role = await owner.createAccessRole({
        name: 'Readers',
        description: 'Read only',
        permissions: ['documents:read'],
      })
      await owner.createAccessInvitation({ email, roleIds: [role.id], expiresInDays: 1 })
      const name = { firstName: 'Desk', lastName: 'Reader' }
      const userId = await authentication.establishInvitedAccount({ ...name, email, password })
      await services.accessManagement.acceptInvitation({
        ...name,
        token: deliveries[0].token,
        userId,
      })
      const member = await login(email, true),
        second = await login(email, true)
      await expect(member.getLayouts(scope)).rejects.toMatchObject({ status: 403 })
      await expect(member.listCredentials()).rejects.toMatchObject({ status: 403 })
      const item = {
        id: 'desk',
        name: 'Desk',
        columns: { order: ['name'], visibility: { name: true }, widths: { name: 220 } },
        filters: {},
        sorting: { id: 'name', desc: false },
      }
      const preference = { version: 1, items: [item] }
      const stored = await member.saveTablePerspectives(scope, preference, null)
      expect(await second.getTablePerspectives(scope)).toEqual({ revision: 1, preference })
      expect((await owner.getTablePerspectives(scope)).revision).toBeNull()
      await expect(second.saveTablePerspectives(scope, preference, null)).rejects.toMatchObject({
        status: 409,
      })
      await expect(
        member.saveTablePerspectives(scope, { ...preference, items: [item, item] }, 1),
      ).rejects.toMatchObject({ status: 400 })
      expect(await member.getTablePerspectives(scope)).toEqual(stored)
      const category = 'collaboration.mentions',
        type = 'comment.mentioned'
      expect((await member.notificationTypes()).categories).toContain(category)
      const settings = [{ category, channel: 'inApp', enabled: true }]
      await expect(
        member.saveNotificationPreferences([...settings, ...settings]),
      ).rejects.toMatchObject({ status: 400 })
      await member.saveNotificationPreferences(settings)
      expect((await second.notificationPreferences()).preferences).toContainEqual(settings[0])
      for (const key of ['first', 'second'])
        await services.notifications.send({
          type,
          recipients: ['user:' + userId],
          data: {},
          idempotencyKey: 'comment:' + key,
        })
      const first = await member.notifications({ unread: true, limit: 1, category, type })
      expect(first.unreadCount).toBe(2)
      expect(first.nextCursor).toEqual(expect.any(String))
      const next = await member.notifications({
        unread: true,
        limit: 1,
        category,
        type,
        cursor: first.nextCursor,
      })
      const id = first.items[0].id
      expect(next.items[0].id).not.toBe(id)
      expect((await member.notification(id)).item).toMatchObject({ type, readAt: null })
      await expect(owner.notification(id)).rejects.toMatchObject({ status: 404 })
      const mark = (action) => member.updateNotificationReadState({ action, ids: [id] })
      expect(await mark('read')).toEqual({ changed: 1 })
      const readAt = (await second.notification(id)).item.readAt
      expect(readAt).toEqual(expect.any(String))
      await mark('read')
      expect((await second.notification(id)).item.readAt).toBe(readAt)
      expect((await second.notifications({ unread: true })).items).toMatchObject([
        { id: next.items[0].id },
      ])
      expect(await mark('unread')).toEqual({ changed: 1 })
      expect(await second.updateNotificationReadState({ action: 'allRead' })).toEqual({
        changed: 2,
      })
      expect(await member.notifications({ unread: true })).toMatchObject({
        items: [],
        unreadCount: 0,
      })
    }),
  60000,
)

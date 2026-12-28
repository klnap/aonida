import { expect, test } from 'vite-plus/test'
import { createAppServices, type App } from 'aonida/internal'
import { migrate, postgres } from 'aonida/database/postgres'
import { nativeNotificationTypes } from '../../packages/modules/notifications/builtins.js'
import { NotificationRegistry } from '../../packages/modules/notifications/registry.js'
import type { DeliveryAttempt } from '../../packages/modules/notifications/channel-types.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const notice = { ...nativeNotificationTypes[0]!, name: 'orders.sent', category: 'orders', channels: ['inApp', 'email', 'sms', 'orders:chat'] as const }

test('identifies an unregistered required channel at composition', () => {
  expect(() => new NotificationRegistry([{ ...notice, owner: 'orders' }])).toThrow(/orders.*sms/)
})

test('routes each occurrence independently, rechecks consent and correlates terminal receipts', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ('member','Member','member@example.test',true)`
    await sql`INSERT INTO public.cms_users (user_id) VALUES ('member')`
    let emails = 0
    let chats = 0
    let verified = true
    const attempts: DeliveryAttempt[] = []
    let runtime!: Awaited<ReturnType<typeof createAppServices>>
    runtime = await createAppServices({
      database: postgres({ url, maxConnections: 4 }), models: [],
      modules: [{ name: 'orders', notifications: [notice], notificationChannels: [
        { id: 'sms', async resolve() { return { verified, destination: '+12025550123' } },
          validate: value => value.startsWith('+1'),
          async send({ deliveryId, channel, attemptId }) {
            attempts.push({ deliveryId, channel, attemptId })
            return attempts.length === 1 ? 'retryable' : 'accepted'
          } },
        { id: 'orders:chat', async resolve() { return { verified: true, destination: 'room' } },
          validate: value => value === 'room', async send() { chats++; throw new Error('PRIVATE_PROVIDER_FAILURE') } },
      ] }],
      providers: { email: { name: 'capture', delivers: true, defaultFrom: 'sender@example.test',
        async send() { emails++; return { accepted: true } } } },
    }, () => ({ email: runtime.email }) as App)
    try {
      const storage = runtime.database!.documents.notifications!
      const preferences = notice.channels.map(channel => ({ channel, category: 'orders', enabled: true }))
      await storage.savePreferences('member', preferences)
      expect(await storage.preferences('member')).toEqual(expect.arrayContaining(preferences))
      expect(runtime.notifications.types.find(item => item.name === notice.name)?.channels).toEqual(notice.channels)
      const send = (idempotencyKey: string) => runtime.notifications.send({ type: notice.name, recipients: ['user:member'], data: {}, idempotencyKey })
      await send('first')
      await send('first')
      await runtime.jobs.processBatch({ limit: 10 })
      expect([emails, chats, attempts.length]).toEqual([1, 1, 1])
      expect(await storage.list({ recipientId: 'member' })).toMatchObject({ unreadCount: 1 })
      await storage.markAllRead('member')
      await sql`UPDATE public.cms_job_execution SET scheduled_at = now() WHERE status = 'queued'`
      await runtime.jobs.processBatch({ limit: 10 })
      expect([emails, chats, attempts.length]).toEqual([1, 1, 2])
      const current = attempts[1]!
      expect(await runtime.notifications.confirm(attempts[0]!)).toBe(false)
      expect(await runtime.notifications.confirm({ ...current, channel: 'orders:chat' })).toBe(false)
      await runtime.notifications.confirm(current)
      await runtime.notifications.confirm(current)
      expect(await runtime.notifications.delivery(current)).toMatchObject({ state: 'delivered', attempts: 2 })
      await send('disabled')
      await storage.savePreferences('member', [])
      await runtime.jobs.processBatch({ limit: 10 })
      expect([emails, chats, attempts.length]).toEqual([1, 1, 2])
      verified = false
      await storage.savePreferences('member', [{ category: 'orders', channel: 'sms', enabled: true }])
      await send('unverified')
      await runtime.jobs.processBatch({ limit: 10 })
      expect(attempts).toHaveLength(2)
      const states = await sql`SELECT channel, state, attempts FROM public.cms_notification_deliveries`
      expect(states).toContainEqual({ channel: 'email', state: 'accepted', attempts: 1 })
      expect(states).toContainEqual({ channel: 'email', state: 'skipped', attempts: 0 })
      expect(states).toContainEqual({ channel: 'sms', state: 'skipped', attempts: 0 })
      expect(states).toContainEqual({ channel: 'orders:chat', state: 'unknown', attempts: 1 })
    } finally { await runtime.close() }
  })
}, 60_000)

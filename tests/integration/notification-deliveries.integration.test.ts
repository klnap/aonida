import { createHash, randomUUID } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { createOrm, databaseOf } from '../../packages/aonida/src/database/postgres/orm/index.js'
import { migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { nativeBaseline } from '../../packages/aonida/src/database/postgres/native-owners.js'
import { postgresNotificationDeliveries } from '../../packages/modules/notifications/postgres/deliveries.js'
import { migrationFolder, withDatabase } from '../../tooling/testing/postgres/support.js'

const deliveryId = (value: string) => createHash('sha256').update(value).digest('hex')

test('notification delivery evidence claims atomically and advances only the current attempt', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: fixture.folder })
      const orm = await createOrm({ url, maxConnections: 2 })
      try {
        const store = postgresNotificationDeliveries(databaseOf(orm.em))
        const identity = { deliveryId: deliveryId('occurrence-a:recipient-a'), channel: 'sms' as const }
        const first = { ...identity, attemptId: randomUUID() }
        expect(await store.claim({ ...first, skipped: false })).toBe(true)
        expect(await store.claim({ ...first, skipped: false })).toBe(false)
        expect(await store.status(identity)).toEqual({ ...first, state: 'unknown', attempts: 1 })

        await store.settle({ ...first, state: 'retryable' })
        expect(await store.claim({ ...first, skipped: false })).toBe(false)
        const candidates = [{ ...identity, attemptId: randomUUID() }, { ...identity, attemptId: randomUUID() }]
        const claims = await Promise.all(candidates.map(candidate => store.claim({ ...candidate, skipped: false })))
        expect(claims.filter(Boolean)).toHaveLength(1)
        const current = await store.status(identity)
        expect(candidates.some(candidate => candidate.attemptId === current?.attemptId)).toBe(true)
        expect(current).toMatchObject({ deliveryId: identity.deliveryId, channel: identity.channel, state: 'unknown', attempts: 2 })
        const activeAttempt = { ...identity, attemptId: current!.attemptId }
        expect(await store.confirm(first)).toBe(false)
        await expect(store.settle({ ...first, state: 'accepted' })).rejects.toThrow(/no longer active/)

        const [settlement, receipt] = await Promise.allSettled([
          store.settle({ ...activeAttempt, state: 'accepted' }),
          store.confirm(activeAttempt),
        ])
        expect(settlement.status).toBe('fulfilled')
        expect(receipt.status).toBe('fulfilled')
        expect(await store.confirm(activeAttempt)).toBe(true)
        expect(await store.status(identity)).toEqual({ ...activeAttempt, state: 'delivered', attempts: 2 })
        expect(await store.claim({ ...identity, attemptId: randomUUID(), skipped: false })).toBe(false)

        const skipped = { deliveryId: deliveryId('occurrence-b:recipient-a'), channel: 'mail:alerts' as const, attemptId: randomUUID() }
        expect(await store.claim({ ...skipped, skipped: true })).toBe(true)
        expect(await store.status(skipped)).toEqual({ ...skipped, state: 'skipped', attempts: 0 })
        expect(await store.claim({ ...skipped, attemptId: randomUUID(), skipped: false })).toBe(false)
        await expect(store.status({ deliveryId: 'A'.repeat(64), channel: 'sms' })).rejects.toThrow(/identity/)
        await expect(store.status({ deliveryId: identity.deliveryId, channel: 'Mail:alerts' as never })).rejects.toThrow(/identity/)

        const columns = await sql`SELECT column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name='cms_notification_deliveries' ORDER BY ordinal_position`
        expect(columns.map(row => row.column_name)).toEqual(['delivery_id', 'channel', 'attempt_id', 'state', 'attempts', 'updated_at'])
      } finally { await orm.close() }
    })
  } finally { await fixture.dispose() }
}, 30_000)

test('Native0002_notifications preserves preference rows and expands the channel constraint', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: fixture.folder })
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ('notification-preference-user', 'Owner', 'notify@example.test', true)`
      await sql`INSERT INTO public.cms_users (user_id) VALUES ('notification-preference-user')`
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('notification-preference-user', 'first-administrator')`
      await sql`INSERT INTO public.cms_notification_preferences (recipient_id, category, channel, enabled)
        VALUES ('notification-preference-user', 'updates', 'email', true)`

      await sql`DROP TABLE public.cms_notification_deliveries`
      await sql`DELETE FROM public.mikro_orm_migrations_native_notifications WHERE name = 'Native0002_notifications'`
      await sql`ALTER TABLE public.cms_notification_preferences DROP CONSTRAINT cms_notification_preferences_channel_check`
      await sql`ALTER TABLE public.cms_notification_preferences ADD CONSTRAINT cms_notification_preferences_channel_check CHECK (channel IN ('inApp', 'email'))`
      await migrate({ url, folder: fixture.folder })
      await migrate({ url, folder: fixture.folder })

      expect(await sql`SELECT name FROM public.mikro_orm_migrations_native_notifications ORDER BY id`).toEqual([
        { name: 'Native0001_notifications' }, { name: 'Native0002_notifications' },
      ])
      expect(await sql`SELECT category, channel, enabled FROM public.cms_notification_preferences`).toEqual([
        { category: 'updates', channel: 'email', enabled: true },
      ])
      await sql`INSERT INTO public.cms_notification_preferences (recipient_id, category, channel, enabled)
        VALUES ('notification-preference-user', 'updates', 'sms', true),
          ('notification-preference-user', 'updates', 'mail:alerts', true)`
      await expect(sql`INSERT INTO public.cms_notification_preferences (recipient_id, category, channel, enabled)
        VALUES ('notification-preference-user', 'updates', 'Mail:alerts', true)`).rejects.toThrow()
      const details = await sql`SELECT state, attempts, channel, delivery_id FROM public.cms_notification_deliveries`
      expect(details).toEqual([])
    })
  } finally { await fixture.dispose() }
}, 30_000)

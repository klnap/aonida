import { createRuntime } from '../src/internal-runtime.js'
import { afterEach, describe, expect, test } from 'bun:test'
import { defineNotification } from '../../modules/native/notifications/index.js'
import { postgres } from '../src/postgres/index.js'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { migrate } from '../src/postgres/migrations.js'
import { withDatabase } from '../../../tooling/testing/postgres/support.js'

const migrationNames = [
  'Migration20261208020000_notifications.ts',
  'Migration20261208191300_native_access_management.ts',
  'Migration20261209213000_scheduling_settings.ts',
  'Migration20261209230000_notification_recipients.ts',
]
const migrationSource = resolve(import.meta.dir, '../../../apps/playground/migrations/orm')
let migrationFolderPath: string | undefined

afterEach(async () => {
  if (migrationFolderPath) await rm(migrationFolderPath, { recursive: true, force: true })
  migrationFolderPath = undefined
})

async function setup() {
  migrationFolderPath = await mkdtemp(join(resolve(import.meta.dir, '../../../apps/playground'), '.tmp-notification-migrations-'))
  const orm = join(migrationFolderPath, 'orm')
  await mkdir(orm)
  for (const migrationName of migrationNames) await copyFile(join(migrationSource, migrationName), join(orm, migrationName))
  return migrationFolderPath
}

describe('persistent notifications', () => {
  test('registers custom types, persists atomically, enforces recipient scope, preferences and retention', async () => {
    const folder = await setup()
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      for (const id of ['user-a', 'user-b', 'not-admin']) {
        await sql.unsafe('INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $1, $2, true)', [id, `${id}@example.test`])
      }
      await sql.unsafe("INSERT INTO public.cms_administrators (user_id, origin) VALUES ('user-a', 'first-administrator')")
      await sql`INSERT INTO public.cms_users (user_id) VALUES ('user-a')`

      const makeRuntime = () => createRuntime({
        models: [],
        modules: [{ id: 'editorial', notifications: [defineNotification({
          name: 'editorial.reviewrequested', category: 'editorial.review', channels: ['inApp'],
          messageKey: 'modules.editorial.notifications.reviewRequested',
          validate(value): value is { readonly recordId: string } {
            return typeof value === 'object' && value !== null && !Array.isArray(value) &&
              Object.keys(value).length === 1 && typeof (value as { recordId?: unknown }).recordId === 'string'
          },
        })] }],
        database: postgres({ url, maxConnections: 4 }),
      })
      let runtime = await makeRuntime()
      try {
        const event = {
          type: 'editorial.reviewrequested', recipients: ['user:user-a', 'user:user-a'],
          data: { recordId: 'record-1' }, actorId: 'user:user-a',
          resource: { kind: 'document', model: 'articles', id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaa', stage: 'draft' as const },
          idempotencyKey: 'review:record-1:v1', groupKey: 'record:record-1',
        }
        await expect(runtime.notifications.send(event)).resolves.toEqual({ created: 1, duplicates: 0, skipped: 0 })
        await sql`INSERT INTO public.cms_users (user_id) VALUES ('user-b')`
        await expect(runtime.notifications.send({ ...event, recipients: ['user:user-b'] })).resolves.toEqual({ created: 1, duplicates: 0, skipped: 0 })
        expect(await runtime.database!.documents.notifications!.list({ recipientId: 'user-b', visibleResources: [] })).toEqual({ items: [], nextCursor: null, unreadCount: 0 })
        await sql`UPDATE public.cms_users SET status = 'inactive' WHERE user_id = 'user-b'`
        await expect(runtime.notifications.send({ ...event, recipients: ['user:user-b'], idempotencyKey: 'inactive' })).resolves.toEqual({ created: 0, duplicates: 0, skipped: 1 })
        await sql`DELETE FROM public.cms_notifications WHERE recipient_id = 'user-b'`

        await expect(runtime.notifications.send(event)).resolves.toEqual({ created: 0, duplicates: 1, skipped: 0 })
        const concurrent = await Promise.all(Array.from({ length: 10 }, () => runtime.notifications.send({ ...event, idempotencyKey: 'review:concurrent:v1' })))
        expect(concurrent.reduce((sum, item) => sum + item.created, 0)).toBe(1)
        expect(concurrent.reduce((sum, item) => sum + item.duplicates, 0)).toBe(9)
        for (let index = 0; index < 23; index += 1) {
          await runtime.notifications.send({ ...event, idempotencyKey: `review:page:${index}:v1` })
        }
        const store = runtime.database!.documents.notifications!
        const firstPage = await store.list({ recipientId: 'user-a', limit: 1 })
        expect(firstPage).toMatchObject({ items: [{ type: event.type, category: 'editorial.review', actorId: 'user:user-a', readAt: null }], unreadCount: 25 })
        expect(firstPage.nextCursor).toEqual(expect.any(String))
        const filtered = await store.list({ recipientId: 'user-a', category: 'editorial.review', type: event.type, limit: 10 })
        expect(filtered.items).toHaveLength(10)
        expect(filtered.unreadCount).toBe(25)
        const pagedIds = [...filtered.items.map(item => item.id)]
        let cursor = filtered.nextCursor
        while (cursor) {
          const page = await store.list({ recipientId: 'user-a', category: 'editorial.review', type: event.type, limit: 10, cursor })
          pagedIds.push(...page.items.map(item => item.id))
          cursor = page.nextCursor
        }
        expect(pagedIds).toHaveLength(25)
        expect(new Set(pagedIds).size).toBe(25)
        expect(await store.list({ recipientId: 'user-b' })).toMatchObject({ unreadCount: 0, items: [] })
        expect(await store.list({ recipientId: 'not-admin' })).toMatchObject({ unreadCount: 0, items: [] })

        const idA = firstPage.items[0]!.id
        expect(await store.setRead({ recipientId: 'user-b', ids: [idA], read: true })).toBe(0)
        expect((await store.list({ recipientId: 'user-a', limit: 1 })).items[0]!.readAt).toBeNull()
        const concurrentReads = await Promise.all([
          store.setRead({ recipientId: 'user-a', ids: [idA], read: true }),
          store.setRead({ recipientId: 'user-a', ids: [idA], read: true }),
        ])
        expect(concurrentReads).toEqual([1, 1])
        expect(await store.list({ recipientId: 'user-a', limit: 1 })).toMatchObject({ unreadCount: 24, items: [{ readAt: expect.any(String) }] })
        await expect(store.setRead({ recipientId: 'user-a', ids: [idA], read: false })).resolves.toBe(1)
        expect(await store.markAllRead('user-a')).toBe(25)
        expect(await store.list({ recipientId: 'user-a' })).toMatchObject({ unreadCount: 0 })

        await store.savePreferences('user-a', [{ category: 'editorial.review', channel: 'inApp', enabled: false }])
        await expect(runtime.notifications.send({ ...event, idempotencyKey: 'review:record-2:v1' })).resolves.toEqual({ created: 0, duplicates: 0, skipped: 1 })
        const beforeRollback = await store.list({ recipientId: 'user-a', limit: 50 })
        await store.savePreferences('user-a', [{ category: 'editorial.review', channel: 'inApp', enabled: true }])
        await expect(runtime.database!.transaction(async tx => {
          await runtime.notifications.send({ ...event, idempotencyKey: 'review:rollback:v1' }, { transaction: tx })
          throw new Error('force rollback')
        })).rejects.toThrow('force rollback')
        expect((await store.list({ recipientId: 'user-a', limit: 50 })).items.map(item => item.id)).toEqual(beforeRollback.items.map(item => item.id))

        await sql.unsafe("UPDATE public.cms_notifications SET created_at = now() - interval '100 days' WHERE recipient_id = 'user-a'")
        let pruned = 0
        while (true) {
          const batch = await runtime.notifications.prune({ retentionDays: 90, batchSize: 1 })
          pruned += batch
          if (batch === 0) break
        }
        expect(pruned).toBe(25)
        expect((await store.list({ recipientId: 'user-a' })).items).toHaveLength(0)

        await runtime.notifications.send({ ...event, idempotencyKey: 'review:restart:v1' })
        await runtime.close()
        runtime = await makeRuntime()
        expect((await runtime.database!.documents.notifications!.list({ recipientId: 'user-a' })).items).toHaveLength(1)
        expect(await runtime.database!.documents.notifications!.preferences('user-a')).toEqual([{ category: 'editorial.review', channel: 'inApp', enabled: true }])

        await expect(runtime.notifications.send({ ...event, recipients: ['user:not-admin'], idempotencyKey: 'review:ineligible:v1' })).resolves.toEqual({ created: 0, duplicates: 0, skipped: 1 })
        expect((await runtime.database!.documents.notifications!.list({ recipientId: 'user-b' })).items).toHaveLength(0)
      } finally { await runtime.close() }
    })
  }, 120_000)

  test('measures bounded inbox operations at representative recipient histories', async () => {
    const folder = await setup()
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await sql.unsafe('INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $1, $2, true)', ['user-a', 'user-a@example.test'])
      await sql.unsafe("INSERT INTO public.cms_administrators (user_id, origin) VALUES ('user-a', 'first-administrator')")
      await sql`INSERT INTO public.cms_users (user_id) VALUES ('user-a')`

      const started = performance.now()
      let runtime = await createRuntime({
        models: [],
        modules: [{ id: 'performance', notifications: [defineNotification({
          name: 'performance.sample', category: 'performance.samples', channels: ['inApp'], messageKey: 'modules.performance.notifications.sample',
          validate(value): value is { readonly sample: string } {
            return typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as { sample?: unknown }).sample === 'string'
          },
        })] }],
        database: postgres({ url, maxConnections: 4 }),
      })
      try {
        const store = runtime.database!.documents.notifications!
        const metrics: Record<string, number> = {}
        let previous = 0
        for (const expected of [100, 1_000, 10_000]) {
          await sql.unsafe(`INSERT INTO public.cms_notifications
            (id, recipient_id, type, category, data, actor_id, resource, group_key, idempotency_key, created_at)
            SELECT gen_random_uuid(), 'user-a', CASE WHEN n % 2 = 0 THEN 'comment.mentioned' ELSE 'comment.reply' END,
              CASE WHEN n % 2 = 0 THEN 'collaboration.mentions' ELSE 'collaboration.replies' END,
              '{}'::jsonb, NULL, NULL, NULL, 'perf:' || n, now() - (n || ' seconds')::interval
            FROM generate_series($1::int, $2::int) AS n`, [previous + 1, expected])
          await sql.unsafe('ANALYZE public.cms_notifications')
          const begin = performance.now()
          const first = await store.list({ recipientId: 'user-a', limit: 50 })
          metrics[`count+firstPage:${expected}`] = performance.now() - begin
          expect(first.items).toHaveLength(50)
          expect(first.unreadCount).toBe(expected === 10_000 ? 9_000 : expected)
          const filterStart = performance.now()
          const filtered = await store.list({ recipientId: 'user-a', category: 'collaboration.mentions', type: 'comment.mentioned', limit: 50 })
          metrics[`filteredPage:${expected}`] = performance.now() - filterStart
          expect(filtered.items).toHaveLength(50)
          let cursor = first.nextCursor
          let pages = first.items.length
          const paginationStart = performance.now()
          while (cursor) {
            const page = await store.list({ recipientId: 'user-a', limit: 50, cursor })
            pages += page.items.length
            cursor = page.nextCursor
          }
          metrics[`fullHistoryPagination:${expected}`] = performance.now() - paginationStart
          expect(pages).toBe(expected)
          if (expected === 1_000) {
            const allReadStart = performance.now()
            expect(await store.markAllRead('user-a')).toBe(1_000)
            metrics.markAllRead1000 = performance.now() - allReadStart
          }
          previous = expected
        }
        const sample = await store.list({ recipientId: 'user-a', limit: 10 })
        const updateStart = performance.now()
        expect(await store.setRead({ recipientId: 'user-a', ids: sample.items.map(item => item.id), read: true })).toBe(10)
        metrics.markTenRead = performance.now() - updateStart

        const plan = await sql.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
          SELECT id FROM public.cms_notifications WHERE recipient_id = 'user-a' AND category = 'collaboration.mentions'
          ORDER BY created_at DESC, id DESC LIMIT 50`) as { 'QUERY PLAN': unknown }[]
        const createStart = performance.now()
        const created = await Promise.all(Array.from({ length: 100 }, (_, index) => runtime.notifications.send({
          type: 'performance.sample', recipients: ['user:user-a'], data: { sample: String(index) }, idempotencyKey: `perf-create:${index}`,
        })))
        expect(created.reduce((sum, item) => sum + item.created, 0)).toBe(100)
        metrics.create100 = performance.now() - createStart
        const duplicateStart = performance.now()
        const duplicateResults = await Promise.all(Array.from({ length: 10 }, () => runtime.notifications.send({
          type: 'performance.sample', recipients: ['user:user-a'], data: { sample: 'duplicate' }, idempotencyKey: 'perf-concurrent-idempotency',
        })))
        expect(duplicateResults.reduce((sum, item) => sum + item.created, 0)).toBe(1)
        expect(duplicateResults.reduce((sum, item) => sum + item.duplicates, 0)).toBe(9)
        metrics.concurrentIdempotency10 = performance.now() - duplicateStart
        await sql.unsafe(`INSERT INTO public.cms_notifications
          (id, recipient_id, type, category, data, actor_id, resource, group_key, idempotency_key, created_at)
          SELECT gen_random_uuid(), 'user-a', 'performance.sample', 'performance.samples', '{}'::jsonb, NULL, NULL, NULL,
            'perf-expired:' || n, now() - interval '100 days' FROM generate_series(1, 100) AS n`)
        const pruneStart = performance.now()
        let pruned = 0
        while (true) {
          const batch = await runtime.notifications.prune({ retentionDays: 90, batchSize: 25 })
          pruned += batch
          if (batch === 0) break
        }
        expect(pruned).toBe(100)
        metrics.prune100 = performance.now() - pruneStart
        console.info(JSON.stringify({ notificationAcceptance: { historyRows: 11_100, runtimeMs: performance.now() - started, queryMetricsMs: metrics, filteredPagePlan: plan[0]?.['QUERY PLAN'] } }))
      } finally { await runtime.close() }
    })
  }, 120_000)
})

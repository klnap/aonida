import { createAppServices } from 'aonida/internal'
import type { App } from 'aonida/internal'
import { describe, expect, test } from 'vite-plus/test'
import { smtpAdapter } from '../../providers/email/smtp/src/index.js'
import { nativeNotificationTypes } from '../../modules/notifications/builtins.js'
import { createNotificationEmailDelivery, Notification } from "../../modules/notifications/index.js"
import { postgres } from '../src/database/postgres/index.js'
import { join } from 'node:path'
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const folder = join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations')

describe('persistent notifications', () => {
  test('delivers a queued mention to controlled local Mailpit SMTP', async () => {
    const host = process.env.MAILPIT_SMTP_HOST
    const api = process.env.MAILPIT_API_URL
    if (!host || !api) return
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      const email = `notification-${crypto.randomUUID()}@example.test`
      const userId = email.split('@')[0]!
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${userId}, 'Mailpit User', ${email}, true)`
      await sql`INSERT INTO public.cms_users (user_id) VALUES (${userId})`
      let runtime!: Awaited<ReturnType<typeof createAppServices>>
      runtime = await createAppServices({
        models: [], database: postgres({ url, maxConnections: 4 }),
        providers: { email: smtpAdapter({ host, port: Number(process.env.MAILPIT_SMTP_PORT ?? 1025), requireTLS: false, from: 'aonida@example.test' }) },
      }, () => ({ email: runtime.email }) as App)
      try {
        await runtime.database!.documents.notifications!.savePreferences(userId, [{ category: 'collaboration.mentions', channel: 'email', enabled: true }])
        await runtime.notifications.send({ type: 'comment.mentioned', recipients: [`user:${userId}`], data: {}, idempotencyKey: `mailpit:${crypto.randomUUID()}` })
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1, failed: 0 })
        const message = await waitForMailpit(api, email)
        expect(message.Subject).toBe('You were mentioned in a discussion')
        expect(message.From.Address).toBe('aonida@example.test')
        expect(message.HTML).toContain('mentioned')
      } finally { await runtime.close() }
    })
  }, 30_000)

  test('queues notification email atomically and rechecks recipient preferences before delivery', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ('email-user', 'Email User', 'email-user@example.test', true)`
      await sql`INSERT INTO public.cms_users (user_id) VALUES ('email-user')`
      const sent: Array<{ subject: string; html?: string }> = []
      let runtime!: Awaited<ReturnType<typeof createAppServices>>
      runtime = await createAppServices({
        models: [], database: postgres({ url, maxConnections: 4 }),
        providers: { email: { name: 'test-capture', delivers: true, defaultFrom: 'notifications@example.test', async send(message) {
          sent.push({ subject: message.subject, ...(message.html ? { html: message.html } : {}) })
          return { accepted: true, acceptedRecipients: ['email-user@example.test'] }
        } } },
      }, () => ({ email: runtime.email }) as App)
      try {
        const store = runtime.database!.documents.notifications!
        expect(runtime.notifications.types.find(item => item.name === 'comment.mentioned')?.channels).toEqual(['inApp', 'email'])
        await store.savePreferences('email-user', [{ category: 'collaboration.mentions', channel: 'email', enabled: true }])
        expect(await runtime.accessManagement.getOwnProfile('email-user')).toMatchObject({ email: 'email-user@example.test', status: 'active' })
        expect(await store.preferences('email-user')).toContainEqual({ category: 'collaboration.mentions', channel: 'email', enabled: true })
        await runtime.notifications.send({ type: 'comment.mentioned', recipients: ['user:email-user'], data: {}, idempotencyKey: 'email-pref-recheck' })
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1, failed: 0 })
        expect(sent).toHaveLength(1)
        expect(sent[0]).toMatchObject({ subject: 'You were mentioned in a discussion', html: expect.stringContaining('mentioned') })

        await runtime.notifications.send({
          type: 'comment.mentioned', recipients: ['user:email-user'], data: {}, idempotencyKey: 'deleted-resource',
          resource: { kind: 'document', model: 'removed', id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaa', stage: 'draft' },
        })
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1, failed: 0 })
        expect(sent).toHaveLength(1)
        await runtime.notifications.send({ type: 'comment.mentioned', recipients: ['user:email-user'], data: {}, idempotencyKey: 'email-disabled-before-send' })
        await store.savePreferences('email-user', [{ category: 'collaboration.mentions', channel: 'email', enabled: false }])
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1, failed: 0 })
        expect(sent).toHaveLength(1)
      } finally { await runtime.close() }
    })
  }, 120_000)

  test('linked delivery rechecks document access after an editor loses a team grant', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const actorId = 'owner'
      for (const id of [actorId, 'editor']) {
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${id}, ${id}, ${id + '@example.test'}, true)`
        await sql`INSERT INTO public.cms_users (user_id) VALUES (${id})`
      }
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES (${actorId}, 'first-administrator')`
      let deliveries = 0
      let runtime!: Awaited<ReturnType<typeof createAppServices>>
      runtime = await createAppServices({
        models: [{ id: 'categories', lifecycle: { drafts: true, revisions: true }, localization: 'field', fields: [
          { name: 'identifier', type: 'text', localized: false }, { name: 'name', type: 'text', localized: true },
        ] }],
        database: postgres({ url, maxConnections: 4 }),
        providers: { email: { name: 'test-capture', delivers: true, defaultFrom: 'notifications@example.test',
          async send() { deliveries++; return { accepted: true } } } },
      }, () => ({ email: runtime.email }) as App)
      try {
        const access = runtime.accessManagement
        const role = await access.createRole({ name: 'Reader', permissions: ['documents:read', 'model.categories:read'], actorId })
        const team = await access.createTeam({ name: 'Readers' })
        await access.changeTeamRoles({ teamId: team.id, addRoleIds: [role.id], removeRoleIds: [], actorId })
        await access.changeTeamMembers({ teamId: team.id, addUserIds: ['editor'], removeUserIds: [], actorId })
        await runtime.database!.documents.notifications!.savePreferences('editor', [
          { category: 'collaboration.mentions', channel: 'email', enabled: true },
        ])
        const doc = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Private', identifier: 'private' } })
        const send = (idempotencyKey: string) => runtime.notifications.send({
          type: 'comment.mentioned', recipients: ['user:editor'], data: {}, idempotencyKey,
          resource: { kind: 'document', model: 'categories', id: doc.id, stage: 'draft', locale: 'en' },
        })
        await send('allowed')
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ completed: 1 })
        expect(deliveries).toBe(1)
        await send('revoked')
        await access.changeTeamMembers({ teamId: team.id, addUserIds: [], removeUserIds: ['editor'], actorId })
        expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ completed: 1 })
        expect(deliveries).toBe(1)
      } finally { await runtime.close() }
    })
  }, 30000)

  test('separates notification occurrences across types and groups with atomic email-only retries', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      for (const id of ['buyer', 'reviewer']) {
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${id}, ${id}, ${id + '@example.test'}, true)`
        await sql`INSERT INTO public.cms_users (user_id) VALUES (${id})`
      }
      const category = 'orders.shipments'
      const shipped = Notification<Readonly<Record<string, unknown>>>({
        name: 'orders.shipped', category, channels: ['inApp', 'email'],
        messageKey: 'modules.orders.shipped', email: nativeNotificationTypes[0]!.email!,
        validate(value): value is { number: string } {
          return typeof value === 'object' && value !== null && 'number' in value && typeof value.number === 'string'
        },
      })
      const deliveries: import('../src/providers/email/index.js').EmailMessage['to'][] = []
      let runtime!: Awaited<ReturnType<typeof createAppServices>>
      runtime = await createAppServices({
        models: [], database: postgres({ url, maxConnections: 4 }),
        modules: [{ name: 'orders', notifications: [shipped, { ...shipped, name: 'orders.returned' }] }],
        providers: { email: { name: 'test-capture', delivers: true, defaultFrom: 'orders@example.test',
          async send(message) { deliveries.push(message.to); return { accepted: true } } } },
      }, () => ({ email: runtime.email }) as App)
      try {
        const store = runtime.database!.documents.notifications!
        const event = { type: shipped.name, recipients: ['user:buyer', 'user:reviewer', 'user:buyer'],
          data: { number: 'A17' }, idempotencyKey: 'shipment-42', groupKey: 'orders' }
        const totals = async () => sql`SELECT
          (SELECT count(*)::int FROM public.cms_notifications) AS inbox,
          (SELECT count(*)::int FROM public.cms_job_execution WHERE job_name='notifications.email.deliver') AS jobs`
        await store.savePreferences('buyer', [{ category, channel: 'email', enabled: true }])
        await expect(runtime.notifications.send({ ...event, data: {} })).rejects.toThrow()
        await expect(runtime.database!.transaction(async transaction => {
          await runtime.notifications.send(event, { transaction })
          throw Error('rollback shipment')
        })).rejects.toThrow('rollback shipment')
        expect(await totals()).toMatchObject([{ inbox: 0, jobs: 0 }])
        // Start both database transactions before either writer can claim an occurrence.
        const ready = Promise.withResolvers<void>()
        let writers = 0
        const results = await Promise.all([event, { ...event, recipients: ['user:reviewer', 'user:buyer'] }]
          .map(input => runtime.database!.transaction(async transaction => {
            if (++writers === 2) ready.resolve()
            await ready.promise
            return runtime.notifications.send(input, { transaction })
          })))
        expect(results.map(result => result.created).sort((a, b) => a - b)).toEqual([0, 2])
        expect(results.map(result => result.duplicates).sort((a, b) => a - b)).toEqual([0, 2])
        expect(await totals()).toMatchObject([{ inbox: 2, jobs: 1 }])
        expect(await sql`SELECT recipient_id FROM public.cms_notifications ORDER BY recipient_id`)
          .toEqual([{ recipient_id: 'buyer' }, { recipient_id: 'reviewer' }])
        await runtime.notifications.send({ ...event, type: 'orders.returned' })
        await runtime.notifications.send({ ...event, idempotencyKey: 'shipment-43' })
        expect(await totals()).toMatchObject([{ inbox: 6, jobs: 3 }])
        await store.savePreferences('buyer', [{ category, channel: 'inApp', enabled: false }, { category, channel: 'email', enabled: true }])
        const email = { ...event, recipients: ['user:buyer'], idempotencyKey: 'shipment-44' }
        await Promise.all([runtime.notifications.send(email), runtime.notifications.send(email)])
        expect(await totals()).toMatchObject([{ inbox: 6, jobs: 4 }])
        // Simulate records persisted before owner-scoped keys were introduced.
        await runtime.database!.transaction(async tx => {
          await tx.notifications!.create({
            type: shipped.name, recipientId: 'reviewer', category, data: event.data, idempotencyKey: 'legacy',
          })
          await createNotificationEmailDelivery().enqueue(tx, {
            type: shipped.name, recipientId: 'buyer', resource: null, data: event.data, idempotencyKey: 'legacy:email',
          })
        })
        await runtime.notifications.send({ ...event, idempotencyKey: 'legacy' })
        expect(await totals()).toMatchObject([{ inbox: 7, jobs: 5 }])
        await runtime.notifications.send({ ...event, type: 'orders.returned', idempotencyKey: 'legacy' })
        expect(await totals()).toMatchObject([{ inbox: 8, jobs: 6 }])
        expect(deliveries).toEqual([])
        // The pre-owner external job remains deduplicated but has no proof of its original package.
        expect(await runtime.jobs.processBatch({ limit: 10 })).toMatchObject({ claimed: 6, completed: 5, failed: 1 })
        expect(deliveries).toEqual(Array(5).fill('buyer@example.test'))
        await runtime.notifications.send({ ...event, idempotencyKey: 'legacy' })
        await runtime.notifications.send(email)
        expect((await runtime.jobs.processBatch()).claimed).toBe(0)
        expect(deliveries).toHaveLength(5)
      } finally { await runtime.close() }
    })
  }, 30000)

  test('registers custom types, persists atomically, enforces recipient scope, preferences and retention', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      for (const id of ['user-a', 'user-b', 'not-admin']) {
        await sql.unsafe('INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ($1, $1, $2, true)', [id, `${id}@example.test`])
      }
      await sql.unsafe("INSERT INTO public.cms_administrators (user_id, origin) VALUES ('user-a', 'first-administrator')")
      await sql`INSERT INTO public.cms_users (user_id) VALUES ('user-a')`

      const makeRuntime = () => createAppServices({
        models: [],
        modules: [{ name: 'editorial', notifications: [Notification({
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
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await sql.unsafe('INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ($1, $1, $2, true)', ['user-a', 'user-a@example.test'])
      await sql.unsafe("INSERT INTO public.cms_administrators (user_id, origin) VALUES ('user-a', 'first-administrator')")
      await sql`INSERT INTO public.cms_users (user_id) VALUES ('user-a')`

      const started = performance.now()
      let runtime = await createAppServices({
        models: [],
        modules: [{ name: 'performance', notifications: [Notification({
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

async function waitForMailpit(api: string, recipient: string): Promise<{ Subject: string; From: { Address: string }; HTML?: string }> {
  const messagesUrl = new URL('/api/v1/messages', api)
  messagesUrl.searchParams.set('limit', '100')
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await fetch(messagesUrl)
    if (response.ok) {
      const listing = await response.json() as { messages?: { ID: string; Subject: string; To: { Address: string }[] }[] }
      const entry = listing.messages?.find(item => item.Subject === 'You were mentioned in a discussion' && item.To.some(address => address.Address.toLowerCase() === recipient.toLowerCase()))
      if (entry) {
        const detail = await fetch(new URL(`/api/v1/message/${encodeURIComponent(entry.ID)}`, api))
        if (detail.ok) return await detail.json() as { Subject: string; From: { Address: string }; HTML?: string }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('Mailpit did not retain the notification email.')
}

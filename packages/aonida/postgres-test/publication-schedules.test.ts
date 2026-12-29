import { normalizePagination } from 'aonida/internal'
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vite-plus/test'
import { createOrm, databaseOf } from '../src/database/postgres/orm/index.js'
import { postgresPublicationSchedules } from "../../modules/content/publication/postgres/publication-schedules.js"
import { postgresContentReleases } from "../../modules/content/publication/postgres/content-releases.js"
import { migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('PostgreSQL publication schedules', () => {
  test('persists content releases with optimistic updates and transaction rollback', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const orm = await createOrm({ url, maxConnections: 4 })
      const db = databaseOf(orm.em)
      const releases = postgresContentReleases(query => db.execute(query))
      const id = randomUUID()
      try {
        const entry = { model: 'article', documentId: 'document-1', operation: 'publish' as const, locales: ['pl'], expectedVersion: 4, includeShared: true }
        const created = await releases.create({ id, name: 'Spring release', status: 'draft', entries: [entry], createdBy: 'editor-1' })
        expect(created).toMatchObject({ id, name: 'Spring release', status: 'draft', entries: [entry], version: 1 })
        const updated = await releases.update({ id, expectedVersion: created.version, name: 'Spring launch', status: 'scheduled', scheduledAt: new Date(Date.now() + 60_000).toISOString(), timeZone: 'Europe/Warsaw' })
        expect(updated).toMatchObject({ name: 'Spring launch', status: 'scheduled', version: 2 })
        const scheduledAt = updated!.scheduledAt!
        expect((await releases.listScheduledRange({ from: scheduledAt, to: new Date(Date.parse(scheduledAt) + 1).toISOString(), limit: 10 })).map(release => release.id)).toContain(id)
        expect(await releases.listScheduledRange({ from: new Date(Date.parse(scheduledAt) + 1).toISOString(), to: new Date(Date.parse(scheduledAt) + 2).toISOString(), limit: 10 })).toHaveLength(0)
        expect(await releases.update({ id, expectedVersion: created.version, status: 'cancelled' })).toBeNull()
        await expect(db.transaction(async transaction => {
          const scoped = postgresContentReleases(query => transaction.execute(query))
          await scoped.update({ id, expectedVersion: updated!.version, status: 'cancelled' })
          throw new Error('force release transaction rollback')
        })).rejects.toThrow('force release transaction rollback')
        expect(await releases.get(id)).toMatchObject({ status: 'scheduled', version: 2 })
      } finally { await orm.close() }
    })
  })

  test('claims a due release once and recovers its active execution by execution identity', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const orm = await createOrm({ url, maxConnections: 4 })
      const db = databaseOf(orm.em)
      const releases = postgresContentReleases(query => db.execute(query))
      const id = randomUUID(), executionId = randomUUID()
      try {
        const due = await releases.create({ id, name: 'Due', status: 'scheduled', entries: [{ model: 'article', documentId: 'document-2', operation: 'publish', locales: ['pl'], expectedVersion: 2, includeShared: false }], scheduledAt: new Date(Date.now() - 1000).toISOString(), timeZone: 'Europe/Warsaw', executionId, createdBy: 'editor-1' })
        const first = await releases.claim({ id, expectedVersion: due.version, executionId })
        expect(first).toMatchObject({ status: 'executing', executionId, version: 2, history: [{ id: executionId, status: 'running' }] })
        expect(await releases.claim({ id, expectedVersion: due.version, executionId })).toBeNull()
        const recovered = await releases.claim({ id, expectedVersion: first!.version, executionId })
        expect(recovered).toMatchObject({ status: 'executing', executionId, version: 3, history: [{ id: executionId, status: 'running' }] })
      } finally { await orm.close() }
    })
  })

  test('persists frozen scope, filters by document, serializes schedule edits and rejects duplicate claims', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const orm = await createOrm({ url, maxConnections: 4 })
      const db = databaseOf(orm.em)
      const schedules = postgresPublicationSchedules(query => db.execute(query), callback =>
        db.transaction(transaction => callback({ execute: query => transaction.execute(query) }), { readOnly: true }))
      const id = randomUUID()
      const executionId = randomUUID()
      try {
        const startsAt = new Date(Date.now() + 60_000).toISOString()
        const created = await schedules.create({
          id, model: 'article', documentId: 'document-1', locales: ['en', 'pl'], action: 'publish', startsAt,
          endsAt: new Date(Date.now() + 120_000).toISOString(), timeZone: 'Europe/Warsaw', expectedVersion: 4,
          includeShared: true, contentHash: 'a'.repeat(64), impactTokens: [{ locale: 'en', token: 'en-impact' }, { locale: 'pl', token: 'pl-impact' }],
          status: 'scheduled', createdBy: 'editor-1', startExecutionId: executionId, generation: 1,
        })
        expect(created).toMatchObject({ id, documentId: 'document-1', locales: ['en', 'pl'], expectedVersion: 4, generation: 1 })
        expect((await schedules.list({ window: { plan: normalizePagination({ limit: 10 }), secret: undefined, binding: {} }, documentId: 'document-1', locale: 'pl' })).results).toHaveLength(1)
        expect((await schedules.list({ window: { plan: normalizePagination({ limit: 10 }), secret: undefined, binding: {} }, documentId: 'another-document' })).results).toHaveLength(0)
        const editing = await schedules.beginModify({ id, expectedVersion: created.version })
        expect(editing?.status).toBe('modifying')
        expect(await schedules.beginModify({ id, expectedVersion: created.version })).toBeNull()
        const nextExecutionId = randomUUID()
        const updated = await schedules.update({ id, expectedVersion: editing!.version, status: 'scheduled', generation: 2,
          startsAt: new Date(Date.now() + 80_000).toISOString(), startExecutionId: nextExecutionId })
        expect(updated).toMatchObject({ status: 'scheduled', generation: 2 })
        const from = new Date(Date.now() + 70_000).toISOString(), to = new Date(Date.now() + 100_000).toISOString()
        expect((await schedules.listRange({ from, to, limit: 10 })).map(schedule => schedule.id)).toContain(id)
        expect((await schedules.listRange({ from: new Date(Date.now() + 110_000).toISOString(), to: new Date(Date.now() + 130_000).toISOString(), limit: 10 })).map(schedule => schedule.id)).toContain(id)
        expect(await schedules.listRange({ from: to, to: new Date(Date.now() + 110_000).toISOString(), limit: 10 })).toHaveLength(0)
        const rescheduledAt = updated!.startsAt, windowEndsAt = updated!.endsAt!
        expect((await schedules.listRange({ from: new Date(Date.parse(rescheduledAt) - 1).toISOString(), to: rescheduledAt, limit: 10 })).map(schedule => schedule.id)).not.toContain(id)
        expect((await schedules.listRange({ from: rescheduledAt, to: new Date(Date.parse(rescheduledAt) + 1).toISOString(), limit: 10 })).map(schedule => schedule.id)).toContain(id)
        const spanning = await schedules.listRange({ from: rescheduledAt, to: new Date(Date.parse(windowEndsAt) + 1).toISOString(), limit: 10 })
        expect(spanning.filter(schedule => schedule.id === id)).toHaveLength(1)
        expect((await schedules.listRange({ from: windowEndsAt, to: new Date(Date.parse(windowEndsAt) + 1).toISOString(), limit: 10 })).map(schedule => schedule.id)).toContain(id)
        const claimed = await schedules.claim({ id, phase: 'publish', executionId: nextExecutionId, now: new Date(Date.now() + 100_000).toISOString() })
        expect(claimed?.status).toBe('publishing')
        // A recovered invocation can reclaim its own schedule phase after a lease expires.
        const recovered = await schedules.claim({ id, phase: 'publish', executionId: nextExecutionId, now: new Date(Date.now() + 100_000).toISOString() })
        expect(recovered).toMatchObject({ status: 'publishing', lastExecutionId: nextExecutionId })
        const endImpactTokens = [{ locale: 'en', token: 'en-unpublish-impact' }, { locale: 'pl', token: 'pl-unpublish-impact' }]
        const active = await schedules.update({ id, expectedVersion: recovered!.version, status: 'active', endImpactTokens })
        expect(active).toMatchObject({ status: 'active', endImpactTokens })
        const cancelled = await schedules.update({ id, expectedVersion: active!.version, status: 'cancelled' })
        expect(cancelled).toMatchObject({ status: 'cancelled' })
        expect((await schedules.listRange({ from: rescheduledAt, to: new Date(Date.parse(rescheduledAt) + 1).toISOString(), limit: 10 })).find(schedule => schedule.id === id)?.status).toBe('cancelled')
      } finally { await orm.close() }
    })
  })

  test('reports only overdue publication phases and caps the backlog without exposing schedule data', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const orm = await createOrm({ url, maxConnections: 4 })
      const db = databaseOf(orm.em)
      const schedules = postgresPublicationSchedules(query => db.execute(query), callback =>
        db.transaction(transaction => callback({ execute: query => transaction.execute(query) }), { readOnly: true }))
      try {
        expect(await schedules.progress!(1)).toEqual({ oldestDueSeconds: null, overdueCount: 0, capped: false, failed: 0, conflicts: 0 })
        const now = Date.now()
        const due = new Date(now - 5_000).toISOString()
        const future = new Date(now + 60_000).toISOString()
        const create = (status: 'scheduled' | 'active' | 'unpublishing' | 'failed' | 'conflict', action: 'publish' | 'unpublish', startsAt: string, endsAt?: string) => schedules.create({
          id: randomUUID(), model: 'article', documentId: 'private-document-id', locales: ['pl'], action,
          startsAt, ...(endsAt ? { endsAt } : {}), timeZone: 'Europe/Warsaw', expectedVersion: 1,
          includeShared: true, contentHash: 'a'.repeat(64), impactTokens: [], status,
          createdBy: 'private-actor-id', generation: 1,
        })
        await create('scheduled', 'publish', due)
        await create('active', 'publish', new Date(now - 60_000).toISOString(), due)
        await create('scheduled', 'unpublish', due)
        await create('unpublishing', 'unpublish', due)
        await create('scheduled', 'publish', future)
        await create('active', 'publish', due, future)
        await create('failed', 'publish', due)
        await create('conflict', 'publish', due)
        const withinThreshold = await schedules.progress!(10)
        expect(withinThreshold).toMatchObject({ overdueCount: 0, capped: false, failed: 1, conflicts: 1 })
        expect(withinThreshold.oldestDueSeconds).toBeGreaterThanOrEqual(4)
        const ordinary = await schedules.progress!(1)
        expect(Object.keys(ordinary).sort()).toEqual(['capped', 'conflicts', 'failed', 'oldestDueSeconds', 'overdueCount'])
        expect(ordinary.overdueCount).toBe(4)
        expect(ordinary.capped).toBe(false)
        expect(ordinary.oldestDueSeconds).toBeGreaterThanOrEqual(4)
        expect(ordinary.failed).toBe(1)
        expect(ordinary.conflicts).toBe(1)

        const ids = Array.from({ length: 1_001 }, () => randomUUID())
        await db.execute((await import('../src/database/postgres/orm/sql.js')).sql`
          INSERT INTO public.cms_publication_schedule
            (id, model, document_id, locales, action, starts_at, time_zone, expected_version, include_shared, content_hash, impact_tokens, status, created_by)
          SELECT id, 'article', 'private-document-id', '[]'::jsonb, 'publish',
            statement_timestamp() - interval '20 seconds', 'UTC', 1, false, repeat('a', 64), '[]'::jsonb, 'scheduled', 'private-actor-id'
          FROM unnest(${ids}::uuid[]) AS id`)
        const bounded = await schedules.progress!(10)
        expect(bounded).toMatchObject({ overdueCount: 1_000, capped: true, failed: 1, conflicts: 1 })
        expect(bounded.oldestDueSeconds).toBeGreaterThanOrEqual(19)
        await expect(schedules.progress!(-1)).rejects.toThrow(RangeError)
        await expect(schedules.progress!(86_401)).rejects.toThrow(RangeError)
        await expect(schedules.progress!(1.5)).rejects.toThrow(RangeError)
      } finally { await orm.close() }
    })
  })
})

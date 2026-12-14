import { describe, expect, test } from 'vite-plus/test'
import type { OutboxEvent } from 'aonida/database'
import { postgresOutbox } from "../../modules/content/postgres/outbox.js"
import type { PostgresOutboxOptions } from "../../modules/content/postgres/outbox.js"
import { migrate } from '../src/database/postgres/migrations.js'
import { createOrm, databaseOf, sql } from '../src/database/postgres/orm/index.js'
import { migrationFolder, pruneDuringRetry, withDatabase, type TestSQL } from '../../../tooling/testing/postgres/support.js'

const event = (id: string) => ({ id, type: 'content.changed', source: 'https://cms.test/', time: new Date().toISOString(), specversion: '1.0', data: {} }) as unknown as OutboxEvent

async function withOutbox<T>(run: (outbox: ReturnType<typeof postgresOutbox>, db: ReturnType<typeof databaseOf>, dispatched: string[], setDispatch: (dispatch: NonNullable<PostgresOutboxOptions['dispatcher']>['dispatch']) => void, peer: TestSQL) => Promise<T>): Promise<T> {
  const folder = await migrationFolder(undefined, true)
  try {
    return await withDatabase(async (url, peer) => {
      await migrate({ url, folder: folder.folder })
      const orm = await createOrm({ url, maxConnections: 8 })
      const dispatched: string[] = []
      let dispatch: NonNullable<PostgresOutboxOptions['dispatcher']>['dispatch'] = async ({ targets }) => ({ status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) })
      const db = databaseOf(orm.em)
      const outbox = postgresOutbox(query => db.execute(query), {
        source: 'https://cms.test/', targets: ['website'],
        dispatcher: { async dispatch(input) { dispatched.push(...input.events.map(item => item.id)); await new Promise(resolve => setTimeout(resolve, 20)); return dispatch(input) } },
      })
      try { return await run(outbox, db, dispatched, next => { dispatch = next }, peer) } finally { await orm.close() }
    })
  } finally { await folder.dispose() }
}
const count = async (db: ReturnType<typeof databaseOf>, table: string) => Number((await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier('aonida_outbox',table)}`))[0].n)
const ids = (n: number) => Array.from({ length: n }, () => crypto.randomUUID())

describe('transactional outbox', () => {
  test('events commit with the surrounding transaction and vanish with its rollback', async () => {
    await withOutbox(async (outbox, db) => {
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), ids(3).map(event)) })
      expect(await count(db, 'content_outbox_event')).toBe(3)
      await expect(db.transaction(async tx => {
        await outbox.append(query => tx.execute(query), ids(2).map(event))
        throw new Error('rollback')
      })).rejects.toThrow('rollback')
      expect([await count(db, 'content_outbox_event'), await count(db, 'content_outbox_delivery')]).toEqual([3, 3])
    })
  }, 120_000)

  test('retention preserves a concurrently requeued delivery', async () => {
    await withOutbox(async (outbox, db, dispatched, _setDispatch, peer) => {
      const item = event(crypto.randomUUID())
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), [item]) })
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_event SET created_at = now() - interval '100 days'`)
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET status = 'exhausted', finished_at = now() - interval '91 days'`)
      const removed = await pruneDuringRetry(peer,
        tx => tx`UPDATE aonida_outbox.content_outbox_delivery SET status = 'pending', finished_at = NULL`,
        () => outbox.prune())
      expect(removed).toBe(0)
      expect((await outbox.process()).accepted).toBe(1)
      expect(dispatched).toEqual([item.id])
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET finished_at = now() - interval '31 days'`)
      expect(await outbox.prune()).toBe(1)
    })
  }, 120_000)

  test('only claims due deliveries and preserves deferred attempts until eligible', async () => {
    await withOutbox(async (outbox, db, dispatched) => {
      const [due, later] = ids(2).map(event)
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), [due!, later!]) })
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET available_at = clock_timestamp() + interval '1 day' WHERE event_id = ${later!.id}::uuid`)
      expect((await outbox.process()).accepted).toBe(1)
      expect(dispatched).toEqual([due!.id])
      expect(await db.execute(sql`SELECT status, attempts FROM aonida_outbox.content_outbox_delivery WHERE event_id = ${later!.id}::uuid`))
        .toEqual([{ status: 'pending', attempts: 0 }])
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET available_at = clock_timestamp() WHERE event_id = ${later!.id}::uuid`)
      expect((await outbox.process()).accepted).toBe(1)
      expect(dispatched).toEqual([due!.id, later!.id])
    })
  }, 120_000)

  test('concurrent processors claim every delivery exactly once', async () => {
    await withOutbox(async (outbox, db, dispatched) => {
      const events = ids(24).map(event)
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), events) })
      await Promise.all([1, 2, 3, 4].map(() => outbox.process({ limit: 24 })))
      expect(dispatched).toHaveLength(24)
      expect(new Set(dispatched).size).toBe(24)
      expect(await db.execute(sql`SELECT status, count(*)::int AS n FROM aonida_outbox.content_outbox_delivery GROUP BY status`)).toEqual([{ status: 'accepted', n: 24 }])
    })
  }, 120_000)

  test('retries transient and ambiguous deliveries with the same event identity, exhausts, and supports operator recovery', async () => {
    await withOutbox(async (outbox, db, dispatched, setDispatch) => {
      const [item] = ids(1).map(event)
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), [item!]) })
      setDispatch(async ({ targets }) => ({ status: 'failed', results: targets.map(target => ({ target, status: 'failed' as const, retryable: true, error: { code: 'HTTP_503', message: 'HTTP 503 unavailable' } })) }))
      expect(await outbox.process({ limit: 1 })).toMatchObject({ retrying: 1 })
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET available_at = clock_timestamp() WHERE event_id = ${item!.id}::uuid`)

      setDispatch(async () => { throw Object.assign(new Error('receiver may already have accepted the event'), { code: 'ECONNRESET' }) })
      expect(await outbox.process({ limit: 1 })).toMatchObject({ retrying: 1 })
      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET available_at = clock_timestamp() WHERE event_id = ${item!.id}::uuid`)

      setDispatch(async ({ targets }) => ({ status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) }))
      expect(await outbox.process({ limit: 1 })).toMatchObject({ accepted: 1 })
      expect(dispatched).toEqual([item!.id, item!.id, item!.id])
      expect(await outbox.retry({ eventId: item!.id, target: 'website' })).toMatchObject({ retried: false, reason: 'not-terminal' })
    }, 120_000)
  })

  test('exhausted deliveries remain inspectable and operator retry starts a fresh bounded attempt budget', async () => {
    await withOutbox(async (outbox, db, _dispatched, setDispatch) => {
      const [item] = ids(1).map(event)
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), [item!]) })
      setDispatch(async ({ targets }) => ({ status: 'failed', results: targets.map(target => ({ target, status: 'failed' as const, retryable: true, error: { code: 'HTTP_503', message: 'HTTP 503 unavailable' } })) }))
      for (let attempt = 1; attempt <= 8; attempt++) {
        await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET available_at = clock_timestamp() WHERE event_id = ${item!.id}::uuid`)
        const result = await outbox.process({ limit: 1 })
        expect(result[attempt === 8 ? 'exhausted' : 'retrying']).toBe(1)
      }
      expect(await outbox.failures()).toMatchObject({ failures: [{ eventId: item!.id, status: 'exhausted', attempts: 8 }] })
      expect(await outbox.retry({ eventId: item!.id, target: 'website' })).toEqual({ retried: true })
      setDispatch(async ({ targets }) => ({ status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) }))
      expect(await outbox.process({ limit: 1 })).toMatchObject({ accepted: 1 })
      expect(await outbox.status()).toMatchObject({ exhausted: { count: 0 }, accepted: { count: 1 } })
    }, 120_000)
  })

  test('caller shutdown leaves an active claim leased for recovery after its owner disappears', async () => {
    await withOutbox(async (outbox, db, dispatched, setDispatch) => {
      const [item] = ids(1).map(event)
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), [item!]) })
      let markStarted!: () => void
      const started = new Promise<void>(resolve => { markStarted = resolve })
      setDispatch(async ({ signal }) => new Promise((_resolve, reject) => {
        markStarted()
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
      const controller = new AbortController()
      const processing = outbox.process({ limit: 1, signal: controller.signal })
      await started
      controller.abort(new Error('worker shutting down'))
      expect(await processing).toMatchObject({ accepted: 0, retrying: 0 })
      expect(await db.execute(sql`SELECT attempts, lease_token IS NOT NULL AS leased FROM aonida_outbox.content_outbox_delivery WHERE event_id = ${item!.id}::uuid`))
        .toEqual([{ attempts: 1, leased: true }])

      await db.execute(sql`UPDATE aonida_outbox.content_outbox_delivery SET lease_until = clock_timestamp() - interval '1 second', available_at = clock_timestamp() WHERE event_id = ${item!.id}::uuid`)
      setDispatch(async ({ targets }) => ({ status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) }))
      expect(await outbox.process({ limit: 1 })).toMatchObject({ accepted: 1 })
      expect(dispatched).toEqual([item!.id, item!.id])
    }, 120_000)
  })
})

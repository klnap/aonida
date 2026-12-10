import { describe, expect, test } from 'bun:test'
import type { OutboxEvent } from '@aonida/runtime/database'
import { postgresOutbox } from '../../modules/native/content/postgres/outbox.js'
import { migrate } from '../src/postgres/migrations.js'
import { createOrm, databaseOf, sql } from '../src/postgres/orm/index.js'
import { migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

const event = (id: string) => ({ id, type: 'content.changed', source: 'https://cms.test/', time: new Date().toISOString(), specversion: '1.0', data: {} }) as unknown as OutboxEvent

async function withOutbox<T>(run: (outbox: ReturnType<typeof postgresOutbox>, db: ReturnType<typeof databaseOf>, dispatched: string[]) => Promise<T>): Promise<T> {
  const folder = await migrationFolder()
  try {
    return await withDatabase(async url => {
      await migrate({ url, folder: folder.folder })
      const orm = await createOrm({ url, maxConnections: 8 })
      const dispatched: string[] = []
      const db = databaseOf(orm.em)
      const outbox = postgresOutbox(query => db.execute(query), {
        source: 'https://cms.test/', targets: ['website'],
        dispatcher: { async dispatch({ events, targets }) { dispatched.push(...events.map(item => item.id)); await new Promise(resolve => setTimeout(resolve, 20)); return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) } } },
      })
      try { return await run(outbox, db, dispatched) } finally { await orm.close() }
    })
  } finally { await folder.dispose() }
}
const count = async (db: ReturnType<typeof databaseOf>, table: string) => Number((await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`))[0].n)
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

  test('concurrent processors claim every delivery exactly once', async () => {
    await withOutbox(async (outbox, db, dispatched) => {
      const events = ids(24).map(event)
      await db.transaction(async tx => { await outbox.append(query => tx.execute(query), events) })
      await Promise.all([1, 2, 3, 4].map(() => outbox.process({ limit: 24 })))
      expect(dispatched).toHaveLength(24)
      expect(new Set(dispatched).size).toBe(24)
      expect(await db.execute(sql`SELECT status, count(*)::int AS n FROM content_outbox_delivery GROUP BY status`)).toEqual([{ status: 'accepted', n: 24 }])
    })
  }, 120_000)
})

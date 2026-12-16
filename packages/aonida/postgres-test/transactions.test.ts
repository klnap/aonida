import { describe, expect, test } from 'vite-plus/test'
import { EntitySchema, MikroORM } from '@mikro-orm/postgresql'
import { sql } from 'kysely'
import { createOrm, databaseOf, sql as tagged } from '../src/database/postgres/orm/index.js'
import { playgroundAdminUrl, withDatabase } from '../../../tooling/testing/postgres/support.js'

interface Note { id: string; title: string; body: string }
const Note = new EntitySchema<Note>({ name: 'Note', tableName: 'notes', properties: { id: { type: 'string', primary: true }, title: { type: 'string' }, body: { type: 'string' } } })
const ledger = new EntitySchema<{ id: string; note: string }>({ name: 'Ledger', tableName: 'ledger', properties: { id: { type: 'string', primary: true }, note: { type: 'string' } } })

async function withOrm<T>(run: (orm: MikroORM, url: string) => Promise<T>): Promise<T> {
  return withDatabase(async (url, raw) => {
    await raw.unsafe('CREATE TABLE notes (id text PRIMARY KEY, title text NOT NULL, body text NOT NULL DEFAULT \'\'); CREATE TABLE ledger (id text PRIMARY KEY, note text NOT NULL)')
    const orm = await MikroORM.init({ clientUrl: url, entities: [Note, ledger], pool: { min: 0, max: 4 }, allowGlobalContext: false })
    try { return await run(orm, url) } finally { await orm.close() }
  })
}
const count = async (orm: MikroORM, table: string) => Number((await databaseOf(orm.em.fork()).execute(tagged`SELECT count(*)::int AS n FROM ${tagged.identifier(table)}`))[0].n)

describe('one transaction for managed entities and SQL', () => {
  test('commits ORM and Kysely writes together', async () => {
    await withOrm(async orm => {
      await orm.em.transactional(async em => {
        em.persist(em.create(Note, { id: 'a', title: 'A', body: '' }))
        await em.flush()
        await sql`INSERT INTO ledger (id, note) VALUES ('l1', 'a')`.execute(em.getKysely())
      })
      expect([await count(orm, 'notes'), await count(orm, 'ledger')]).toEqual([1, 1])
    })
  })

  test.each([
    ['an ORM write', async (em: MikroORM['em']) => { em.persist(em.create(Note, { id: 'x', title: 'X', body: '' })); await em.flush(); throw new Error('boom') }],
    ['a Kysely write', async (em: MikroORM['em']) => { await sql`INSERT INTO ledger (id, note) VALUES ('x', 'x')`.execute(em.getKysely()); throw new Error('boom') }],
    ['both', async (em: MikroORM['em']) => {
      em.persist(em.create(Note, { id: 'x', title: 'X', body: '' })); await em.flush()
      await sql`INSERT INTO ledger (id, note) VALUES ('x', 'x')`.execute(em.getKysely()); throw new Error('boom')
    }],
    ['a failing statement after both', async (em: MikroORM['em']) => {
      em.persist(em.create(Note, { id: 'x', title: 'X', body: '' })); await em.flush()
      await sql`INSERT INTO ledger (id, note) VALUES ('x', 'x')`.execute(em.getKysely())
      await sql`INSERT INTO notes (id, title) VALUES ('x', 'duplicate')`.execute(em.getKysely())
    }],
  ])('rolls everything back after %s', async (_name, work) => {
    await withOrm(async orm => {
      await expect(orm.em.transactional(work)).rejects.toThrow()
      expect([await count(orm, 'notes'), await count(orm, 'ledger')]).toEqual([0, 0])
    })
  })

  test('every statement and savepoint of the adapter wrapper shares one connection', async () => {
    await withOrm(async orm => {
      await databaseOf(orm.em).transaction(async tx => {
        const pid = async (executor: typeof tx) => (await executor.execute(tagged`SELECT pg_backend_pid() AS pid, txid_current() AS tx`))[0]
        const outer = await pid(tx)
        await tx.transaction(async inner => { expect(await pid(inner)).toEqual(outer) })
        expect(await pid(tx)).toEqual(outer)
      })
    })
  })

  test('a savepoint rolls back alone and the outer transaction still commits', async () => {
    await withOrm(async orm => {
      await databaseOf(orm.em).transaction(async tx => {
        await tx.execute(tagged`INSERT INTO ledger (id, note) VALUES ('outer', 'kept')`)
        await expect(tx.transaction(async inner => {
          await inner.execute(tagged`INSERT INTO ledger (id, note) VALUES ('inner', 'lost')`)
          throw new Error('inner failure')
        })).rejects.toThrow('inner failure')
      })
      expect((await databaseOf(orm.em.fork()).execute(tagged`SELECT id FROM ledger`)).map(row => row.id)).toEqual(['outer'])
    })
  })

  test('read-only transactions refuse writes', async () => {
    await withOrm(async orm => {
      await expect(databaseOf(orm.em).transaction(async tx => tx.execute(tagged`INSERT INTO ledger (id, note) VALUES ('x', 'x')`), { readOnly: true })).rejects.toThrow()
      expect(await count(orm, 'ledger')).toBe(0)
    })
  })

  test('a forked EntityManager runs outside the active transaction', async () => {
    await withOrm(async orm => {
      await orm.em.transactional(async em => {
        await sql`INSERT INTO ledger (id, note) VALUES ('t', 't')`.execute(em.getKysely())
        const outside = await sql`SELECT count(*)::int AS n FROM ledger`.execute(em.fork().getKysely())
        expect((outside.rows[0] as { n: number }).n).toBe(0)
        const inside = await sql`SELECT count(*)::int AS n FROM ledger`.execute(em.getKysely())
        expect((inside.rows[0] as { n: number }).n).toBe(1)
      })
    })
  })
})

describe('identity map precautions', () => {
  test('separate contexts never share managed entities', async () => {
    await withOrm(async orm => {
      await orm.em.fork().insert(Note, { id: 'n', title: 'one', body: '' })
      const first = orm.em.fork(), second = orm.em.fork()
      const a = await first.findOneOrFail(Note, 'n'), b = await second.findOneOrFail(Note, 'n')
      expect(a).not.toBe(b)
      a.title = 'changed'
      await first.flush()
      expect((await second.findOneOrFail(Note, 'n')).title).toBe('one')
      expect((await orm.em.fork().findOneOrFail(Note, 'n')).title).toBe('changed')
    })
  })

  test('direct SQL followed by a managed read needs a refresh; a stale flush overwrites only touched columns', async () => {
    await withOrm(async orm => {
      await orm.em.fork().insert(Note, { id: 'n', title: 'one', body: 'original' })
      const em = orm.em.fork()
      const stale = await em.findOneOrFail(Note, 'n')
      await sql`UPDATE notes SET title = 'sql title', body = 'sql body' WHERE id = 'n'`.execute(em.getKysely())
      expect((await em.findOneOrFail(Note, 'n')).title).toBe('one')
      stale.title = 'orm title'
      await em.flush()
      const row = (await sql`SELECT title, body FROM notes WHERE id = 'n'`.execute(em.fork().getKysely())).rows[0] as { title: string; body: string }
      expect(row).toEqual({ title: 'orm title', body: 'sql body' })
      await em.refresh(stale)
      expect(stale.body).toBe('sql body')
    })
  })

  test('the adapter ORM refuses managed access through the global context', async () => {
    const orm = await createOrm({ url: playgroundAdminUrl, maxConnections: 1 })
    try { await expect(orm.em.find('Missing' as never, {})).rejects.toThrow() } finally { await orm.close() }
  })
})

test('a deferred constraint can reject commit after a successful callback without replay', async () => {
  await withOrm(async orm => {
    const db = databaseOf(orm.em)
    await db.execute(tagged`ALTER TABLE ledger ADD FOREIGN KEY (id) REFERENCES notes(id) DEFERRABLE INITIALLY DEFERRED`)
    let completed = 0
    await expect(db.transaction(async tx => {
      await tx.execute(tagged`INSERT INTO ledger VALUES ('missing', 'uncommitted')`)
      completed++
    })).rejects.toMatchObject({ code: '23503' })
    expect(completed).toBe(1)
    expect(await count(orm, 'ledger')).toBe(0)
    await db.transaction(async tx => {
      await tx.execute(tagged`INSERT INTO ledger VALUES ('present', 'valid')`)
      await tx.execute(tagged`INSERT INTO notes (id, title) VALUES ('present', 'valid')`)
    })
    expect(await count(orm, 'ledger')).toBe(1)
  })
})

test('deadlock rolls back the victim completely and never replays either callback', async () => {
  await withOrm(async orm => {
    const db = databaseOf(orm.em)
    await db.execute(tagged`INSERT INTO notes (id, title) VALUES ('a', ''), ('b', '')`)
    let release!: () => void
    const bothLocked = new Promise<void>(resolve => { release = resolve })
    const entered: string[] = []
    const write = (first: string, second: string) => databaseOf(orm.em.fork()).transaction(async tx => {
      await tx.execute(tagged`UPDATE notes SET title = ${first} WHERE id = ${first}`)
      entered.push(first)
      if (entered.length === 2) release()
      await bothLocked
      await tx.execute(tagged`UPDATE notes SET title = ${first} WHERE id = ${second}`)
      return first
    })
    const results = await Promise.allSettled([write('a', 'b'), write('b', 'a')])
    expect(entered.sort()).toEqual(['a', 'b'])
    const winner = results.find(result => result.status === 'fulfilled')
    expect(winner).toBeDefined()
    expect(results.find(result => result.status === 'rejected')?.reason).toMatchObject({ code: '40P01' })
    expect(await db.execute(tagged`SELECT title FROM notes`)).toEqual([{ title: winner!.value }, { title: winner!.value }])
  })
}, 30_000)

test('a saturated one-connection pool recovers after a waiting acquisition fails', async () => {
  await withDatabase(async url => {
    const orm = await createOrm({ url, maxConnections: 1, connectTimeoutSeconds: 1 })
    try {
      const probe = () => databaseOf(orm.em.fork()).execute(tagged`SELECT 1 AS ok`)
      await databaseOf(orm.em).transaction(async tx => {
        await tx.execute(tagged`SELECT 1`)
        await expect(probe()).rejects.toThrow(/timeout/i)
        expect(await tx.execute(tagged`SELECT 1 AS ok`)).toEqual([{ ok: 1 }])
      })
      expect(await probe()).toEqual([{ ok: 1 }])
    } finally { await orm.close() }
  })
}, 15_000)

test('nested calls to another PostgreSQL instance keep their own database and commit boundary', async () => {
  await withDatabase(async (firstUrl, firstSql) => {
    await withDatabase(async (secondUrl, secondSql) => {
      await firstSql`CREATE TABLE markers (id integer)`
      await secondSql`CREATE TABLE markers (id integer)`
      const first = await createOrm({ url: firstUrl })
      const second = await createOrm({ url: secondUrl })
      try {
        await expect(databaseOf(first.em).transaction(async outer => {
          await outer.execute(tagged`INSERT INTO markers VALUES (1)`)
          await databaseOf(second.em).transaction(async inner => {
            await inner.execute(tagged`INSERT INTO markers VALUES (2)`)
            expect(await inner.execute(tagged`SELECT id FROM markers ORDER BY id`)).toEqual([{ id: 2 }])
          })
          throw new Error('rollback first only')
        })).rejects.toThrow('rollback first only')
        expect(await firstSql`SELECT id FROM markers`).toEqual([])
        expect(await secondSql`SELECT id FROM markers`).toEqual([{ id: 2 }])
      } finally { await second.close(); await first.close() }
    })
  })
})

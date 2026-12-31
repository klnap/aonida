import { expect, test } from 'vite-plus/test'
import { createOrm, databaseOf } from '../src/database/postgres/orm/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { sql } from '../src/database/postgres/orm/sql.js'
import { postgresEditorialTasks } from '../../modules/editorial/tasks/postgres.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('editorial tasks persist versioned history and allow one concurrent transition', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const orm = await createOrm({ url, maxConnections: 3 })
    try {
      const database = databaseOf(orm.em)
      const store = postgresEditorialTasks(database)
      const taskId = crypto.randomUUID()
      const created = await store.create({ id:taskId, actorId:'user:creator', now:'2026-03-29T00:30:00Z', draft:{
        title:'Verify attribution', description:'Check the second row.', assigneeId:'user:editor', priority:2,
        dueAt:'2026-03-29T02:00:00+02:00', timeZone:'Europe/Warsaw',
        target:{ model:'articles', documentId:'doc_01', anchor:{ scope:'localized', path:['authors','@itm_00000000000000000000000000'], locale:'pl' }, sourceVersion:7 },
      } })
      expect(created).toMatchObject({ version:1, dueAt:'2026-03-29T00:00:00.000Z', status:'open' })
      expect(await store.history({ taskId, limit:10 })).toMatchObject([{ version:1, action:'create', snapshot:{ version:1 } }])

      const transitions = await Promise.all([
        store.mutate({ actorId:'user:editor', now:'2026-03-29T01:00:00Z', command:{ action:'complete', id:taskId, expectedVersion:1 } }),
        store.mutate({ actorId:'user:creator', now:'2026-03-29T01:00:01Z', command:{ action:'cancel', id:taskId, expectedVersion:1 } }),
      ])
      expect(transitions.filter(Boolean)).toHaveLength(1)
      expect(transitions.filter(value => value === null)).toHaveLength(1)
      const history = await store.history({ taskId, limit:10 })
      expect(history.map(item => item.version)).toEqual([2,1])
      expect(history[0]?.action).toBe(transitions[0]?.status === 'done' || transitions[1]?.status === 'done' ? 'complete' : 'cancel')
      expect(await store.read(taskId)).toMatchObject({ version:2, target:{ model:'articles', documentId:'doc_01' } })
      expect(await database.execute(sql`SELECT count(*)::int AS total FROM public.editorial_task_history WHERE task_id=${taskId}::uuid`))
        .toEqual([{ total:2 }])
    } finally { await orm.close() }
  })
},60_000)

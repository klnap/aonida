import type { EditorialTask, EditorialTaskHistoryEntry } from './domain.js'
import { applyEditorialTaskCommand, createEditorialTask } from './domain.js'
import type { EditorialTaskQuery, EditorialTaskStore } from './storage.js'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Database, Executor } from 'aonida/database/postgres/types'

type Row = Record<string, unknown>
const rows = async (db: Executor, query: ReturnType<typeof sql>): Promise<Row[]> => await db.execute(query) as Row[]
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString()

function task(row: Row): EditorialTask {
  return {
    id: String(row.id), title: String(row.title), ...(typeof row.description === 'string' ? { description: row.description } : {}),
    createdBy: String(row.created_by), assigneeId: String(row.assignee_id), priority: Number(row.priority) as EditorialTask['priority'],
    ...(row.due_at === null ? {} : { dueAt: iso(row.due_at) }), ...(typeof row.time_zone === 'string' ? { timeZone: row.time_zone } : {}),
    status: String(row.status) as EditorialTask['status'], target: row.target as EditorialTask['target'], version: Number(row.version),
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  }
}

const selectTask = sql`id,title,description,created_by,assignee_id,priority,due_at,time_zone,status,target,version,created_at,updated_at`

export function postgresEditorialTasks(db: Database): EditorialTaskStore {
  async function insertHistory(executor: Executor, item: EditorialTask, action: EditorialTaskHistoryEntry['action'], actorId: string, changedAt: string) {
    await executor.execute(sql`INSERT INTO public.editorial_task_history (task_id,version,action,actor_id,changed_at,snapshot)
      VALUES (${item.id}::uuid,${item.version},${action},${actorId},${changedAt},${JSON.stringify(item)}::jsonb)`)
  }

  return {
    async create(input) {
      const item = createEditorialTask(input)
      return db.transaction(async tx => {
        const inserted = await rows(tx, sql`INSERT INTO public.editorial_tasks
          (id,title,description,created_by,assignee_id,priority,due_at,time_zone,status,target,version,created_at,updated_at)
          VALUES (${item.id}::uuid,${item.title},${item.description ?? null},${item.createdBy},${item.assigneeId},${item.priority},
            ${item.dueAt ?? null},${item.timeZone ?? null},${item.status},${JSON.stringify(item.target)}::jsonb,1,${item.createdAt},${item.updatedAt})
          ON CONFLICT DO NOTHING RETURNING ${selectTask}`)
        if (!inserted.length) return null
        await insertHistory(tx, item, 'create', input.actorId, input.now)
        return task(inserted[0]!)
      })
    },
    async read(id) {
      const [row] = await rows(db, sql`SELECT ${selectTask} FROM public.editorial_tasks WHERE id=${id}::uuid`)
      return row ? task(row) : null
    },
    async list(query: EditorialTaskQuery) {
      const conditions = [sql`true`]
      if (query.assigneeId) conditions.push(sql`assignee_id=${query.assigneeId}`)
      if (query.creatorId) conditions.push(sql`created_by=${query.creatorId}`)
      if (query.status) conditions.push(sql`status=${query.status}`)
      if (query.priority !== undefined) conditions.push(sql`priority=${query.priority}`)
      if (query.model) conditions.push(sql`target->>'model'=${query.model}`)
      if (query.dueBefore) conditions.push(sql`due_at <= ${query.dueBefore}`)
      if (query.dueAfter) conditions.push(sql`due_at >= ${query.dueAfter}`)
      const where = sql.join(conditions, sql` AND `)
      const [count] = await rows(db, sql`SELECT count(*)::int AS total FROM public.editorial_tasks WHERE ${where}`)
      const found = await rows(db, sql`SELECT ${selectTask} FROM public.editorial_tasks WHERE ${where}
        ORDER BY updated_at DESC,id DESC LIMIT ${query.limit} OFFSET ${query.offset}`)
      return { items: found.map(task), total: Number(count?.total ?? 0) }
    },
    async history(input) {
      const conditions = [sql`task_id=${input.taskId}::uuid`]
      if (input.beforeVersion !== undefined) conditions.push(sql`version < ${input.beforeVersion}`)
      const found = await rows(db, sql`SELECT task_id,version,action,actor_id,changed_at,snapshot
        FROM public.editorial_task_history WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY version DESC LIMIT ${input.limit}`)
      return found.map(row => ({ taskId: String(row.task_id), version: Number(row.version), action: String(row.action) as EditorialTaskHistoryEntry['action'],
        actorId: String(row.actor_id), changedAt: iso(row.changed_at), snapshot: row.snapshot as EditorialTask }))
    },
    async mutate(input) {
      return db.transaction(async tx => {
        const [currentRow] = await rows(tx, sql`SELECT ${selectTask} FROM public.editorial_tasks WHERE id=${input.command.id}::uuid FOR UPDATE`)
        if (!currentRow) return null
        const current = task(currentRow)
        if (current.version !== input.command.expectedVersion) return null
        const next = applyEditorialTaskCommand(current, input.command, input.actorId, input.now)
        const updated = await rows(tx, sql`UPDATE public.editorial_tasks SET title=${next.title},description=${next.description ?? null},
          assignee_id=${next.assigneeId},priority=${next.priority},due_at=${next.dueAt ?? null},time_zone=${next.timeZone ?? null},
          status=${next.status},target=${JSON.stringify(next.target)}::jsonb,version=${next.version},updated_at=${next.updatedAt}
          WHERE id=${next.id}::uuid AND version=${current.version} RETURNING ${selectTask}`)
        if (!updated.length) return null
        await insertHistory(tx, next, input.command.action, input.actorId, input.now)
        return task(updated[0]!)
      })
    },
  }
}

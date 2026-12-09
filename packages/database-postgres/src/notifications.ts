import { sql } from './orm/index.js'
import type { Executor, SQL } from './orm/index.js'
import type { NotificationPage, NotificationRecord, StoredNotificationInput } from '@aonida/backend/notifications'
import type { NotificationStorage } from '@aonida/backend/database'

type Row = Record<string, unknown>
const rows = async (db: Executor, query: SQL) => await db.execute(query) as Row[]
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString()
const decodeCursor = (cursor: string | undefined) => {
  if (!cursor || cursor.length > 200) return undefined
  try {
    const [date, id, ...extra] = Buffer.from(cursor, 'base64url').toString('utf8').split('|')
    if (extra.length || !date || !id || !Number.isFinite(Date.parse(date)) || !/^[0-9a-f-]{36}$/i.test(id)) return undefined
    return { date, id }
  } catch { return undefined }
}
const encodeCursor = (date: string, id: string) => Buffer.from(`${date}|${id}`).toString('base64url')

function notification(row: Row): NotificationRecord {
  return {
    id: String(row.id), type: String(row.type), category: String(row.category),
    data: row.data as Readonly<Record<string, unknown>>, actorId: typeof row.actor_id === 'string' ? row.actor_id : null,
    resource: row.resource as NotificationRecord['resource'], groupKey: typeof row.group_key === 'string' ? row.group_key : null,
    createdAt: iso(row.created_at), readAt: row.read_at ? iso(row.read_at) : null,
  }
}

/** Queries are always recipient-scoped; foreign keys bind recipients to native IAM users. */
export function postgresNotifications(db: Executor): NotificationStorage {
  return {
    async create(input: StoredNotificationInput) {
      const result = await rows(db, sql`with eligible as materialized (
        select user_id from cms_users where user_id = ${input.recipientId} and status = 'active' for share
      ), inserted as (
        insert into cms_notifications
          (id, recipient_id, type, category, data, actor_id, resource, group_key, idempotency_key, created_at)
        select ${crypto.randomUUID()}, user_id, ${input.type}, ${input.category}, ${JSON.stringify(input.data)}::jsonb,
          ${input.actorId ?? null}, ${input.resource ? JSON.stringify(input.resource) : null}::jsonb,
          ${input.groupKey ?? null}, ${input.idempotencyKey}, now()
        from eligible on conflict (recipient_id, idempotency_key) do nothing returning id
      ) select exists(select 1 from inserted) as created, exists(select 1 from eligible) as eligible`)
      if (result[0]?.created === true) return 'created'
      return result[0]?.eligible === true ? 'duplicate' : 'ineligible'
    },
    async list(input): Promise<NotificationPage> {
      const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 20)))
      const cursor = decodeCursor(input.cursor)
      if (input.cursor && !cursor) throw new TypeError('Invalid notification cursor.')
      const clauses: SQL[] = [sql`recipient_id = ${input.recipientId}`]
      const visibleResource = input.resourceFreeOnly ? sql` and resource is null` : sql``
      if (input.resourceFreeOnly) clauses.push(sql`resource is null`)
      if (input.category) clauses.push(sql`category = ${input.category}`)
      if (input.type) clauses.push(sql`type = ${input.type}`)
      if (input.unread) clauses.push(sql`read_at is null`)
      if (cursor) clauses.push(sql`(created_at, id) < (${cursor.date}::timestamptz, ${cursor.id}::uuid)`)
      const [result, count] = await Promise.all([
        rows(db, sql`select id, type, category, data, actor_id, resource, group_key, created_at, read_at
          from cms_notifications where ${sql.join(clauses, sql` and `)}
          order by created_at desc, id desc limit ${limit + 1}`),
        rows(db, sql`select count(*)::int as count from cms_notifications where recipient_id = ${input.recipientId} and read_at is null${visibleResource}`),
      ])
      const page = result.slice(0, limit).map(notification)
      const last = page.at(-1)
      return { items: page, nextCursor: result.length > limit && last ? encodeCursor(last.createdAt, last.id) : null, unreadCount: Number(count[0]?.count ?? 0) }
    },
    async setRead(input) {
      if (!input.ids.length) return 0
      const visibleResource = input.resourceFreeOnly ? sql` and resource is null` : sql``
      const result = await rows(db, input.read
        ? sql`update cms_notifications set read_at = coalesce(read_at, now()) where recipient_id = ${input.recipientId} and id = any(${input.ids}::uuid[])${visibleResource} returning id`
        : sql`update cms_notifications set read_at = null where recipient_id = ${input.recipientId} and id = any(${input.ids}::uuid[])${visibleResource} returning id`)
      return result.length
    },
    async markAllRead(recipientId, resourceFreeOnly) {
      const visibleResource = resourceFreeOnly ? sql` and resource is null` : sql``
      const result = await rows(db, sql`with changed as (
        update cms_notifications set read_at = now() where recipient_id = ${recipientId} and read_at is null${visibleResource} returning 1
      ) select count(*)::int as count from changed`)
      return Number(result[0]?.count ?? 0)
    },
    async preferences(recipientId) {
      const result = await rows(db, sql`select category, channel, enabled from cms_notification_preferences where recipient_id = ${recipientId} order by category, channel`)
      return result.map(row => ({ category: String(row.category), channel: row.channel as 'inApp' | 'email', enabled: row.enabled === true }))
    },
    async savePreferences(recipientId, preferences) {
      await db.execute(sql`delete from cms_notification_preferences where recipient_id = ${recipientId}`)
      for (const preference of preferences) await db.execute(sql`insert into cms_notification_preferences (recipient_id, category, channel, enabled)
        values (${recipientId}, ${preference.category}, ${preference.channel}, ${preference.enabled})`)
    },
    async prune(cutoff, limit) {
      const result = await rows(db, sql`with expired as (
        select id from cms_notifications where created_at < ${cutoff}::timestamptz order by created_at limit ${Math.max(1, Math.min(limit, 5000))}
      ), deleted as (
        delete from cms_notifications n using expired where n.id = expired.id returning 1
      ) select count(*)::int as count from deleted`)
      return Number(result[0]?.count ?? 0)
    },
  }
}

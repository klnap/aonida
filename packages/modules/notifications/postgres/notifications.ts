import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import type { NotificationChannel, NotificationPage, NotificationRecord, NotificationResource, StoredNotificationInput, NotificationStorage } from '../types.js'
import { postgresNotificationDeliveries } from './deliveries.js'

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
const visible = (resources: readonly NotificationResource[] | undefined) => resources === undefined ? sql`true`
  : resources.length ? sql`(resource is null or resource in (select value from jsonb_array_elements(${JSON.stringify(resources)}::jsonb)))`
    : sql`resource is null`

function notification(row: Row): NotificationRecord {
  return {
    id: String(row.id), type: String(row.type), category: String(row.category),
    data: row.data as Readonly<Record<string, unknown>>, actorId: typeof row.actor_id === 'string' ? row.actor_id : null,
    resource: row.resource as NotificationRecord['resource'], groupKey: typeof row.group_key === 'string' ? row.group_key : null,
    createdAt: iso(row.created_at), readAt: row.read_at ? iso(row.read_at) : null,
  }
}

/** Queries are always recipient-scoped; foreign keys bind recipients to native IAM users. */
export function postgresNotifications(db: Executor, activeUser: (id: string, lock: boolean) => SQL): NotificationStorage {
  const activeRecipient = (id: string) => sql`recipient_id = ${id} AND EXISTS (${activeUser(id, false)})`
  return {
    async create(input: StoredNotificationInput) {
      const result = await rows(db, sql`with eligible as materialized (
        ${activeUser(input.recipientId, true)}
      ), inserted as (
        insert into public.cms_notifications
          (id, recipient_id, type, category, data, actor_id, resource, group_key, idempotency_key, created_at)
        select ${crypto.randomUUID()}, user_id, ${input.type}, ${input.category}, ${JSON.stringify(input.data)}::jsonb,
          ${input.actorId ?? null}, ${input.resource ? JSON.stringify(input.resource) : null}::jsonb,
          ${input.groupKey ?? null}, ${input.idempotencyKey}, now()
        from eligible where not exists (
          select 1 from public.cms_notifications
          where recipient_id = ${input.recipientId} and type = ${input.type} and idempotency_key = ${input.legacyKey ?? null}
        ) on conflict (recipient_id, idempotency_key) do nothing returning id
      ) select exists(select 1 from inserted) as created, exists(select 1 from eligible) as eligible`)
      if (result[0]?.created === true) return 'created'
      return result[0]?.eligible === true ? 'duplicate' : 'ineligible'
    },
    async list(input): Promise<NotificationPage> {
      const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 20)))
      const cursor = decodeCursor(input.cursor)
      if (input.cursor && !cursor) throw new TypeError('Invalid notification cursor.')
      const base = sql`${activeRecipient(input.recipientId)} and ${visible(input.visibleResources)}`
      const clauses: SQL[] = [base]
      if (input.id) clauses.push(sql`id = ${input.id}::uuid`)
      if (input.category) clauses.push(sql`category = ${input.category}`)
      if (input.type) clauses.push(sql`type = ${input.type}`)
      if (input.unread) clauses.push(sql`read_at is null`)
      if (cursor) clauses.push(sql`(created_at, id) < (${cursor.date}::timestamptz, ${cursor.id}::uuid)`)
      const [result, count] = await Promise.all([
        rows(db, sql`select id, type, category, data, actor_id, resource, group_key, created_at, created_at::text as cursor_time, read_at
          from public.cms_notifications where ${sql.join(clauses, sql` and `)}
          order by created_at desc, id desc limit ${limit + 1}`),
        rows(db, sql`select count(*)::int as count from public.cms_notifications where ${base} and read_at is null`),
      ])
      const page = result.slice(0, limit).map(notification)
      const last = page.at(-1)
      return { items: page, nextCursor: result.length > limit && last ? encodeCursor(String(result[limit - 1]?.cursor_time), last.id) : null, unreadCount: Number(count[0]?.count ?? 0) }
    },
    async linkedResources(input) {
      const clauses = [activeRecipient(input.recipientId), sql`resource is not null`]
      if (input.after) clauses.push(sql`resource > ${JSON.stringify(input.after)}::jsonb`)
      if (input.ids) clauses.push(sql`id = any(${input.ids}::uuid[])`)
      if (input.unread) clauses.push(sql`read_at is null`)
      const result = await rows(db, sql`select distinct resource from public.cms_notifications
        where ${sql.join(clauses, sql` and `)} order by resource limit ${Math.max(1, Math.min(100, input.limit))}`)
      return result.map(row => row.resource as NotificationResource)
    },
    async setRead(input) {
      if (!input.ids.length) return 0
      const timestamp = input.read ? sql`coalesce(read_at, now())` : sql`null`
      const result = await rows(db, sql`update public.cms_notifications set read_at = ${timestamp}
        where ${activeRecipient(input.recipientId)} and id = any(${input.ids}::uuid[]) and ${visible(input.visibleResources)} returning id`)
      return result.length
    },
    async markAllRead(recipientId, visibleResources) {
      const result = await rows(db, sql`with changed as (
        update public.cms_notifications set read_at = now() where ${activeRecipient(recipientId)} and read_at is null and ${visible(visibleResources)} returning 1
      ) select count(*)::int as count from changed`)
      return Number(result[0]?.count ?? 0)
    },
    async preferences(recipientId) {
      const result = await rows(db, sql`select category, channel, enabled from public.cms_notification_preferences where ${activeRecipient(recipientId)} order by category, channel`)
      return result.map(row => ({ category: String(row.category), channel: row.channel as NotificationChannel, enabled: row.enabled === true }))
    },
    async savePreferences(recipientId, preferences) {
      const eligible = await rows(db, activeUser(recipientId, true))
      if (!eligible.length) return
      await db.execute(sql`delete from public.cms_notification_preferences where recipient_id = ${recipientId}`)
      for (const preference of preferences) await db.execute(sql`insert into public.cms_notification_preferences (recipient_id, category, channel, enabled)
        values (${recipientId}, ${preference.category}, ${preference.channel}, ${preference.enabled})`)
    },
    async prune(cutoff, limit) {
      const result = await rows(db, sql`with expired as (
        select id from public.cms_notifications where created_at < ${cutoff}::timestamptz order by created_at limit ${Math.max(1, Math.min(limit, 5000))}
      ), deleted as (
        delete from public.cms_notifications n using expired where n.id = expired.id returning 1
      ) select count(*)::int as count from deleted`)
      return Number(result[0]?.count ?? 0)
    },
    deliveries: postgresNotificationDeliveries(db),
  }
}

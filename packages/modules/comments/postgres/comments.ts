import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { commentAnchorKey } from "../types.js"
import { planSelectionMappings } from '../selection-mapping.js'
import type { CommentAnchor, CommentEntry, CommentIdentity, CommentPart, CommentSelection, EditorPresence } from "../types.js"
import type { CommentStorage, StoredCommentThread } from "../storage.js"
import type { DocumentReference } from '../../content/persistence.js'

type Row = Record<string, unknown>

const rows = async (db: Executor, query: SQL) => await db.execute(query) as Row[]
const identity = (input: DocumentReference) => sql`t.model = ${input.model} and t.document_id = ${input.id}`
const time = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString()

function entry(row: Row): CommentEntry {
  return { id: String(row.id), author: row.author as CommentIdentity, content: row.content as readonly CommentPart[],
    createdAt: time(row.created_at), editedAt: row.edited_at ? time(row.edited_at) : null, version: Number(row.version) }
}

function replyReference(row: Row) {
  const author = row.reply_target_author as CommentIdentity | null
  if (!author || typeof author.name !== 'string') return null
  const content = row.reply_target_content as readonly CommentPart[] | null
  const text = Array.isArray(content)
    ? content.map(part => part.type === 'text' ? part.text : part.type === 'mention' ? `@${part.label}` : '').join('')
      .replace(/\s+/gu, ' ').trim()
    : ''
  return { authorName: author.name, excerpt: text.length > 180 ? `${text.slice(0, 179).trimEnd()}…` : text }
}

function thread(row: Row): StoredCommentThread {
  return { id: String(row.id), anchor: row.public_anchor as CommentAnchor,
    ...(typeof row.detached_quote === 'string' ? { detachedQuote: row.detached_quote } : {}),
    root: entry(row.root as Row), replies: Number(row.replies),
    resolvedBy: row.resolved_by as CommentIdentity | null, resolvedAt: row.resolved_at ? time(row.resolved_at) : null, version: Number(row.version) }
}

const threadProjection = sql`t.*, (t.anchor - 'originalSelection' - 'selectionMapping') as public_anchor, to_jsonb(c) as root,
  case when not (t.anchor ? 'selection') then t.anchor #>> '{originalSelection,quote}' end as detached_quote,
  (select count(*)::int from public.editorial_comments r where r.thread_id = t.id and not r.is_root) as replies`
const threadJoin = sql`public.editorial_comment_threads t join public.editorial_comments c on c.thread_id = t.id and c.is_root`

export function postgresComments(db: Executor): CommentStorage {
  async function insert(threadId: string, comment: CommentEntry, root: boolean) {
    await db.execute(sql`insert into public.editorial_comments (id, thread_id, is_root, author, content, created_at, reply_to_comment_id)
      values (${comment.id}, ${threadId}, ${root}, ${JSON.stringify(comment.author)}::jsonb, ${JSON.stringify(comment.content)}::jsonb, ${comment.createdAt}, ${comment.replyToCommentId ?? null})`)
  }

  function trackedAnchor(anchor: CommentAnchor) {
    if (anchor.scope === 'document' || !anchor.selection) return anchor
    const { sourceVersion } = anchor.selection
    return { ...anchor, selectionMapping: { sourceVersion, targetVersion: sourceVersion } }
  }

  return {
    async presence(input) {
      const result = await rows(db, sql`select actor, locale, field_path, activity, updated_at, expires_at
        from public.cms_editor_presence where model = ${input.model} and document_id = ${input.id} and expires_at > now()
        order by updated_at desc, actor_id, session_id, client_id`)
      return result.map((row): EditorPresence => ({ actor: row.actor as CommentIdentity,
        locale: typeof row.locale === 'string' ? row.locale : null,
        fieldPath: Array.isArray(row.field_path) ? row.field_path as string[] : null,
        activity: 'editing', updatedAt: time(row.updated_at), expiresAt: time(row.expires_at) }))
    },
    async heartbeat(input) {
      await db.execute(sql`insert into public.cms_editor_presence
        (model, document_id, actor_id, session_id, client_id, actor, locale, field_path, activity, updated_at, expires_at)
        values (${input.model}, ${input.id}, ${input.actor.id}, ${input.sessionId}, ${input.clientId}, ${JSON.stringify(input.actor)}::jsonb,
          ${input.locale}, ${input.fieldPath ? JSON.stringify(input.fieldPath) : null}::jsonb, 'editing', ${input.now.toISOString()}, ${input.expiresAt.toISOString()})
        on conflict (model, document_id, session_id, client_id) do update set
          actor_id = excluded.actor_id, actor = excluded.actor, locale = excluded.locale, field_path = excluded.field_path,
          activity = excluded.activity, updated_at = excluded.updated_at, expires_at = excluded.expires_at`)
    },
    async leave(input) {
      await db.execute(sql`delete from public.cms_editor_presence where model = ${input.model} and document_id = ${input.id}
        and actor_id = ${input.actorId} and session_id = ${input.sessionId} and client_id = ${input.clientId}`)
    },
    async prunePresence(limit = 500) {
      const result = await rows(db, sql`with expired as (
          select ctid from public.cms_editor_presence where expires_at <= now() order by expires_at limit ${limit}
        ) delete from public.cms_editor_presence p using expired where p.ctid = expired.ctid returning p.client_id`)
      return result.length
    },
    async anchors(input) {
      return (await rows(db, sql`select (t.anchor - 'selection' - 'originalSelection' - 'selectionMapping') as anchor,
          (count(*) filter (where t.resolved_at is null))::int as open
        from public.editorial_comment_threads t where ${identity(input)} group by t.anchor_key, (t.anchor - 'selection' - 'originalSelection' - 'selectionMapping')`))
        .map(row => ({ anchor: row.anchor as CommentAnchor, open: Number(row.open) }))
    },
    async selections(input) {
      if (!input.keys.length) return []
      const result = await rows(db, sql`select t.id, (t.anchor - 'originalSelection' - 'selectionMapping') as anchor
        from public.editorial_comment_threads t where ${identity(input)}
          and t.anchor_key in (select jsonb_array_elements_text(${JSON.stringify(input.keys)}::jsonb))
          and t.anchor ? 'selection'
        order by t.created_at desc, t.id desc limit ${input.limit}`)
      return result.map(row => ({ threadId: String(row.id), anchor: row.anchor as CommentAnchor }))
    },
    async list(input) {
      if (!input.keys.length) return []
      const clauses = [identity(input), sql`t.anchor_key in (select jsonb_array_elements_text(${JSON.stringify(input.keys)}::jsonb))`]
      if (input.anchorKey) clauses.push(sql`t.anchor_key = ${input.anchorKey}`)
      if (input.scope !== 'all') clauses.push(input.scope === 'document' ? sql`t.anchor_key = 'document'` : sql`t.anchor_key <> 'document'`)
      if (input.status !== 'all') clauses.push(input.status === 'open' ? sql`t.resolved_at is null` : sql`t.resolved_at is not null`)
      const result = await rows(db, sql`select ${threadProjection} from ${threadJoin} where ${sql.join(clauses, sql` and `)}
        order by t.created_at desc, t.id desc limit ${input.limit} offset ${input.offset}`)
      return result.map(thread)
    },
    async get(input) {
      const row = (await rows(db, sql`select ${threadProjection} from ${threadJoin}
        where ${identity(input)} and t.id = ${input.threadId} ${input.lock ? sql`for update of t` : sql``}`))[0]
      return row ? thread(row) : null
    },
    async findTargets(input) {
      if (!input.length) return []
      const result = await rows(db, sql`select t.model, t.document_id, (t.anchor - 'originalSelection' - 'selectionMapping') as anchor, t.id as thread_id, c.id as comment_id
        from jsonb_to_recordset(${JSON.stringify(input)}::jsonb) as target("threadId" text, "commentId" text)
        join public.editorial_comment_threads t on t.id = target."threadId"
        join public.editorial_comments c on c.thread_id = t.id and c.id = target."commentId"`)
      return result.map(row => ({ model: String(row.model), id: String(row.document_id), anchor: row.anchor as CommentAnchor,
        threadId: String(row.thread_id), commentId: String(row.comment_id) }))
    },
    async create(input) {
      await db.execute(sql`insert into public.editorial_comment_threads (id, model, document_id, anchor_key, anchor, created_at)
        values (${input.threadId}, ${input.model}, ${input.id}, ${commentAnchorKey(input.anchor)}, ${JSON.stringify(trackedAnchor(input.anchor))}::jsonb, ${input.root.createdAt})`)
      await insert(input.threadId, input.root, true)
    },
    async replies(threadId, offset, limit, around) {
      const targetCte = around ? sql`target as (
        select created_at, id from public.editorial_comments
        where thread_id = ${threadId} and id = ${around} and not is_root
      ),` : sql``
      const requestedOffset = around ? sql`case when exists (select 1 from target) then coalesce((
        select ((count(*) / ${limit}) * ${limit})::int
        from public.editorial_comments prior cross join target
        where prior.thread_id = ${threadId} and not prior.is_root
          and (prior.created_at, prior.id) < (target.created_at, target.id)
      ), -1) else -1 end` : sql`${offset}::int`
      const targetFound = around ? sql`exists (select 1 from target)` : sql`true`
      const result = await rows(db, sql`with ${targetCte} requested as (
          select ${requestedOffset} as page_offset, ${targetFound} as target_found
        )
        select requested.page_offset, requested.target_found, c.id, c.thread_id, c.is_root, c.author, c.content,
          c.created_at, c.edited_at, c.version, c.reply_to_comment_id,
          target.author as reply_target_author, target.content as reply_target_content
        from requested left join lateral (
          select comment.* from public.editorial_comments comment
          where comment.thread_id = ${threadId} and not comment.is_root
          order by comment.created_at, comment.id
          limit ${limit + 1} offset greatest(requested.page_offset, 0)
        ) c on requested.page_offset >= 0
        left join public.editorial_comments target on target.id = c.reply_to_comment_id and target.thread_id = c.thread_id
        order by c.created_at, c.id`)
      const first = result[0]
      if (!first) return { items: [], offset, next: null, previous: null, targetFound: !around }
      const pageOffset = Number(first.page_offset)
      if (pageOffset < 0) return { items: [], offset, next: null, previous: null, targetFound: false }
      const comments = result.filter(row => row.id !== null)
      const items = comments.slice(0, limit).map(row => {
        const value = entry(row)
        const replyToCommentId = typeof row.reply_to_comment_id === 'string' ? row.reply_to_comment_id : undefined
        return replyToCommentId ? {
          ...value,
          replyToCommentId,
          replyReference: row.reply_target_author ? replyReference(row) : null,
        } : value
      })
      return {
        items,
        offset: pageOffset,
        next: comments.length > limit ? pageOffset + limit : null,
        previous: pageOffset > 0 ? Math.max(0, pageOffset - limit) : null,
        targetFound: Boolean(first.target_found),
      }
    },
    async replyTarget(threadId, commentId) {
      return (await rows(db, sql`select id from public.editorial_comments
        where thread_id = ${threadId} and id = ${commentId} limit 1`)).length === 1
    },
    async participants(threadId) {
      const result = await rows(db, sql`select distinct author ->> 'id' as id from public.editorial_comments where thread_id = ${threadId}`)
      return result.flatMap(row => typeof row.id === 'string' ? [row.id] : [])
    },
    async reply(threadId, comment) {
      await insert(threadId, comment, false)
      await db.execute(sql`update public.editorial_comment_threads set version = version + 1 where id = ${threadId}`)
    },
    async edit(input) {
      const edited = await rows(db, sql`update public.editorial_comments set content = ${JSON.stringify(input.content)}::jsonb,
        edited_at = ${input.editedAt}, version = version + 1
        where thread_id = ${input.threadId} and id = ${input.commentId} and author ->> 'id' = ${input.actorId} and version = ${input.version}
        returning id`)
      return edited.length === 1
    },
    async delete(input) {
      const deleted = await rows(db, sql`delete from public.editorial_comments c using public.editorial_comment_threads t
        where c.thread_id = t.id and t.id = ${input.threadId} and c.id = ${input.commentId}
          and c.author ->> 'id' = ${input.actorId} and c.version = ${input.version}
        returning c.id, c.is_root`)
      if (deleted.length !== 1) return false
      if (deleted[0]?.is_root === true) {
        await db.execute(sql`delete from public.editorial_comment_threads where id = ${input.threadId}`)
      } else {
        await db.execute(sql`update public.editorial_comment_threads set version = version + 1 where id = ${input.threadId}`)
      }
      return true
    },
    async resolve(input) {
      const updated = await rows(db, sql`update public.editorial_comment_threads set resolved_at = ${input.resolvedAt},
        resolved_by = ${input.actor ? JSON.stringify(input.actor) : null}::jsonb, version = version + 1
        where id = ${input.threadId} and version = ${input.version} returning id`)
      return updated.length === 1
    },
    async mapSelections(input) {
      // Only lock inline threads on the affected fields. A page is bounded even
      // when a busy document has many overlapping selections.
      const limit = 128
      for (const group of await planSelectionMappings(input)) {
        const mapped = new Map(group.mapped.map(item => [item.threadId, item.selection]))
        let after: string | undefined
        while (true) {
          const page = await rows(db, sql`select t.id, t.anchor_key, t.anchor->'selection' as selection,
              t.anchor #> '{selectionMapping,targetVersion}' as mapped_version
            from public.editorial_comment_threads t where ${identity(input)}
              and t.anchor_key = ${group.key}
              and t.anchor ? 'selection' ${after ? sql`and t.id > ${after}` : sql``}
            order by t.id limit ${limit} for update`)
          if (!page.length) break
          const changes = page.map(row => {
            const existing = row.selection as CommentSelection
            const sourceVersion = row.mapped_version ?? existing.sourceVersion
            const hint = mapped.get(String(row.id))
            const next = sourceVersion === existing.sourceVersion && sourceVersion === input.sourceVersion
              ? (group.preserveOffsets ? existing : hint && group.accepts(existing, hint) ? hint : null) : null
            return { id: String(row.id), key: String(row.anchor_key), selection: next ? { ...next, version: 1, sourceVersion: input.targetVersion, sourceUpdatedAt: input.targetUpdatedAt } : null }
          })
          await db.execute(sql`update public.editorial_comment_threads t
            set anchor = (t.anchor - 'selection') || jsonb_build_object(
              'originalSelection', coalesce(t.anchor->'originalSelection', t.anchor->'selection'),
              'selectionMapping', jsonb_build_object('sourceVersion', ${input.sourceVersion}::int, 'targetVersion', ${input.targetVersion}::int)
            ) || case when change.selection is null then '{}'::jsonb else jsonb_build_object('selection', change.selection) end,
            version = t.version + 1
            from jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) as change(id text, key text, selection jsonb)
            where ${identity(input)} and t.id = change.id and t.anchor_key = change.key`)
          if (page.length < limit) break
          after = String(page.at(-1)!.id)
        }
      }
    },
    async reattach(input) {
      // Keep the first quotation in storage. The normal thread and link
      // projections omit it because current access does not prove old visibility.
      const replacement = JSON.stringify(trackedAnchor(input.anchor))
      const updated = await rows(db, sql`update public.editorial_comment_threads
        set anchor = ${replacement}::jsonb || jsonb_build_object('originalSelection',
              coalesce(anchor->'originalSelection', anchor->'selection', ${replacement}::jsonb->'selection')),
            anchor_key = ${commentAnchorKey(input.anchor)}, version = version + 1
        where id = ${input.threadId} and version = ${input.version}
        returning id`)
      return updated.length === 1
    },
  }
}

export function commentCounts(input: DocumentReference): SQL {
  return sql`(SELECT count(*)::int FROM public.editorial_comment_threads WHERE model = ${input.model} AND document_id = ${input.id}) AS threads,
            (SELECT count(*)::int FROM public.editorial_comments c JOIN public.editorial_comment_threads t ON t.id = c.thread_id
              WHERE t.model = ${input.model} AND t.document_id = ${input.id}) AS comments`
}

export async function purgeComments(executor: Executor, input: DocumentReference) {
  await executor.execute(sql`DELETE FROM public.editorial_comment_threads WHERE model = ${input.model} AND document_id = ${input.id}`)
}

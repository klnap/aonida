import { OperationError } from 'aonida/errors'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { DocumentReference, EditorIdentity, LeaseStore } from '../persistence.js'

function conflict(): never {
  throw new OperationError('CONCURRENCY_CONFLICT', 'Editing access changed. Review the current document before saving.')
}

// Callers serialize coordination and mutations on the same document integrity lock.
export function fieldLeases(db: Executor): LeaseStore {
  const target = (ref: DocumentReference) => sql`model = ${ref.model} AND document_id = ${ref.id}`
  const owner = (editor: EditorIdentity) => sql`session_id = ${editor.sessionId} AND user_id = ${editor.userId} AND client_id = ${editor.clientId}::uuid`
  return {
    async verify(editor) {
      const [row] = await db.execute(sql`SELECT 1 FROM public.session s JOIN public.cms_users u ON u.user_id = s."userId" AND u.status = 'active'
        WHERE s.id = ${editor.sessionId} AND s."userId" = ${editor.userId}
          AND s."updatedAt" BETWEEN s."createdAt" AND clock_timestamp()
          AND s."updatedAt" + interval '1 hour' > clock_timestamp() AND s."expiresAt" > clock_timestamp()
          AND s."createdAt" + interval '24 hours' > clock_timestamp()
          ${editor.administrator ? sql`AND EXISTS (SELECT FROM public.cms_administrators a WHERE a.user_id = u.user_id FOR SHARE)` : sql``}
          FOR SHARE OF s, u`)
      if (!row) conflict()
    },
    async coordinate(ref, editor, action, paths) {
      // Clients send all held fences. A targeted release must retain sibling leases.
      const proof = JSON.stringify(editor.fences, action === 'release' && paths.length ? [...paths] : undefined)
      if (action === 'acquire') {
        // An expired session cannot authenticate a release. Under the document
        // lock, require positive expiry evidence. A revoked or missing session
        // keeps its original fence until the field lease deadline.
        await db.execute(sql`DELETE FROM public.field_leases held
          WHERE ${target(ref)} AND path IN (SELECT jsonb_array_elements_text(${JSON.stringify(paths)}::jsonb))
            AND EXISTS (SELECT 1 FROM public.session s
              WHERE s.id = held.session_id AND s."userId" = held.user_id
                AND (s."expiresAt" <= clock_timestamp()
                OR s."updatedAt" + interval '1 hour' <= clock_timestamp()
                OR s."createdAt" + interval '24 hours' <= clock_timestamp()))`)

        const acquired = await db.execute(sql`INSERT INTO public.field_leases AS held
          (model, document_id, path, user_id, session_id, client_id, expires_at)
          SELECT ${ref.model}, ${ref.id}, path, ${editor.userId}, ${editor.sessionId}, ${editor.clientId}::uuid,
            clock_timestamp() + interval '60 seconds'
          FROM jsonb_array_elements_text(${JSON.stringify(paths)}::jsonb) AS requested(path)
          ON CONFLICT (model, document_id, path) DO UPDATE SET
            user_id = excluded.user_id, session_id = excluded.session_id, client_id = excluded.client_id,
            fence = CASE WHEN held.expires_at > clock_timestamp() THEN held.fence ELSE excluded.fence END,
            expires_at = excluded.expires_at
          WHERE held.expires_at <= clock_timestamp() OR
            (held.session_id = excluded.session_id AND held.client_id = excluded.client_id
              AND held.user_id = excluded.user_id AND held.fence::text = (${proof}::jsonb ->> held.path))
          RETURNING path`)
        if (acquired.length !== paths.length) conflict()
      } else if (action === 'sync' && Object.keys(editor.fences).length) {
        const renewed = await db.execute(sql`UPDATE public.field_leases
          SET expires_at = clock_timestamp() + interval '60 seconds'
          WHERE ${target(ref)} AND ${owner(editor)} AND expires_at > clock_timestamp()
            AND fence::text = (${proof}::jsonb ->> path) RETURNING path`)
        if (renewed.length !== Object.keys(editor.fences).length) conflict()
      } else if (action === 'release' || action === 'leave') {
        await db.execute(sql`DELETE FROM public.field_leases WHERE ${target(ref)} AND ${owner(editor)}
          AND fence::text = (${proof}::jsonb ->> path)`)
      }
      const rows = await db.execute(sql`SELECT path, expires_at, user_id, u.name, CASE WHEN ${owner(editor)} THEN fence END AS fence
        FROM public.field_leases JOIN public."user" u ON u.id = user_id WHERE ${target(ref)} AND expires_at > clock_timestamp()`)
      return rows.map(row => ({ key: String(row.path), participant: { id: 'user:' + row.user_id, name: String(row.name) }, expiresAt: new Date(row.expires_at).toISOString(),
        ...(row.fence ? { fence: String(row.fence) } : {}) }))
    },
    async guard(ref, paths, editor) {
      // A failed guard or later write rolls the deletion back with the document.
      const rows = editor?.releaseOnSave ? await db.execute(sql`DELETE FROM public.field_leases
        WHERE ${target(ref)} AND ${owner(editor)} AND expires_at > clock_timestamp()
          AND fence::text = (${JSON.stringify(editor.fences)}::jsonb ->> path) RETURNING path, fence`)
        : await db.execute(sql`SELECT path, ${editor ? sql`CASE WHEN ${owner(editor)} THEN fence END` : sql`NULL`} AS fence
        FROM public.field_leases WHERE ${target(ref)} AND expires_at > clock_timestamp()`)
      if (!paths && rows.length) conflict()
      const live = new Map(rows.map(row => [String(row.path), row.fence]))
      for (const path of paths ?? []) {
        if (editor ? !live.get(path) || live.get(path) !== editor.fences[path] : live.has(path)) conflict()
      }
    },
  }
}

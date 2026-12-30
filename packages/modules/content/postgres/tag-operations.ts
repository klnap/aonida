import type { TagResult } from 'aonida/contracts/dashboard'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import { timestampValue } from 'aonida/database/postgres/result'
import { OperationError } from 'aonida/errors'

interface Selection {
  model: string
  locale?: string
  documentIds: string[]
  tag: string
}
export interface TagRequest {
  actor: string
  requestId: string
  selection: Selection
  canRemove: boolean
}
export interface StoredOperation {
  receipt: string
  payload: Selection
  instances: Record<string, string>
  undone_at: unknown
  merge_version: string
}

export function tagConflict(): never {
  throw new OperationError('CONCURRENCY_CONFLICT', 'Tag operation unavailable. Refresh assignments.')
}

function offerUndo(result: TagResult, canRemove: boolean, row: { receipt: string; expires_at: unknown }) {
  if (canRemove && result.changed)
    result.undo = { receipt:row.receipt, expiresAt:timestampValue(row.expires_at) }
  return result
}

export function tagOperations(db: Executor, receiptScope?: string) {
  const scope = () => {
    if (!receiptScope) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Tracked tag assignments require a configured receipt scope.')
    return receiptScope
  }
  return {
    async replay(request: TagRequest): Promise<TagResult | undefined> {
      const { actor, requestId, selection, canRemove } = request
      const app = scope()
      // Serialize even disjoint selections that reuse a request ID. The next statement sees the winner.
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${actor + ':' + requestId}, 0))`)
      const [row] = await db.execute(sql`SELECT receipt, result, expires_at, undone_at,
        payload = ${JSON.stringify(selection)}::jsonb AS matches, expires_at > clock_timestamp() AS active
        FROM public.aonida_tag_operations WHERE app=${app} AND actor=${actor} AND request_id=${requestId}`)
      if (row) {
        if (!row.matches) tagConflict()
        if (row.undone_at) return { ...row.result, undone:row.result.changed }
        return offerUndo(row.result, canRemove && row.active, row)
      }
      // Purged requests must never become fresh commands again.
      const issued = Number(requestId.slice(0, 13))
      const valid = await db.execute(sql`SELECT 1 WHERE to_timestamp(${issued}::double precision / 1000)
        BETWEEN clock_timestamp() - interval '2 minutes' AND clock_timestamp() + interval '30 seconds'`)
      if (!valid.length) tagConflict()
    },
    async save(request: TagRequest, result: TagResult, instances: Record<string, string>) {
      const { actor, requestId, selection, canRemove } = request
      const app = scope()
      const entries = Object.entries(instances)
      if (entries.length !== result.changed || entries.some(([id, instance]) => !instance || !selection.documentIds.includes(id)))
        tagConflict()
      await db.execute(sql`DELETE FROM public.aonida_tag_operations WHERE receipt IN (
        SELECT receipt FROM public.aonida_tag_operations WHERE purge_at <= statement_timestamp()
        ORDER BY purge_at LIMIT 100 FOR UPDATE SKIP LOCKED)`)
      const [row] = await db.execute(sql`INSERT INTO public.aonida_tag_operations
        (app, actor, request_id, payload, result, instances, merge_version)
        SELECT ${app}, ${actor}, ${requestId}, ${JSON.stringify(selection)}::jsonb, ${JSON.stringify(result)}::jsonb,
          ${JSON.stringify(instances)}::jsonb, merge_version FROM public.aonida_tags WHERE id=${selection.tag}
        RETURNING receipt, expires_at`)
      if (!row) tagConflict()
      return offerUndo(result, canRemove, row)
    },
    async operation(actor: string, receipt: string): Promise<StoredOperation> {
      const app = scope()
      const [row] = await db.execute(sql`SELECT receipt, payload, instances, undone_at, merge_version
        FROM public.aonida_tag_operations WHERE app=${app} AND actor=${actor} AND receipt=${receipt}::uuid
        AND expires_at > clock_timestamp() AND instances <> '{}'::jsonb FOR UPDATE`)
      if (!row) tagConflict()
      return row
    },
    async undo(operation: StoredOperation): Promise<TagResult> {
      const { payload:{ model, tag }, instances, receipt } = operation
      const count = Object.keys(instances).length
      const result = { tags:[], total:0, assignments:{}, changed:0, undone:count }
      if (operation.undone_at) return result
      const tags = await db.execute(sql`SELECT id FROM public.aonida_tags
        WHERE id=${tag} AND merge_version=${operation.merge_version} FOR SHARE`)
      if (!tags.length) tagConflict()
      const exact = sql`model=${model} AND tag_id=${tag} AND document_id IN (${sql.join(Object.keys(instances))})
        AND instance_id=(${JSON.stringify(instances)}::jsonb ->> document_id)::uuid`
      const locked = await db.execute(sql`SELECT document_id FROM public.aonida_tag_assignments
        WHERE ${exact} ORDER BY document_id FOR UPDATE`)
      if (locked.length !== count) tagConflict()
      const marked = await db.execute(sql`UPDATE public.aonida_tag_operations SET undone_at=clock_timestamp()
        WHERE receipt=${receipt}::uuid AND expires_at > clock_timestamp() AND undone_at IS NULL RETURNING 1`)
      if (!marked.length) tagConflict()
      const deleted = await db.execute(sql`DELETE FROM public.aonida_tag_assignments WHERE ${exact} RETURNING 1`)
      if (deleted.length !== count) tagConflict()
      return { ...result, changed:count }
    },
  }
}

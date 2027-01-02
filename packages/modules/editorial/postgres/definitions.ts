import { sql } from 'aonida/database/postgres/orm/sql'
import type { Database, Executor } from 'aonida/database/postgres/types'
import { cloneDraft, type EditorialChange, type EditorialRecord, type EditorialStore } from '../persistence.js'
import type { EditorialReviewRun } from '../review-run.js'

function change(row: { draft: EditorialChange['draft']; action: EditorialChange['action']; actor: string; changed_at: Date | string }): EditorialChange {
  return { draft: row.draft, action: row.action, actor: row.actor, changedAt: new Date(row.changed_at).toISOString() }
}

async function read(db: Executor, id: string, lock = false): Promise<EditorialRecord | null> {
  const [row] = await db.execute(sql`SELECT d.archived, c.*, to_jsonb(a) AS active
    FROM public.editorial_definition d
    JOIN public.editorial_change c ON c.definition_id=d.id AND c.version=d.version
    LEFT JOIN public.editorial_change a ON a.definition_id=d.id AND a.version=d.active_version
    WHERE d.id=${id} ${lock ? sql`FOR UPDATE OF d` : sql``}`)
  return row ? { current: change(row), active: row.active ? change(row.active) : null, archived: row.archived } : null
}

class BindingConflict extends Error {}

// The store is private to Editorial and follows the transaction or savepoint
// lifetime. No SQL or store capability is added to hook-visible objects.
const stores = new WeakMap<object, EditorialStore>()

export function bindEditorialStore(context: object, db: Database): void {
  stores.set(context, postgresEditorial(db))
}

export function editorialStore(context: object): EditorialStore | undefined {
  return stores.get(context)
}

// The append-only event doubles as a transactional outbox. Consumers receive only
// the run identity and transition, never comments, source details or voter IDs.
async function appendTransition(tx: Executor, run: EditorialReviewRun) {
  const latest = run.events.at(-1)
  if (!latest || latest.version !== run.version || run.events.length !== run.version)
    throw new Error('Review transition must append one matching audit event.')
  const intent = { runId: run.id, version: run.version, round: run.round, action: latest.action, status: run.status }
  await tx.execute(sql`INSERT INTO public.editorial_review_event (run_id,version,event,request_id,downstream_intent)
    VALUES (${run.id},${latest.version},${JSON.stringify(latest)}::jsonb,${latest.requestId},${JSON.stringify(intent)}::jsonb)`)
}

function postgresEditorial(db: Database): EditorialStore {
  return {
    async createRun(run) {
      return db.transaction(async tx => {
          const inserted = await tx.execute(sql`INSERT INTO public.editorial_review_run
            (id,definition_id,definition_version,version,status,model_id,document_id,locale,candidate,snapshot)
            VALUES (${run.id},${run.definitionId},${run.definitionVersion},${run.version},${run.status},
              ${run.candidate.model},${run.candidate.documentId},${run.candidate.locale},
              ${JSON.stringify(run.candidate)}::jsonb,${JSON.stringify(run)}::jsonb)
            ON CONFLICT DO NOTHING RETURNING id`)
          if (!inserted.length) return false
          await appendTransition(tx, run)
          return true
      })
    },
    async latestDraftRun(model, documentId, locale) {
      const [row] = await db.execute(sql`SELECT id FROM public.editorial_review_run
        WHERE model_id=${model} AND document_id=${documentId} AND candidate->'source'->>'kind'='draft'
          AND (${locale}::text IS NULL OR locale IS NOT DISTINCT FROM ${locale}::text OR candidate->'locales' ? ${locale}::text)
        ORDER BY (status='in-review') DESC, updated_at DESC,id DESC LIMIT 1`)
      return row ? String(row.id) : null
    },
    async draftRunIds(model, documentId, locale) {
      const rows = await db.execute(sql`SELECT id FROM public.editorial_review_run
        WHERE model_id=${model} AND document_id=${documentId} AND candidate->'source'->>'kind'='draft'
          AND status IN ('in-review','changes-requested')
          AND (${locale}::text IS NULL OR locale IS NOT DISTINCT FROM ${locale}::text OR candidate->'locales' ? ${locale}::text)
        ORDER BY updated_at DESC,id DESC`)
      return rows.map(row => String(row.id))
    },
    async readRun(id) {
      const [row] = await db.execute(sql`SELECT snapshot FROM public.editorial_review_run WHERE id=${id}`)
      return row?.snapshot as EditorialReviewRun | undefined ?? null
    },
    async updateRun(expectedVersion, run) {
      return db.transaction(async tx => {
        const updated = await tx.execute(sql`UPDATE public.editorial_review_run
          SET version=${run.version},status=${run.status},candidate=${JSON.stringify(run.candidate)}::jsonb,
            snapshot=${JSON.stringify(run)}::jsonb,updated_at=clock_timestamp()
          WHERE id=${run.id} AND version=${expectedVersion} RETURNING id`)
        if (!updated.length) return false
        await appendTransition(tx, run)
        return true
      })
    },
    async list(after = '') {
      const rows = await db.execute(sql`SELECT d.id, c.draft->>'name' AS name, d.version, d.active_version, d.archived
        FROM public.editorial_definition d
        JOIN public.editorial_change c ON c.definition_id=d.id AND c.version=d.version
        WHERE d.id > ${after} ORDER BY d.id LIMIT 50`)
      return rows.map(row => ({ id: row.id, name: row.name, version: row.version, activeVersion: row.active_version, archived: row.archived }))
    },
    read: id => read(db, id),
    async version(id, version) {
      const [row] = await db.execute(sql`SELECT * FROM public.editorial_change
        WHERE definition_id=${id} AND version=${version}`)
      return row ? change(row) : null
    },
    async campaignDecision(releaseId, candidate) {
      const [row] = await db.execute(sql`SELECT snapshot FROM public.editorial_review_run
        WHERE model_id=${candidate.model} AND document_id=${candidate.documentId}
          AND locale IS NOT DISTINCT FROM ${candidate.locale}::text
          AND candidate->'source'->>'kind'='campaign' AND candidate->'source'->>'id'=${releaseId}
        ORDER BY updated_at DESC,id DESC LIMIT 1 FOR SHARE`)
      return row?.snapshot as EditorialReviewRun | undefined ?? null
    },
    async forModel(modelId, lock = false) {
      // Preserve an unbound result against concurrent activation through the publication commit.
      if (lock) await db.execute(sql`LOCK TABLE public.editorial_binding IN SHARE MODE`)
      const [row] = await db.execute(sql`SELECT c.* FROM public.editorial_binding b
        JOIN public.editorial_definition d ON d.id=b.definition_id
        LEFT JOIN public.editorial_change c ON c.definition_id=d.id AND c.version=d.active_version
        WHERE b.model_id=${modelId}`)
      if (row && row.action !== 'activate') throw new Error('Editorial binding cannot resolve its active version.')
      return row ? change(row) : null
    },
    async write(command, actor) {
      const action = command.action
      try {
        return await db.transaction(async tx => {
          const source = 'draft' in command ? command.draft : command
          const current = action === 'create' ? null : await read(tx, source.id, true)
          if (action !== 'create' && (!current || current.archived ||
            current.current.draft.expectedVersion !== source.expectedVersion)) return null

          const initial = action === 'create' || action === 'clone'
          const version = initial ? 1 : source.expectedVersion + 1
          const draft = command.action === 'clone' ? cloneDraft(current!.current.draft, command)
            : { ...('draft' in command ? command.draft : current!.current.draft), expectedVersion: version }
          const id = draft.id
          if (initial) {
            const inserted = await tx.execute(sql`INSERT INTO public.editorial_definition (id, version)
              VALUES (${id}, 1) ON CONFLICT DO NOTHING RETURNING id`)
            if (!inserted.length) return null
          } else {
            const active = action === 'activate' ? version : action === 'archive' ? null : current?.active?.draft.expectedVersion ?? null
            const updated = await tx.execute(sql`UPDATE public.editorial_definition
              SET version=${version}, active_version=${active}, archived=${action === 'archive'}
              WHERE id=${id} AND version=${source.expectedVersion} RETURNING id`)
            if (!updated.length) return null
          }
          await tx.execute(sql`INSERT INTO public.editorial_change (definition_id, version, action, draft, actor)
            VALUES (${id}, ${version}, ${action}, ${JSON.stringify(draft)}::jsonb, ${actor})`)
          if (action === 'activate' || action === 'archive') {
            await tx.execute(sql`DELETE FROM public.editorial_binding WHERE definition_id=${id}`)
            if (action === 'activate' && draft.modelIds.length) {
              const rows = await tx.execute(sql`INSERT INTO public.editorial_binding (model_id, definition_id)
                SELECT model_id, ${id} FROM unnest(${draft.modelIds}::text[]) AS models(model_id)
                ORDER BY model_id ON CONFLICT DO NOTHING RETURNING model_id`)
              if (rows.length !== draft.modelIds.length) throw new BindingConflict()
            }
          }
          return read(tx, id)
        })
      } catch (error) {
        if (error instanceof BindingConflict) return null
        throw error
      }
    },
  }
}

import { sql } from 'aonida/database/postgres/orm/sql'
import type { Database, Executor } from 'aonida/database/postgres/types'
import type { EditorialChange, EditorialRecord, EditorialStore } from '../persistence.js'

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

function postgresEditorial(db: Database): EditorialStore {
  return {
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
    async forModel(modelId) {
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
          const draft = { ...('draft' in command ? command.draft : current!.current.draft),
            ...(command.action === 'clone' && { id: command.newId, name: command.name, modelIds: [] }),
            expectedVersion: version }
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

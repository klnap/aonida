import { databaseWindow, type WindowRequest } from 'aonida/database/postgres/pagination'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { PostgresModelSchema } from 'aonida/database/postgres'
import { timestampValue } from 'aonida/database/postgres/result'
import { OperationError } from 'aonida/errors'
import { createDocumentId } from 'aonida/models/identity'
import type { Tag, TagCommand, TagResult } from 'aonida/contracts/dashboard'
import { tagOperations, type TagRequest } from './tag-operations.js'

type Assignment = Extract<TagCommand, { model: string }>
const invalid = (message: string): never => { throw new OperationError('INVALID_OPERATION', message) }
const result = (changed = 0): TagResult => ({ tags: [], total: 0, assignments: {}, changed })
function metadata(rows: readonly Record<string, unknown>[], changed = 0): TagResult {
  const tags = rows.map((row): Tag => ({
    id: String(row.id), name: String(row.name), color: String(row.color),
    description: row.description === null ? null : String(row.description),
    parentId: row.parent_id === null ? null : String(row.parent_id),
    createdAt: timestampValue(row.created_at), updatedAt: timestampValue(row.updated_at),
  }))
  return { ...result(changed), tags, total: tags.length }
}

export function postgresTags(db: Executor, models: ReadonlyMap<string, PostgresModelSchema>, receiptScope?: string) {
  async function requireTags(ids: readonly string[], exclusive = false) {
    if (!ids.length) return
    const rows = await db.execute(sql`SELECT id FROM public.aonida_tags WHERE id IN (${sql.join(ids)})
      ORDER BY id ${exclusive ? sql`FOR UPDATE` : sql`FOR SHARE`}`)
    if (rows.length !== ids.length) invalid('A tag no longer exists. Refresh the tag list.')
  }
  async function validateParent(parent: string | null, moving?: string) {
    if (!parent) return
    const [row] = await db.execute(sql`WITH RECURSIVE ancestors AS (
      SELECT id,parent_id,1 AS depth FROM public.aonida_tags WHERE id=${parent}
      UNION ALL SELECT t.id,t.parent_id,a.depth+1 FROM ancestors a JOIN public.aonida_tags t ON a.parent_id=t.id WHERE a.depth<16
    ), branch AS (
      SELECT id,1 AS depth FROM public.aonida_tags WHERE id=${moving ?? null}
      UNION ALL SELECT t.id,b.depth+1 FROM branch b JOIN public.aonida_tags t ON t.parent_id=b.id WHERE b.depth<16
    ) SELECT max(depth) AS height,bool_or(id=${moving ?? null}) AS cycle,
      (SELECT coalesce(max(depth),1) FROM branch) AS size FROM ancestors`)
    if (!row.height) invalid('Parent tag does not exist.')
    if (row.cycle) invalid('A tag cannot be moved under itself or its descendants.')
    if (row.height + row.size > 16) invalid('Tags support at most 16 levels.')
  }
  return {
    async list(window: WindowRequest, search = '') {
      const { rows, pagination } = await databaseWindow(db, {
        ...window, select: sql`*`,
        from: sql`FROM public.aonida_tags WHERE strpos(lower(concat_ws(' ', name, description)), lower(${search})) > 0`,
        order: [
          { expression: sql`name`, direction: 'asc', nullable: false },
          { expression: sql`id`, direction: 'asc', nullable: false },
        ],
      })
      return { results: metadata(rows).tags, pagination }
    },
    ...tagOperations(db, receiptScope),
    async manage(command: Exclude<TagCommand, Assignment | { action: 'list' | 'undo' }>): Promise<TagResult> {
      if (command.action === 'read') {
        const rows = await db.execute(sql`SELECT * FROM public.aonida_tags WHERE id=${command.id}`)
        if (!rows.length) invalid('Tag does not exist.')
        return metadata(rows)
      }
      // Serialize structural decisions only. Assignment writers take compatible ROW SHARE
      // locks and fence their selected tag rows against concurrent merge or deletion.
      await db.execute(sql`LOCK TABLE public.aonida_tags IN SHARE ROW EXCLUSIVE MODE`)
      if (command.action === 'create') {
        await validateParent(command.parentId ?? null)
        return metadata(await db.execute(sql`INSERT INTO public.aonida_tags(id,parent_id,name,color,description)
          VALUES (${createDocumentId('tag')},${command.parentId ?? null},${command.name.normalize()},${command.color.toLowerCase()},${command.description ?? null}) RETURNING *`), 1)
      }
      if (command.action === 'merge') {
        const ids = [...new Set(command.ids)]
        if (ids.includes(command.targetId)) invalid('Choose a target outside the source tags.')
        await requireTags([...ids, command.targetId], true)
        // Fence the copy/delete window against a concurrent permanent resource purge.
        await db.execute(sql`LOCK TABLE public.aonida_tag_assignments IN SHARE ROW EXCLUSIVE MODE`)
        const sources = sql`(${sql.join(ids)})`
        if ((await db.execute(sql`SELECT 1 FROM public.aonida_tags WHERE parent_id IN ${sources} LIMIT 1`)).length)
          invalid('Move child tags before merging. Only leaf sources are supported.')
        const [ancestor] = await db.execute(sql`WITH RECURSIVE a AS (
          SELECT parent_id,1 AS depth FROM public.aonida_tags WHERE id IN ${sources}
          UNION ALL SELECT t.parent_id,a.depth+1 FROM a JOIN public.aonida_tags t ON t.id=a.parent_id WHERE a.depth<16
        ) SELECT 1 FROM a WHERE parent_id=${command.targetId} LIMIT 1`)
        if (ancestor) invalid('Move sources outside the target branch before merging.')
        await db.execute(sql`INSERT INTO public.aonida_tag_assignments(model,document_id,tag_id)
          SELECT DISTINCT model,document_id,${command.targetId} FROM public.aonida_tag_assignments WHERE tag_id IN ${sources}
          ORDER BY model,document_id ON CONFLICT DO NOTHING`)
        await db.execute(sql`DELETE FROM public.aonida_tags WHERE id IN ${sources}`)
        await db.execute(sql`UPDATE public.aonida_tags SET merge_version=merge_version+1 WHERE id=${command.targetId}`)
        return result(ids.length)
      }
      await requireTags([command.id], true)
      if (command.action === 'update') return metadata(await db.execute(sql`UPDATE public.aonida_tags
        SET name=${command.name.normalize()},color=${command.color.toLowerCase()},description=${command.description ?? null},
        updated_at=clock_timestamp() WHERE id=${command.id} RETURNING *`), 1)
      if (command.action === 'move') {
        if ('expectedParentId' in command) {
          const [current] = await db.execute(sql`SELECT parent_id FROM public.aonida_tags WHERE id=${command.id}`)
          if (!current || (current.parent_id ?? null) !== command.expectedParentId)
            throw new OperationError('CONCURRENCY_CONFLICT', 'This tag moved since you opened the move action. Refresh the tag list and try again.')
        }
        await validateParent(command.parentId, command.id)
        return metadata(await db.execute(sql`UPDATE public.aonida_tags SET parent_id=${command.parentId},
          updated_at=clock_timestamp() WHERE id=${command.id} RETURNING *`), 1)
      }
      if (!command.mode && (await db.execute(sql`SELECT 1 FROM public.aonida_tags WHERE parent_id=${command.id} LIMIT 1`)).length)
        invalid('Choose whether to promote child tags or delete the entire branch.')
      if (command.mode === 'promote') {
        // A child can share the disappearing parent's name. Check final siblings after deletion.
        await db.execute(sql`SET CONSTRAINTS public.tag_siblings DEFERRED`)
        await db.execute(sql`UPDATE public.aonida_tags
          SET parent_id=(SELECT parent_id FROM public.aonida_tags WHERE id=${command.id}),updated_at=clock_timestamp()
          WHERE parent_id=${command.id}`)
      }
      await db.execute(sql`DELETE FROM public.aonida_tags WHERE id=${command.id}`)
      if (command.mode === 'promote') await db.execute(sql`SET CONSTRAINTS public.tag_siblings IMMEDIATE`)
      return result(1)
    },
    async lock(model: string, documents: string[], write: boolean) {
      const table = models.get(model)!.document.name
      const locked = await db.execute(sql`SELECT id FROM ${sql.identifier(table)} WHERE id IN (${sql.join(documents)})
        ORDER BY id ${write ? sql`FOR UPDATE` : sql`FOR SHARE`}`)
      if (locked.length !== documents.length) throw new OperationError('RECORD_ACCESS_DENIED', 'Tag operation or resource unavailable.')
    },
    async assignments(command: Assignment, documents: string[], request?: TagRequest): Promise<TagResult> {
      const model = command.model
      const scope = sql`model=${model} AND document_id IN (${sql.join(documents)})`
      const response = result()
      if (receiptScope) response.tracksAssignments = true
      let instances: Record<string, string> = {}
      if (command.action !== 'assigned') {
        const ids = [...new Set(command.ids)].sort()
        const replace = command.action === 'replace'
        const expected = replace ? [...new Set(command.expectedIds)].sort() : []
        await requireTags([...new Set([...ids, ...expected])])
        if (replace) {
          const current = await db.execute(sql`SELECT tag_id FROM public.aonida_tag_assignments WHERE ${scope} FOR UPDATE`)
          if (current.length !== expected.length || current.some(row => !expected.includes(row.tag_id)))
            throw new OperationError('CONCURRENCY_CONFLICT', 'Tags changed. Refresh assignments before replacing them.')
        }
        const remove = replace ? expected.filter(id => !ids.includes(id)) : command.action === 'remove' ? ids : []
        if (remove.length) response.changed += (await db.execute(sql`DELETE FROM public.aonida_tag_assignments WHERE ${scope}
          AND tag_id IN (${sql.join(remove)}) RETURNING 1`)).length
        if (ids.length && command.action !== 'remove') {
          const inserted = await db.execute(sql`INSERT INTO public.aonida_tag_assignments(model,document_id,tag_id)
            SELECT ${model},d,t FROM unnest(ARRAY[${sql.join(documents)}]::text[]) d CROSS JOIN unnest(ARRAY[${sql.join(ids)}]::text[]) t
            ORDER BY d,t ON CONFLICT DO NOTHING RETURNING document_id,instance_id`)
          response.changed += inserted.length
          if (command.action === 'assign' && ids.length === 1) {
            response.added = inserted.length
            response.unchanged = documents.length - inserted.length
            if (request) instances = Object.fromEntries(inserted.map(row => [row.document_id, row.instance_id]))
          }
        }
      }
      response.assignments = Object.fromEntries(documents.map(id => [id, []]))
      for (const row of await db.execute(sql`SELECT document_id,tag_id FROM public.aonida_tag_assignments WHERE ${scope} ORDER BY tag_id`)) {
        if (response.assignments[row.document_id]!.push(row.tag_id) > 50)
          invalid('A resource can have up to 50 tags.')
        response.total++
      }
      if (command.action === 'assigned' && response.total) {
        const ids = [...new Set(Object.values(response.assignments).flat())]
        response.tags = metadata(await db.execute(sql`WITH RECURSIVE visible AS (
          SELECT * FROM public.aonida_tags WHERE id IN (${sql.join(ids)})
          UNION SELECT parent.* FROM public.aonida_tags parent JOIN visible ON visible.parent_id = parent.id
        ) SELECT * FROM visible ORDER BY id`)).tags
      }
      return request ? tagOperations(db, receiptScope).save(request, response, instances) : response
    },
  }
}

export function tagPredicate(filter: import('aonida/contracts/dashboard').TagFilter, model: string,
  document: import('aonida/database/postgres/orm/sql').SQL) {
  const resource = sql`a.model=${model} AND a.document_id=${document}`
  if (filter.untagged) return sql`NOT EXISTS (SELECT 1 FROM public.aonida_tag_assignments a WHERE ${resource})`
  const selected = [...new Set(filter.ids)]
  const ids = sql`(${sql.join(selected)})`
  const all = filter.match === 'all'
  if (!filter.includeDescendants) {
    const matches = sql`FROM public.aonida_tag_assignments a WHERE ${resource} AND a.tag_id IN ${ids}`
    return all ? sql`(SELECT count(*) ${matches})=${selected.length}` : sql`EXISTS (SELECT 1 ${matches})`
  }
  const branches = sql`WITH RECURSIVE tree(root,id,depth) AS (
    SELECT id,id,1 FROM public.aonida_tags WHERE id IN ${ids}
    UNION ALL SELECT tree.root,t.id,tree.depth+1 FROM tree JOIN public.aonida_tags t ON t.parent_id=tree.id WHERE tree.depth<16
  )`
  return sql`${document} IN (${branches} SELECT a.document_id FROM tree
    JOIN public.aonida_tag_assignments a ON a.tag_id=tree.id WHERE a.model=${model}
    ${all ? sql`GROUP BY a.document_id HAVING count(DISTINCT tree.root)=${selected.length}` : sql``})`
}

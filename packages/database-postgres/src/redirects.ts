import type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput } from '@aonida/backend/database'
import { sql } from './orm/index.js'
import type { Executor } from './orm/index.js'

const graphLock = 'aonida:redirect-rule-graph'

export function postgresRedirects(executor: Executor): RedirectDatabaseOperations {
  return {
    async lockGraph() {
      await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${graphLock}))`)
    },
    async isReadCommitted() {
      const [row] = await executor.execute(sql`SHOW transaction_isolation`)
      return row?.transaction_isolation === 'read committed'
    },
    async findBySource(sourcePath) {
      const [row] = await executor.execute(sql`SELECT * FROM public.cms_redirect_rule WHERE source_path = ${sourcePath} LIMIT 1`)
      return row ? redirectRecord(row) : null
    },
    async findById(id) {
      const [row] = await executor.execute(sql`SELECT * FROM public.cms_redirect_rule WHERE id = ${id}::uuid LIMIT 1`)
      return row ? redirectRecord(row) : null
    },
    async resolve(sourcePath) {
      const [row] = await executor.execute(sql`SELECT destination_path, status_code FROM public.cms_redirect_rule WHERE source_path = ${sourcePath} AND enabled = true LIMIT 1`)
      return row ? { destinationPath: String(row.destination_path), statusCode: Number(row.status_code) as 301 | 302 } : null
    },
    async list(input: RedirectListQuery) {
      const page = Math.max(1, Math.min(1_000_000, Math.floor(input.page)))
      const limit = Math.max(1, Math.min(100, Math.floor(input.limit)))
      const query = input.query?.trim()
      const pattern = query ? `%${query}%` : undefined
      const rows = await executor.execute(sql`SELECT * FROM public.cms_redirect_rule
        WHERE (${pattern ?? null}::text IS NULL OR source_path ILIKE ${pattern ?? ''} OR destination_path ILIKE ${pattern ?? ''} OR COALESCE(notes, '') ILIKE ${pattern ?? ''})
          AND (${input.statusCode ?? null}::smallint IS NULL OR status_code = ${input.statusCode ?? 301})
          AND (${input.origin ?? null}::text IS NULL OR origin = ${input.origin ?? 'manual'})
          AND (${input.enabled ?? null}::boolean IS NULL OR enabled = ${input.enabled ?? false})
        ORDER BY ${sortExpression(input.sort)} LIMIT ${limit} OFFSET ${(page - 1) * limit}`)
      const [count] = await executor.execute(sql`SELECT count(*)::int AS total FROM public.cms_redirect_rule
        WHERE (${pattern ?? null}::text IS NULL OR source_path ILIKE ${pattern ?? ''} OR destination_path ILIKE ${pattern ?? ''} OR COALESCE(notes, '') ILIKE ${pattern ?? ''})
          AND (${input.statusCode ?? null}::smallint IS NULL OR status_code = ${input.statusCode ?? 301})
          AND (${input.origin ?? null}::text IS NULL OR origin = ${input.origin ?? 'manual'})
          AND (${input.enabled ?? null}::boolean IS NULL OR enabled = ${input.enabled ?? false})`)
      return { items: rows.map(redirectRecord), total: Number(count?.total ?? 0) }
    },
    async create(input: RedirectRecordInput) {
      const [row] = await executor.execute(sql`INSERT INTO public.cms_redirect_rule
        (id, source_path, destination_path, status_code, enabled, origin, notes)
        VALUES (${crypto.randomUUID()}::uuid, ${input.sourcePath}, ${input.destinationPath}, ${input.statusCode}, ${input.enabled}, ${input.origin}, ${input.notes ?? null})
        RETURNING *`)
      if (!row) throw new Error('Redirect insert returned no row.')
      return redirectRecord(row)
    },
    async update(id: string, input: RedirectRecordInput, expectedUpdatedAt?: string) {
      const [row] = await executor.execute(sql`UPDATE public.cms_redirect_rule SET
        source_path = ${input.sourcePath}, destination_path = ${input.destinationPath}, status_code = ${input.statusCode},
        enabled = ${input.enabled}, origin = ${input.origin}, notes = ${input.notes ?? null}, updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND (${expectedUpdatedAt ?? null}::timestamptz IS NULL OR updated_at = ${expectedUpdatedAt ?? '1970-01-01T00:00:00.000Z'}::timestamptz) RETURNING *`)
      return row ? redirectRecord(row) : null
    },
    async delete(id: string) {
      const rows = await executor.execute(sql`DELETE FROM public.cms_redirect_rule WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
  }
}

function sortExpression(sort: RedirectListQuery['sort']): import('./orm/index.js').SQL {
  switch (sort) {
    case 'source-asc': return sql`source_path ASC, id ASC`
    case 'source-desc': return sql`source_path DESC, id ASC`
    case 'updated-asc': return sql`updated_at ASC, id ASC`
    case 'updated-desc': return sql`updated_at DESC, id ASC`
    default: return sql`updated_at DESC, id ASC`
  }
}

function redirectRecord(row: Record<string, unknown>): RedirectRecord {
  return {
    id: String(row.id), sourcePath: String(row.source_path), destinationPath: String(row.destination_path),
    statusCode: Number(row.status_code) as 301 | 302, enabled: row.enabled === true,
    origin: row.origin === 'automatic' ? 'automatic' : 'manual',
    ...(typeof row.notes === 'string' ? { notes: row.notes } : {}),
    createdAt: new Date(row.created_at as string | Date).toISOString(), updatedAt: new Date(row.updated_at as string | Date).toISOString(),
  }
}

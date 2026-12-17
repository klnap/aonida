import type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput, RedirectScopeInput, RedirectScopeRecord } from 'aonida/database'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'

const graphLock = 'aonida:redirect-rule-graph'

export function postgresRedirects(executor: Executor, namespace = 'public'): RedirectDatabaseOperations {
  const scopes = sql.identifier(namespace, 'cms_redirect_scope')
  const rules = sql.identifier(namespace, 'cms_redirect_rule')
  return {
    async lockGraph() { await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${graphLock}))`) },
    async isReadCommitted() {
      const [row] = await executor.execute(sql`SHOW transaction_isolation`)
      return row?.transaction_isolation === 'read committed'
    },
    async findScopeByKey(key) {
      const [row] = await executor.execute(sql`SELECT * FROM ${scopes} WHERE key = ${key} LIMIT 1`)
      return row ? redirectScope(row) : null
    },
    async findScopeById(id) {
      const [row] = await executor.execute(sql`SELECT * FROM ${scopes} WHERE id = ${id}::uuid LIMIT 1`)
      return row ? redirectScope(row) : null
    },
    async listScopes() {
      const rows = await executor.execute(sql`SELECT * FROM ${scopes} ORDER BY key ASC`)
      return rows.map(redirectScope)
    },
    async createScope(input: RedirectScopeInput) {
      const [row] = await executor.execute(sql`INSERT INTO ${scopes} (id, key, name, description)
        VALUES (${crypto.randomUUID()}::uuid, ${input.key}, ${input.name}, ${input.description ?? null}) RETURNING *`)
      if (!row) throw new Error('Redirect scope insert returned no row.')
      return redirectScope(row)
    },
    // API tokens expose milliseconds. Match legacy microseconds and advance even on same-tick writes.
    async updateScope(id: string, input: Omit<RedirectScopeInput, 'key'>, expectedUpdatedAt: string) {
      const [row] = await executor.execute(sql`UPDATE ${scopes} SET name = ${input.name}, description = ${input.description ?? null}, updated_at = greatest(clock_timestamp(), updated_at + interval '1 millisecond')
        WHERE id = ${id}::uuid AND date_trunc('milliseconds', updated_at) = ${expectedUpdatedAt}::timestamptz RETURNING *`)
      return row ? redirectScope(row) : null
    },
    async deleteScope(id: string) {
      const rows = await executor.execute(sql`DELETE FROM ${scopes} WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async countScopeRules(id: string) {
      const [row] = await executor.execute(sql`SELECT count(*)::int AS total FROM ${rules} WHERE scope_id = ${id}::uuid`)
      return Number(row?.total ?? 0)
    },
    async findBySource(scopeId, sourcePath) {
      const [row] = await executor.execute(sql`SELECT r.*, s.key AS scope_key, s.name AS scope_name FROM ${rules} r
        JOIN ${scopes} s ON s.id = r.scope_id WHERE r.scope_id = ${scopeId}::uuid AND r.source_path = ${sourcePath} LIMIT 1`)
      return row ? redirectRecord(row) : null
    },
    async findGraphTarget(scopeId, sourcePath) {
      const [row] = await executor.execute(sql`SELECT id, destination_path, enabled FROM ${rules}
        WHERE scope_id = ${scopeId}::uuid AND source_path = ${sourcePath} LIMIT 1`)
      return row ? { id: String(row.id), destinationPath: String(row.destination_path), enabled: Boolean(row.enabled) } : null
    },
    async findById(id) {
      const [row] = await executor.execute(sql`SELECT r.*, s.key AS scope_key, s.name AS scope_name FROM ${rules} r
        JOIN ${scopes} s ON s.id = r.scope_id WHERE r.id = ${id}::uuid LIMIT 1`)
      return row ? redirectRecord(row) : null
    },
    async resolve(scopeKey, sourcePath) {
      const [row] = await executor.execute(sql`SELECT r.destination_path, r.status_code FROM ${scopes} s
        LEFT JOIN ${rules} r ON r.scope_id = s.id AND r.source_path = ${sourcePath} AND r.enabled = true
        WHERE s.key = ${scopeKey} LIMIT 1`)
      return { scopeFound: Boolean(row), redirect: row && row.destination_path !== null
        ? { destinationPath: String(row.destination_path), statusCode: Number(row.status_code) as 301 | 302 } : null }
    },
    async list(input: RedirectListQuery) {
      const page = Math.max(1, Math.min(1_000_000, Math.floor(input.page)))
      const limit = Math.max(1, Math.min(100, Math.floor(input.limit)))
      const query = input.query?.trim()
      const pattern = query ? `%${query}%` : undefined
      const rows = await executor.execute(sql`SELECT r.*, s.key AS scope_key, s.name AS scope_name FROM ${rules} r
        JOIN ${scopes} s ON s.id = r.scope_id
        WHERE (${input.scopeId ?? null}::uuid IS NULL OR r.scope_id = ${input.scopeId ?? '00000000-0000-4000-8000-000000000001'}::uuid)
          AND (${pattern ?? null}::text IS NULL OR r.source_path ILIKE ${pattern ?? ''} OR r.destination_path ILIKE ${pattern ?? ''} OR COALESCE(r.notes, '') ILIKE ${pattern ?? ''})
          AND (${input.statusCode ?? null}::smallint IS NULL OR r.status_code = ${input.statusCode ?? 301})
          AND (${input.origin ?? null}::text IS NULL OR r.origin = ${input.origin ?? 'manual'})
          AND (${input.enabled ?? null}::boolean IS NULL OR r.enabled = ${input.enabled ?? false})
        ORDER BY ${sortExpression(input.sort)} LIMIT ${limit} OFFSET ${(page - 1) * limit}`)
      const [count] = await executor.execute(sql`SELECT count(*)::int AS total FROM ${rules} r
        WHERE (${input.scopeId ?? null}::uuid IS NULL OR r.scope_id = ${input.scopeId ?? '00000000-0000-4000-8000-000000000001'}::uuid)
          AND (${pattern ?? null}::text IS NULL OR r.source_path ILIKE ${pattern ?? ''} OR r.destination_path ILIKE ${pattern ?? ''} OR COALESCE(r.notes, '') ILIKE ${pattern ?? ''})
          AND (${input.statusCode ?? null}::smallint IS NULL OR r.status_code = ${input.statusCode ?? 301})
          AND (${input.origin ?? null}::text IS NULL OR r.origin = ${input.origin ?? 'manual'})
          AND (${input.enabled ?? null}::boolean IS NULL OR r.enabled = ${input.enabled ?? false})`)
      return { items: rows.map(redirectRecord), total: Number(count?.total ?? 0) }
    },
    async create(input: RedirectRecordInput) {
      const [row] = await executor.execute(sql`INSERT INTO ${rules}
        (id, scope_id, source_path, destination_path, status_code, enabled, origin, notes)
        VALUES (${crypto.randomUUID()}::uuid, ${input.scopeId}::uuid, ${input.sourcePath}, ${input.destinationPath}, ${input.statusCode}, ${input.enabled}, ${input.origin}, ${input.notes ?? null})
        RETURNING id`)
      if (!row) throw new Error('Redirect insert returned no row.')
      return (await this.findById(String(row.id)))!
    },
    async update(id: string, input: RedirectRecordInput, expectedUpdatedAt?: string) {
      const [row] = await executor.execute(sql`UPDATE ${rules} SET
        source_path = ${input.sourcePath}, destination_path = ${input.destinationPath}, status_code = ${input.statusCode},
        enabled = ${input.enabled}, origin = ${input.origin}, notes = ${input.notes ?? null}, updated_at = greatest(clock_timestamp(), updated_at + interval '1 millisecond')
        WHERE id = ${id}::uuid AND scope_id = ${input.scopeId}::uuid AND (${expectedUpdatedAt ?? null}::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = ${expectedUpdatedAt ?? '1970-01-01T00:00:00.000Z'}::timestamptz) RETURNING id`)
      return row ? this.findById(String(row.id)) : null
    },
    async delete(id: string) {
      const rows = await executor.execute(sql`DELETE FROM ${rules} WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
  }
}

function sortExpression(sort: RedirectListQuery['sort']): SQL {
  switch (sort) {
    case 'source-asc': return sql`r.source_path ASC, r.id ASC`
    case 'source-desc': return sql`r.source_path DESC, r.id ASC`
    case 'updated-asc': return sql`r.updated_at ASC, r.id ASC`
    case 'updated-desc': return sql`r.updated_at DESC, r.id ASC`
    default: return sql`r.updated_at DESC, r.id ASC`
  }
}

function redirectScope(row: Record<string, unknown>): RedirectScopeRecord {
  return { id: String(row.id), key: String(row.key), name: String(row.name), ...(typeof row.description === 'string' ? { description: row.description } : {}),
    createdAt: new Date(row.created_at as string | Date).toISOString(), updatedAt: new Date(row.updated_at as string | Date).toISOString() }
}

function redirectRecord(row: Record<string, unknown>): RedirectRecord {
  return {
    id: String(row.id), scopeId: String(row.scope_id), scopeKey: String(row.scope_key), scopeName: String(row.scope_name),
    sourcePath: String(row.source_path), destinationPath: String(row.destination_path),
    statusCode: Number(row.status_code) as 301 | 302, enabled: row.enabled === true,
    origin: row.origin === 'automatic' ? 'automatic' : 'manual', ...(typeof row.notes === 'string' ? { notes: row.notes } : {}),
    createdAt: new Date(row.created_at as string | Date).toISOString(), updatedAt: new Date(row.updated_at as string | Date).toISOString(),
  }
}

import { sql, type SQL } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { ImportExportArtifactDatabaseOperations, ImportExportArtifactRecord } from 'aonida/database'

type Row = Record<string, unknown>

const record = (row: Row): ImportExportArtifactRecord => ({
  id: String(row.id), jobId: String(row.job_id), ownerId: String(row.owner_id),
  storageId: String(row.storage_id), storageKey: String(row.storage_key),
  purpose: row.purpose as ImportExportArtifactRecord['purpose'], filename: String(row.filename),
  contentType: String(row.content_type), size: Number(row.size),
  expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : new Date(String(row.expires_at)).toISOString(),
})

export function postgresImportExportArtifacts(db: Executor, terminalExecution: (id: SQL) => SQL): ImportExportArtifactDatabaseOperations {
  return {
    async create(input) {
      await db.execute(sql`INSERT INTO aonida_transfer.cms_transfer_artifact
        (id, job_id, owner_id, storage_id, storage_key, purpose, filename, content_type, size, expires_at)
        VALUES (${input.id}::uuid, ${input.jobId}::uuid, ${input.ownerId}, ${input.storageId}, ${input.storageKey},
          ${input.purpose}, ${input.filename}, ${input.contentType}, ${input.size}, ${input.expiresAt}::timestamptz)`)
    },
    async get(input) {
      const rows = await db.execute(sql`SELECT * FROM aonida_transfer.cms_transfer_artifact
        WHERE job_id = ${input.jobId}::uuid AND owner_id = ${input.ownerId} AND purpose = ${input.purpose}`)
      return rows[0] ? record(rows[0] as Row) : null
    },
    async bindStorageKey(id, stagingKey, storageKey) {
      const rows = await db.execute(sql`UPDATE aonida_transfer.cms_transfer_artifact SET storage_key = ${storageKey}
        WHERE id = ${id}::uuid AND storage_key = ${stagingKey} RETURNING id`)
      return rows.length === 1
    },
    async delete(id) {
      const rows = await db.execute(sql`DELETE FROM aonida_transfer.cms_transfer_artifact WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async listExpired(now, limit) {
      const rows = await db.execute(sql`WITH expired AS (
        SELECT a.id FROM aonida_transfer.cms_transfer_artifact a
        WHERE a.expires_at <= ${now}::timestamptz OR
          (a.purpose = 'input' AND ${terminalExecution(sql`a.job_id`)})
        ORDER BY a.expires_at, a.id LIMIT ${Math.max(1, Math.min(500, limit))}
      ) SELECT a.* FROM aonida_transfer.cms_transfer_artifact a JOIN expired e ON e.id = a.id`)
      return rows.map(row => record(row as Row))
    },
  }
}

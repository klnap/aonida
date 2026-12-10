import { sql } from '../../../../runtime/src/postgres/orm/index.js'
import type { Executor } from '../../../../runtime/src/postgres/orm/index.js'
import type { TransferArtifactDatabaseOperations, TransferArtifactRecord } from '@aonida/runtime/database'

type Row = Record<string, unknown>

const record = (row: Row): TransferArtifactRecord => ({
  id: String(row.id), jobId: String(row.job_id), ownerId: String(row.owner_id),
  storageId: String(row.storage_id), storageKey: String(row.storage_key),
  purpose: row.purpose as TransferArtifactRecord['purpose'], filename: String(row.filename),
  contentType: String(row.content_type), size: Number(row.size),
  expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : new Date(String(row.expires_at)).toISOString(),
})

export function postgresTransferArtifacts(db: Executor): TransferArtifactDatabaseOperations {
  return {
    async create(input) {
      await db.execute(sql`INSERT INTO cms_transfer_artifact
        (id, job_id, owner_id, storage_id, storage_key, purpose, filename, content_type, size, expires_at)
        VALUES (${input.id}::uuid, ${input.jobId}::uuid, ${input.ownerId}, ${input.storageId}, ${input.storageKey},
          ${input.purpose}, ${input.filename}, ${input.contentType}, ${input.size}, ${input.expiresAt}::timestamptz)`)
    },
    async get(input) {
      const rows = await db.execute(sql`SELECT * FROM cms_transfer_artifact
        WHERE job_id = ${input.jobId}::uuid AND owner_id = ${input.ownerId} AND purpose = ${input.purpose}`)
      return rows[0] ? record(rows[0] as Row) : null
    },
    async delete(id) {
      const rows = await db.execute(sql`DELETE FROM cms_transfer_artifact WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async listExpired(now, limit) {
      const rows = await db.execute(sql`WITH expired AS (
        SELECT a.id FROM cms_transfer_artifact a LEFT JOIN cms_job_execution j ON j.id = a.job_id
        WHERE a.expires_at <= ${now}::timestamptz OR
          (a.purpose = 'input' AND j.status IN ('succeeded','failed','cancelled'))
        ORDER BY a.expires_at, a.id LIMIT ${Math.max(1, Math.min(500, limit))}
      ) SELECT a.* FROM cms_transfer_artifact a JOIN expired e ON e.id = a.id`)
      return rows.map(row => record(row as Row))
    },
  }
}

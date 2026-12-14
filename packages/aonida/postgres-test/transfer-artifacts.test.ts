import { createAppServices } from 'aonida/internal'
import { describe, expect, test } from 'vite-plus/test'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('PostgreSQL private transfer artifacts', () => {
  test('scopes artifacts to their initiating user and retains cleanup metadata after identity deletion', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const ownerId = crypto.randomUUID()
      const jobId = crypto.randomUUID()
      await sql`INSERT INTO auth."user" (id, name, email, "emailVerified")
        VALUES (${ownerId}, 'Transfer Super Admin', ${ownerId + '@example.test'}, true)`
      await sql`INSERT INTO auth.cms_users (user_id, status) VALUES (${ownerId}, 'active')`
      await sql`INSERT INTO aonida_jobs.cms_job_execution (id, job_name, input, status, scheduled_at, max_attempts, actor_type, actor_id)
        VALUES (${jobId}::uuid, 'content.transfer', '{}'::jsonb, 'succeeded', now(), 1, 'user', ${ownerId})`
      const database = postgres({ url })
      const runtime = await import('aonida/internal').then(({ createAppServices }) => createAppServices({ models: [], database }))
      const artifact = {
        id: crypto.randomUUID(), jobId, ownerId, storageId: 'private-store', storageKey: crypto.randomUUID(),
        purpose: 'output' as const, filename: 'export.json', contentType: 'application/json', size: 12,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }
      try {
        await runtime.database!.importExportArtifacts!.create(artifact)
        expect(await runtime.database!.importExportArtifacts!.get({ jobId, ownerId, purpose: 'output' })).toEqual(artifact)
        expect(await runtime.database!.importExportArtifacts!.get({ jobId, ownerId: crypto.randomUUID(), purpose: 'output' })).toBeNull()
        await sql`DELETE FROM auth."user" WHERE id = ${ownerId}`
        const expired = { ...artifact, expiresAt: new Date(Date.now() - 1_000).toISOString() }
        await sql`UPDATE aonida_transfer.cms_transfer_artifact SET expires_at = ${expired.expiresAt}::timestamptz WHERE id = ${artifact.id}::uuid`
        expect(await runtime.database!.importExportArtifacts!.listExpired(new Date().toISOString(), 10)).toEqual([expired])
        await runtime.database!.importExportArtifacts!.delete(artifact.id)
        expect(await runtime.database!.importExportArtifacts!.get({ jobId, ownerId, purpose: 'output' })).toBeNull()
      } finally { await runtime.close() }
    })
  })
})

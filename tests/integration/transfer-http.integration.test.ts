import { expect, test } from 'vite-plus/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importExportModule } from 'aonida'
import { localStorage } from '../../packages/providers/storage/local/src/index.js'
import { createAppServices, actorOperationContext } from 'aonida/internal'
import type { AppDefinition, JobExecution } from 'aonida/internal'
import { createAdminAPI } from '../../packages/aonida/src/api/admin-api.js'
import type { AdminAuthentication } from '../../packages/modules/auth/authentication.js'
import { migrate, postgres } from 'aonida/database/postgres'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('Management transfer jobs use durable private files and current authorizations across runtimes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-transfer-'))
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      await sql`ALTER TABLE categories ADD COLUMN details_note text, ADD COLUMN details_restricted text`
      for (const id of ['transfer-owner', 'transfer-editor', 'transfer-peer']) {
        await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${id}, ${id}, ${`${id}@example.test`}, true)`
        await sql`INSERT INTO public.cms_users (user_id) VALUES (${id})`
      }
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('transfer-owner', 'first-administrator')`
      const storage = localStorage({ id: 'private-transfer-fixture', directory, durable: true })
      const afterCommit = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const config: AppDefinition = {
        models: [{ id: 'categories', localization: 'none', fields: [{ name: 'identifier', type: 'text' },
          { name: 'details', type: 'group', fields: [{ name: 'note', type: 'text' }, { name: 'restricted', type: 'text' }] }],
          access: { read: { identifier: { ne: 'private-after-export' } } } }],
        modules: [importExportModule, { name: 'transferFixture', hooks: [{
          model: 'categories',
          async afterCreate({ data }) {
            if (data.identifier === 'unknown-input') throw new Error('Simulated post-commit interruption.')
            if (data.identifier === 'running-cancel') {
              afterCommit.resolve()
              await resume.promise
            }
          },
        }] }],
        providers: { storage: { private: storage } },
        database: postgres({ url, maxConnections: 4 }),
      }
      const runtime = await createAppServices(config)
      const worker = await createAppServices(config)
      const authentication: Pick<AdminAuthentication, 'actor' | 'sessionIdentity'> = {
        actor: async () => ({ status: 'forbidden' }),
        sessionIdentity: async (request: Request) => {
          const id = request.headers.get('x-fixture-user') ?? 'transfer-editor'
          return { status: 'ok', user: { id, name: id, email: `${id}@example.test` }, setCookies: [] }
        },
      }
      const app = createAdminAPI(runtime, { authentication: authentication as AdminAuthentication, allowLocalMutations: true,
        runRequest: (actor, source, work) => actor
          ? runtime.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
          : Promise.reject(new Error('Fixture request has no authenticated actor.')) })
      const request = (path: string, body?: object, user = 'transfer-editor') => app.request(`http://localhost/api/admin/management/v1${path}`, {
        headers: { host: 'localhost', 'x-fixture-user': user, ...(body ? { origin: 'http://localhost' } : {}),
          ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      })
      try {
        const permissions = ['transfer:import', 'transfer:export', 'documents:read', 'documents:write',
          'model.categories:read', 'model.categories:create', 'model.categories:update',
          'field.categories.identifier:read', 'field.categories.identifier:write',
          'field.categories.details:read', 'field.categories.details.note:read',
          'field.categories.details:write', 'field.categories.details.note:write']
        const actorId = 'transfer-owner'
        const role = await runtime.accessManagement.createRole({ name: 'Transfer editor', actorId, permissions })
        for (const userId of ['transfer-editor', 'transfer-peer']) {
          await runtime.accessManagement.assignRoles({ userId, roleIds: [role.id], actorId })
        }
        const modelPath = '/models/categories/content-transfer'
        const jobPath = (id: string) => `/content-transfer/jobs/${id}`
        const readJob = async (id: string) => {
          const response = await request(jobPath(id))
          expect(response.status).toBe(200)
          return (await response.json() as { job: JobExecution }).job
        }

        const source = await runtime.api.create({ model: 'categories', data: { identifier: 'ordinary-export' } })
        const queued = await request(`${modelPath}/export-job`, { format: 'json', scope: 'selected', ids: [source.id], fields: ['identifier'] })
        expect(queued.status).toBe(202)
        const exported = (await queued.json() as { job: JobExecution }).job
        expect((await request(jobPath(exported.id), undefined, 'transfer-peer')).status).toBe(404)
        expect((await request(`${jobPath(exported.id)}/artifact`)).status).toBe(404)
        await worker.jobs.processBatch({ limit: 1 })
        expect(await readJob(exported.id)).toMatchObject({ status: 'succeeded' })
        const download = await request(`${jobPath(exported.id)}/artifact`)
        expect(download.status).toBe(200)
        expect(download.headers.get('cache-control')).toBe('private, no-store')
        expect(await download.json()).toMatchObject({ documents: [{ id: source.id, data: { identifier: 'ordinary-export' } }] })
        expect((await request(`${jobPath(exported.id)}/artifact`, undefined, 'transfer-peer')).status).toBe(404)
        const [artifact] = await sql`SELECT id, storage_key FROM public.cms_transfer_artifact WHERE job_id = ${exported.id}::uuid AND purpose = 'output'`
        if (typeof artifact?.storage_key !== 'string') throw Error('Expected a private artifact key.')
        expect(await storage.stat(artifact.storage_key)).not.toBeNull()

        const partlyVisible = await runtime.api.create({ model: 'categories', data: {
          identifier: 'partly-visible', details: { note: 'Visible', restricted: 'Restricted fixture value' },
        } })
        const groupExport = await request(`${modelPath}/export-job`, { format: 'json', scope: 'selected', ids: [partlyVisible.id], fields: ['details'] })
        expect(groupExport.status).toBe(202)
        const groupJob = (await groupExport.json() as { job: JobExecution }).job
        await worker.jobs.processBatch({ limit: 1 })
        expect(await readJob(groupJob.id)).toMatchObject({ status: 'failed' })
        expect((await request(`${jobPath(groupJob.id)}/artifact`)).status).toBe(404)

        if (source.version === undefined) throw Error('Expected a versioned transfer source.')
        await runtime.api.update({ model: 'categories', id: source.id, expectedVersion: source.version, data: { identifier: 'private-after-export' } })
        const staleDownload = await request(`${jobPath(exported.id)}/artifact`)
        const staleBody = await staleDownload.text()
        expect(staleBody).not.toContain('ordinary-export')
        expect(staleBody).not.toContain('private-after-export')

        const form = (...identifiers: string[]) => {
          const body = new FormData()
          body.set('file', new File([JSON.stringify({ format: 'aonida-content', version: 1,
            documents: identifiers.map(identifier => ({ model: 'categories', data: { identifier } })) })], 'import.json'))
          body.set('config', JSON.stringify({ mode: 'create' }))
          return body
        }
        const reviewedForm = async (identifier: string) => {
          const body = form(identifier)
          const response = await request(`${modelPath}/validate`, body)
          expect(response.status).toBe(200)
          const { reviewId } = await response.json() as { reviewId?: string }
          if (!reviewId) throw Error('Expected a review reference.')
          body.set('reviewId', reviewId)
          return body
        }
        const durable = await reviewedForm('durable-input')
        expect((await request(`${modelPath}/import-job`, durable, 'transfer-peer')).status).toBe(409)
        const submitted = await request(`${modelPath}/import-job`, durable)
        expect(submitted.status).toBe(202)
        const imported = (await submitted.json() as { job: JobExecution }).job
        await worker.jobs.processBatch({ limit: 1 })
        expect(await readJob(imported.id)).toMatchObject({ status: 'succeeded', result: { total: 1, created: 1, unknown: 0 } })
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'durable-input' } } })).toBe(1)

        const restricted = form('restricted-nested-input')
        restricted.set('file', new File([JSON.stringify({ format: 'aonida-content', version: 1,
          documents: [{ model: 'categories', data: { identifier: 'restricted-nested-input', details: { restricted: 'Denied' } } }] })], 'import.json'))
        const rejected = await request(`${modelPath}/import-job`, restricted)
        expect(rejected.status).toBe(202)
        const rejectedJob = (await rejected.json() as { job: JobExecution }).job
        await worker.jobs.processBatch({ limit: 1 })
        expect(await readJob(rejectedJob.id)).toMatchObject({ result: { total: 1, created: 0, failed: 1 } })
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'restricted-nested-input' } } })).toBe(0)

        const hookFailure = await request(`${modelPath}/import-job`, form('unknown-input', 'never-processed'))
        expect(hookFailure.status).toBe(202)
        const hookFailureJob = (await hookFailure.json() as { job: JobExecution }).job
        await worker.jobs.processBatch({ limit: 1 })
        expect(await readJob(hookFailureJob.id)).toMatchObject({ status: 'succeeded',
          result: { total: 2, processed: 2, created: 1, failed: 1, unknown: 0 } })
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'unknown-input' } } })).toBe(0)
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'never-processed' } } })).toBe(1)
        await expect(worker.jobs.retry(hookFailureJob.id)).rejects.toThrow()

        const cancelled = await request(`${modelPath}/import-job`, form('cancelled-input'))
        expect(cancelled.status).toBe(202)
        const cancelledJob = (await cancelled.json() as { job: JobExecution }).job
        expect((await request(`${jobPath(cancelledJob.id)}/cancel`, {}, 'transfer-peer')).status).toBe(404)
        expect((await request(`${jobPath(cancelledJob.id)}/cancel`, {})).status).toBe(200)
        expect((await readJob(cancelledJob.id)).status).toBe('cancelled')
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'cancelled-input' } } })).toBe(0)

        const runningRequest = await request(`${modelPath}/import-job`, form('running-cancel', 'cancelled-before-second-write'))
        expect(runningRequest.status).toBe(202)
        const runningJob = (await runningRequest.json() as { job: JobExecution }).job
        const processing = worker.jobs.processBatch({ limit: 1, leaseMs: 5_000 })
        try {
          expect(await Promise.race([afterCommit.promise.then(() => 'committed'), processing.then(() => 'exited')])).toBe('committed')
          expect((await request(`${jobPath(runningJob.id)}/cancel`, {})).status).toBe(200)
          await new Promise(resolve => setTimeout(resolve, 2_000))
        } finally {
          resume.resolve()
          await processing
        }
        expect(await readJob(runningJob.id)).toMatchObject({ status: 'cancelled', result: { total: 2, processed: 1, created: 1, cancelled: true } })
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'cancelled-before-second-write' } } })).toBe(0)

        const revoked = await request(`${modelPath}/import-job`, await reviewedForm('revoked-input'))
        expect(revoked.status).toBe(202)
        const revokedJob = (await revoked.json() as { job: JobExecution }).job
        await runtime.accessManagement.assignRoles({ userId: 'transfer-editor', roleIds: [], actorId })
        await worker.jobs.processBatch({ limit: 1 })
        expect(await worker.jobs.get(revokedJob.id)).toMatchObject({ status: 'failed' })
        expect((await request(`${jobPath(exported.id)}/artifact`)).status).toBe(403)
        expect(await worker.api.count({ model: 'categories', where: { identifier: { eq: 'revoked-input' } } })).toBe(0)
        expect((await runtime.database!.documents.notifications!.list({ recipientId: 'transfer-editor' })).items.map(item => item.type))
          .toEqual(expect.arrayContaining(['job.succeeded', 'job.failed']))
        await sql`UPDATE public.cms_transfer_artifact SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = ${artifact!.id}::uuid`
        await worker.jobs.processBatch({ limit: 1 })
        expect(await storage.stat(artifact.storage_key)).toBeNull()
        expect(await sql`SELECT id FROM public.cms_transfer_artifact WHERE id = ${artifact!.id}::uuid`).toEqual([])
      } finally {
        await worker.close()
        await runtime.close()
      }
    })
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 25_000)

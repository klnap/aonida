import { expect, test } from 'vite-plus/test'
import { fakeStorage } from '../src/testing/fakes.js'
import { z } from 'zod'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { Job, JobError } from '../../modules/jobs/jobs.js'
import { scenario } from './testing/management.mjs'

const model = 'categories'
const selection = {
  format: 'json',
  scope: 'filtered',
  locale: 'en',
  fields: ['name'],
  where: { or: [{ name: { eq: 'Visible' } }, { name: { eq: 'Absent' } }] },
}
const permissions = [
  'transfer:export',
  'documents:read',
  'model.categories:read',
  'field.categories.name:read',
]

function withExporter(run, extraModules = []) {
  const storage = fakeStorage('archive')
  return scenario(
    async ({ request, anonymous, password, deliveries, login, dashboard, services, sql }) => {
      const { role } = await request('access/roles', 'POST', { name: 'Exporter', permissions }, 201)
      const invite = async (email) => {
        await request(
          'access/invitations',
          'POST',
          { email, roleIds: [role.id], expiresInDays: 1 },
          201,
        )
        await anonymous(
          '/api/invitations/accept',
          'POST',
          { token: deliveries.at(-1).token, password, firstName: 'Desk', lastName: 'Staff' },
          201,
        )
        return login(email, true)
      }
      const client = await invite('exporter@example.test')
      const owner = await dashboard()
      for (const name of ['Visible', 'Other']) {
        await owner.createDocument(model, {
          locale: 'en',
          data: { name, identifier: 'secret-' + name, slug: name.toLowerCase() },
        })
      }
      await run({ client, services, sql, owner, role, invite })
    },
    [importExportModule, ...extraModules],
    undefined,
    undefined,
    { storage: { private: { ...storage.adapter, durable: true } } },
  )
}

test(
  'denied delegated export does not block a system-owned cleanup job',
  () => {
    let cleanupCalls = 0
    const cleanup = Job({
      name: 'test.cleanupTransfer',
      input: z.strictObject({ artifact: z.string() }),
      async run({ input }) {
        cleanupCalls++
        return { removed: input.artifact }
      },
    })
    return withExporter(async ({ client, services, owner, role, sql }) => {
      const delegated = await client.queueContentExport(model, selection)
      const system = await services.jobs.enqueue(
        'test.cleanupTransfer',
        { artifact: 'orphaned-transfer' },
        { actor: { type: 'system' } },
      )
      await owner.updateAccessRole(role.id, {
        name: role.name,
        description: '',
        expectedVersion: role.version,
        permissions: permissions.filter(
          (permission) => permission !== 'field.categories.name:read',
        ),
      })

      expect(await services.jobs.processBatch({ limit: 2 })).toMatchObject({
        claimed: 2,
        completed: 1,
        failed: 1,
      })
      expect(await services.jobs.get(delegated.id)).toMatchObject({
        actor: { type: 'user' },
        status: 'failed',
        attempts: 1,
        retryAvailable: false,
      })
      expect(await services.jobs.get(system.id)).toMatchObject({
        actor: { type: 'system' },
        status: 'succeeded',
        attempts: 1,
        result: { removed: 'orphaned-transfer' },
      })
      expect(cleanupCalls).toBe(1)
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(0)
      expect(await services.jobs.processBatch({ limit: 2 })).toMatchObject({ claimed: 0 })
      expect(cleanupCalls).toBe(1)
    }, [{ name: 'testSystemMaintenance', jobs: [cleanup] }])
  },
  30000,
)

test(
  'filtered background export accepts the same metadata filters and sorts as immediate export for a partial reader',
  () =>
    withExporter(async ({ client, services }) => {
      for (const input of [
        { ...selection, sort: ['-updatedAt', 'createdAt', 'id'] },
        {
          ...selection,
          where: {
            and: [
              selection.where,
              { createdAt: { gt: '2000-01-01T00:00:00.000Z' } },
              { updatedAt: { lt: '2100-01-01T00:00:00.000Z' } },
            ],
          },
        },
      ]) {
        const direct = await client.exportContentTransfer(model, input, 'en')
        const file = JSON.parse(await direct.blob.text())
        expect(file.documents).toMatchObject([{ locales: { en: { name: 'Visible' } } }])
        expect(JSON.stringify(file)).not.toContain('secret-')
        const job = await client.queueContentExport(model, input)
        await services.jobs.processBatch({ limit: 10 })
        expect(await services.jobs.get(job.id)).toMatchObject({ status: 'succeeded' })
        const output = await client.downloadContentTransferJob(job.id)
        expect(JSON.parse(await output.blob.text())).toEqual(file)
      }
    }),
  30000,
)

test(
  'protected sort keys and nested predicates cannot leak records or create an export artifact',
  () =>
    withExporter(async ({ client, sql }) => {
      const jobs = () => sql`SELECT id FROM public.cms_job_execution ORDER BY id`
      const before = await jobs()
      for (const extra of [
        { sort: ['-updatedAt', '-identifier'] },
        { where: { and: [selection.where, { or: [{ identifier: { eq: 'secret-Visible' } }] }] } },
      ]) {
        const input = { ...selection, ...extra }
        await expect(
          client.exportContentTransfer(model, input, 'en'),
          JSON.stringify(extra),
        ).rejects.toMatchObject({
          status: 403,
        })
        await expect(client.queueContentExport(model, input)).rejects.toMatchObject({ status: 403 })
      }
      expect(await jobs()).toEqual(before)
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(0)
    }),
  30000,
)

test(
  'revoking the filter grant after queueing prevents a metadata-sorted export from writing data',
  () =>
    withExporter(async ({ client, services, owner, role, sql }) => {
      const job = await client.queueContentExport(model, { ...selection, sort: ['-createdAt'] })
      await owner.updateAccessRole(role.id, {
        name: role.name,
        description: '',
        expectedVersion: role.version,
        permissions: permissions.filter(
          (permission) => permission !== 'field.categories.name:read',
        ),
      })
      await services.jobs.processBatch({ limit: 10 })
      expect(await services.jobs.get(job.id)).toMatchObject({ status: 'failed' })
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(0)
    }),
  30000,
)

test(
  'a completed export cannot disclose metadata or bytes after its filter grant is revoked',
  () =>
    withExporter(async ({ client, services, owner, role }) => {
      const job = await client.queueContentExport(model, selection)
      await services.jobs.processBatch({ limit: 1 })
      const { actor } = await services.jobs.get(job.id)
      const metadata = () =>
        services.importExportBackground.getOutput({ jobId: job.id, ownerId: actor.id })
      expect(await metadata()).toMatchObject({ jobId: job.id })
      await expect(owner.downloadContentTransferJob(job.id)).rejects.toMatchObject({ status: 404 })
      await owner.updateAccessRole(role.id, {
        name: role.name,
        description: '',
        expectedVersion: role.version,
        permissions: permissions.filter(
          (permission) => permission !== 'field.categories.name:read',
        ),
      })
      await expect(metadata()).rejects.toMatchObject({ code: 'TRANSFER_ACCESS_DENIED' })
      await expect(client.contentTransferJob(job.id)).rejects.toMatchObject({ status: 403 })
      await expect(client.downloadContentTransferJob(job.id)).rejects.toMatchObject({ status: 403 })
    }),
  30000,
)

test(
  'a later field grant cannot expand an already queued export',
  () =>
    withExporter(async ({ client, services, owner, role, sql }) => {
      const request = { ...selection, fields: ['name', 'identifier'] }
      const job = await client.queueContentExport(model, request)
      await owner.updateAccessRole(role.id, {
        name: role.name,
        description: '',
        expectedVersion: role.version,
        permissions: [...permissions, 'field.categories.identifier:read'],
      })
      await services.jobs.processBatch({ limit: 1 })
      expect(await services.jobs.get(job.id)).toMatchObject({
        status: 'failed',
        attempts: 1,
        retryAvailable: false,
      })
      await expect(services.jobs.retry(job.id)).rejects.toThrow()
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(0)
      const fresh = await client.queueContentExport(model, request)
      await services.jobs.processBatch({ limit: 1 })
      const output = await client.downloadContentTransferJob(fresh.id)
      expect(JSON.parse(await output.blob.text()).documents[0].shared.identifier).toBe(
        'secret-visible',
      )
    }),
  30000,
)

test(
  'a legacy transfer without its original grant cannot borrow current permissions',
  () =>
    withExporter(async ({ client, services, sql }) => {
      const job = await client.queueContentExport(model, selection)
      await sql`UPDATE public.cms_job_execution SET input = input - 'grant' WHERE id = ${job.id}::uuid`
      await expect(client.contentTransferJob(job.id)).rejects.toMatchObject({ status: 404 })
      expect(await services.jobs.processBatch({ limit: 1 })).toMatchObject({ failed: 1 })
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(0)
    }),
  30000,
)

test(
  'restoring a projected field permits a fresh export without replaying the denied job',
  () =>
    withExporter(async ({ client, services, owner, role, sql, invite }) => {
      const peer = await invite('peer@example.test')
      const request = { ...selection, fields: ['name', 'identifier'] }
      const setPermissions = (expectedVersion, granted) =>
        owner.updateAccessRole(role.id, {
          name: role.name,
          description: '',
          expectedVersion,
          permissions: granted,
        })
      const expanded = [...permissions, 'field.categories.identifier:read']
      const granted = await setPermissions(role.version, expanded)
      const completed = await client.queueContentExport(model, request)
      await services.jobs.processBatch({ limit: 1 })
      const read = async (id) => {
        const output = await client.downloadContentTransferJob(id)
        return JSON.parse(await output.blob.text()).documents[0].shared.identifier
      }
      expect(await read(completed.id)).toBe('secret-visible')
      for (const other of [peer, owner]) {
        await expect(other.contentTransferJob(completed.id)).rejects.toMatchObject({ status: 404 })
        await expect(other.downloadContentTransferJob(completed.id)).rejects.toMatchObject({ status: 404 })
      }
      const pending = await client.queueContentExport(model, request)
      const narrowed = await setPermissions(granted.version, permissions)
      const status = await client.contentTransferJob(completed.id)
      expect(status).not.toHaveProperty('result')
      expect(Object.keys(status.progress).sort()).toEqual(['percent', 'phase'])
      await expect(
        services.importExportBackground.getOutput({ jobId: completed.id, ownerId: status.actor.id }),
      ).rejects.toThrow()
      await expect(client.downloadContentTransferJob(completed.id)).rejects.toMatchObject({
        status: 403,
      })
      expect(await services.jobs.processBatch({ limit: 1 })).toMatchObject({ failed: 1 })
      await expect(owner.retryJob(pending.id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await setPermissions(narrowed.version, expanded)
      await expect(services.jobs.retry(pending.id)).rejects.toThrow()
      expect(await services.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 0 })
      expect(await services.jobs.get(pending.id)).toMatchObject({
        status: 'failed',
        attempts: 1,
        retryAvailable: false,
      })
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(1)
      const fresh = await client.queueContentExport(model, request)
      await services.jobs.processBatch({ limit: 1 })
      expect(await read(fresh.id)).toBe('secret-visible')
    }),
  30000,
)

test(
  'a privileged operator cannot replay an export denied while its owner was inactive',
  () =>
    withExporter(async ({ client, services, sql, owner }) => {
      const queued = await client.queueContentExport(model, selection)
      const { actor } = await services.jobs.get(queued.id)
      await sql`UPDATE public.cms_users SET status='inactive' WHERE user_id=${actor.id}`
      const process = () => services.jobs.processBatch({ limit: 1 })
      expect(await process()).toMatchObject({ failed: 1, completed: 0 })
      const assertDenied = async () => {
        await expect(owner.retryJob(queued.id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(await process()).toMatchObject({ claimed: 0 })
        expect(await services.jobs.get(queued.id)).toMatchObject({
          status: 'failed',
          attempts: 1,
          retryAvailable: false,
        })
        expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(0)
      }
      await assertDenied()
      await sql`UPDATE public.cms_users SET status='active' WHERE user_id=${actor.id}`
      await assertDenied()
      const fresh = await client.queueContentExport(model, selection)
      expect(await process()).toMatchObject({ completed: 1 })
      const output = await client.downloadContentTransferJob(fresh.id)
      expect(JSON.parse(await output.blob.text()).documents).toHaveLength(1)
    }),
  30000,
)

test('delegated retries recheck the initiating user before resuming protected work', () => {
  let allowed = true
  const checks = []
  let calls = 0
  const report = Job({
    name: 'reports.delegatedRetry',
    input: z.strictObject({}),
    maxAttempts: 3,
    manualRetry: false,
    async authorize({ actor }) {
      checks.push(actor.id)
      return allowed
    },
    async run() {
      calls++
      throw new JobError('temporary provider outage', { retryable: true })
    },
  })
  return scenario(async ({ services, owner, sql }) => {
    const actor = { type: 'user', id: owner.id }
    const job = await services.jobs.enqueue(report.name, {}, { actor })
    await services.jobs.processBatch({ limit: 1 })
    expect(await services.jobs.get(job.id)).toMatchObject({ status: 'queued', attempts: 1 })
    allowed = false
    await sql`UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${job.id}::uuid`
    expect(await services.jobs.processBatch({ limit: 1 })).toMatchObject({ failed: 1, completed: 0 })
    expect(await services.jobs.get(job.id)).toMatchObject({
      status: 'failed', attempts: 2, retryAvailable: false,
    })
    expect(checks).toEqual([owner.id, owner.id])
    expect(calls).toBe(1)
    expect(await services.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 0 })
  }, [{ name: 'reports', jobs: [report] }])
}, 30000)

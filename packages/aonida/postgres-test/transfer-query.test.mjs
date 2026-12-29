import { expect, test } from 'vite-plus/test'
import { fakeStorage } from '../src/testing/fakes.js'
import { importExportModule } from '../../modules/content-transfer/module.js'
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

function withExporter(run) {
  const storage = fakeStorage('archive')
  return scenario(
    async ({ request, anonymous, password, deliveries, login, dashboard, services, sql }) => {
      const email = 'exporter@example.test'
      const { role } = await request('access/roles', 'POST', { name: 'Exporter', permissions }, 201)
      await request(
        'access/invitations',
        'POST',
        { email, roleIds: [role.id], expiresInDays: 1 },
        201,
      )
      await anonymous(
        '/api/invitations/accept',
        'POST',
        { token: deliveries[0].token, password, firstName: 'Desk', lastName: 'Staff' },
        201,
      )
      const client = await login(email, true)
      const owner = await dashboard()
      for (const name of ['Visible', 'Other']) {
        await owner.createDocument(model, {
          locale: 'en',
          data: { name, identifier: 'secret-' + name, slug: name.toLowerCase() },
        })
      }
      await run({ client, services, sql, owner, role })
    },
    [importExportModule],
    undefined,
    undefined,
    { storage: { private: { ...storage.adapter, durable: true } } },
  )
}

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
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(
        0,
      )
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
      expect(await sql`SELECT storage_key FROM public.cms_transfer_artifact`).toHaveLength(
        0,
      )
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
        permissions: permissions.filter((permission) => permission !== 'field.categories.name:read'),
      })
      await expect(metadata()).rejects.toMatchObject({ code: 'TRANSFER_ACCESS_DENIED' })
      await expect(client.contentTransferJob(job.id)).rejects.toMatchObject({ status: 403 })
      await expect(client.downloadContentTransferJob(job.id)).rejects.toMatchObject({ status: 403 })
    }),
  30000,
)

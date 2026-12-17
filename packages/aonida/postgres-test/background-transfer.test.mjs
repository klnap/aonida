import { expect, test } from 'vite-plus/test'
import { fakeStorage } from '../src/testing/fakes.js'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { scenario } from './testing/management.mjs'

const model = 'categories',
  locale = 'en'
const config = {
  mode: 'create',
  mapping: ['identifier', 'name', 'slug'].map((field) => ({ column: field, field })),
}
const file = (rows) =>
  new File(['identifier,name,slug\n' + rows.join('\n')], 'categories.csv', { type: 'text/csv' })
function transfers(run) {
  const storage = fakeStorage('archive')
  let offline = false
  const provider = {
    ...storage.adapter,
    durable: true,
    async delete(key) {
      if (offline) throw Error('Storage unavailable')
      return storage.adapter.delete(key)
    },
  }
  return scenario(
    async ({ services, sql, dashboard }) => {
      const client = await dashboard()
      const execute = () => services.jobs.processBatch({ limit: 1 })
      const artifacts = () =>
        sql`SELECT storage_key, purpose FROM aonida_transfer.cms_transfer_artifact`
      const all = async () => (await services.api.find({ model, locale })).docs
      await run({
        client,
        sql,
        services,
        execute,
        artifacts,
        all,
        storage,
        failDeletes(value) {
          offline = value
        },
      })
    },
    [importExportModule],
    undefined,
    undefined,
    { storage: { private: provider } },
  )
}

test(
  'queued import isolates failed records and removes its private input after reporting committed progress',
  () =>
    transfers(async ({ client, services, execute, artifacts, all, storage }) => {
      const job = await client.queueContentImport(
        model,
        file(['travel,Travel,travel', 'travel,Duplicate,other', 'tools,Tools,tools']),
        config,
        locale,
      )
      expect(job.status).toBe('queued')
      expect(await all()).toEqual([])
      const [input] = await artifacts()
      expect(input.purpose).toBe('input')
      expect(
        await services.importExportBackground.get({ jobId: job.id, ownerId: crypto.randomUUID() }),
      ).toBeNull()
      expect(await execute()).toMatchObject({ claimed: 1, completed: 1 })
      const finished = await client.contentTransferJob(job.id)
      expect(finished).toMatchObject({
        status: 'succeeded',
        progress: { percent: 100 },
        result: { total: 3, created: 2, failed: 1, processed: 3, unknown: 0 },
      })
      expect(finished.result).not.toHaveProperty('items')
      expect((await all()).map((row) => row.name).sort()).toEqual(['Tools', 'Travel'])
      expect(await artifacts()).toHaveLength(0)
      expect(await storage.adapter.stat(input.storage_key)).toBeNull()
      expect(await execute()).toMatchObject({ claimed: 0 })
      await expect(client.downloadContentTransferJob(job.id)).rejects.toMatchObject({ status: 404 })
    }),
  30000,
)

test(
  'cancelled imports never write content and an expired private file survives a failed cleanup for retry',
  () =>
    transfers(async ({ client, services, execute, artifacts, all, storage, failDeletes }) => {
      const job = await client.queueContentImport(model, file(['news,News,news']), config, locale)
      const [input] = await artifacts()
      failDeletes(true)
      expect((await client.cancelContentTransferJob(job.id)).status).toBe('cancelled')
      expect(await execute()).toMatchObject({ claimed: 0 })
      expect(await all()).toEqual([])
      const expire = () => services.importExportBackground.cleanupExpired(new Date('2099-01-01'))
      expect(await expire()).toBe(0)
      expect(await artifacts()).toHaveLength(1)
      expect(await storage.adapter.stat(input.storage_key)).not.toBeNull()
      failDeletes(false)
      expect(await expire()).toBe(1)
      expect(await expire()).toBe(0)
      expect(await storage.adapter.stat(input.storage_key)).toBeNull()
      expect(await artifacts()).toHaveLength(0)
    }),
  30000,
)

test(
  'background export matches an immediate download and becomes unavailable after the selected data changes',
  () =>
    transfers(async ({ client, services, execute }) => {
      const { document } = await client.createDocument(model, {
        locale,
        data: { identifier: 'travel', name: 'Travel', slug: 'travel' },
      })
      const selection = {
        format: 'csv',
        scope: 'selected',
        ids: [document.id],
        fields: ['name'],
        locale,
      }
      const direct = await client.exportContentTransfer(model, selection, locale)
      const job = await client.queueContentExport(model, selection)
      const download = () => client.downloadContentTransferJob(job.id)
      await expect(download()).rejects.toMatchObject({ status: 404 })
      expect(await execute()).toMatchObject({ claimed: 1, completed: 1 })
      const ready = await client.contentTransferJob(job.id)
      expect(ready.status).toBe('succeeded')
      expect(ready.progress).toEqual({ percent: 100, phase: 'ready' })
      expect(ready).not.toHaveProperty('result')
      expect(ready.progress).not.toHaveProperty('metadata')
      expect(
        await services.importExportBackground.download({
          jobId: job.id,
          ownerId: crypto.randomUUID(),
        }),
      ).toBeNull()
      const output = await download()
      expect(await output.blob.text()).toBe(await direct.blob.text())
      expect(output.filename).toBe(direct.filename)
      expect(output.count).toBe(1)
      await services.api.update({
        model,
        id: document.id,
        locale,
        scope: 'localized',
        expectedVersion: document.version,
        data: { name: 'Updated' },
      })
      await expect(download()).rejects.toMatchObject({ status: 404 })
    }),
  30000,
)

test.each([
  ['same length', 'travel,Secret,travel'],
  ['different length', 'unrelated,Unexpected,unrelated'],
])(
  'a replaced private input (%s) cannot import unrelated rows or be retried',
  (_, row) =>
    transfers(async ({ client, services, execute, artifacts, all, storage }) => {
      const job = await client.queueContentImport(
        model,
        file(['travel,Travel,travel']),
        config,
        locale,
      )
      const [input] = await artifacts()
      const replacement = file([row])
      await storage.adapter.put({
        key: input.storage_key,
        filename: replacement.name,
        contentType: replacement.type,
        body: replacement.stream(),
        maxBytes: replacement.size,
      })
      await execute()
      expect(await all()).toEqual([])
      expect(await client.contentTransferJob(job.id)).toMatchObject({
        status: 'failed',
        attempts: 1,
        retryAvailable: false,
      })
      await expect(services.jobs.retry(job.id)).rejects.toThrow()
      expect(await execute()).toMatchObject({ claimed: 0 })
      expect(await artifacts()).toHaveLength(0)
      expect(await storage.adapter.stat(input.storage_key)).toBeNull()
    }),
  30000,
)

test(
  'older queued inputs without a digest still require the recorded artifact identity',
  () =>
    transfers(async ({ client, sql, execute, all }) => {
      for (const [name, replace] of [
        ['Old', false],
        ['Wrong', true],
      ]) {
        const job = await client.queueContentImport(
          model,
          file([[name.toLowerCase(), name, name.toLowerCase()].join(',')]),
          config,
          locale,
        )
        await sql`UPDATE aonida_jobs.cms_job_execution SET input = input - 'inputSha256' WHERE id = ${job.id}::uuid`
        if (replace)
          await sql`UPDATE aonida_transfer.cms_transfer_artifact SET id = ${crypto.randomUUID()}::uuid WHERE job_id = ${job.id}::uuid`
        await execute()
        expect((await client.contentTransferJob(job.id)).status).toBe(
          replace ? 'failed' : 'succeeded',
        )
      }
      expect((await all()).map((row) => row.name)).toEqual(['Old'])
    }),
  30000,
)

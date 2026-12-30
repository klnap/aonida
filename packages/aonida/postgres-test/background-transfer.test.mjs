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
function transfers(run, read = (object) => object, put = (adapter, input) => adapter.put(input)) {
  const storage = fakeStorage('archive')
  let offline = false
  const provider = {
    ...storage.adapter,
    durable: true,
    put: (input) => put(storage.adapter, input),
    async get(input) {
      const object = await storage.adapter.get(input)
      return object ? read(object) : null
    },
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
        sql`SELECT storage_key, purpose FROM public.cms_transfer_artifact`
      const all = async () => (await services.api.find({ model, locale })).results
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
  'disabling a transfer owner blocks queued reads and writes without replay on reactivation',
  () =>
    transfers(async ({ client, services, sql, execute, all, artifacts }) => {
      const queued = await client.queueContentImport(model, file(['travel,Travel,travel']), config, locale)
      const exported = await client.queueContentExport(model, {
        format: 'csv', scope: 'all', fields: ['name'], locale,
      })
      const ownerId = (await services.jobs.get(queued.id)).actor.id
      await sql`UPDATE public.cms_users SET status='inactive' WHERE user_id=${ownerId}`
      for (const job of [queued, exported]) {
        await expect(services.importExportBackground.get({ jobId: job.id, ownerId })).rejects.toMatchObject({ code: 'TRANSFER_ACCESS_DENIED' })
      }
      for (let attempt = 0; attempt < 2; attempt++)
        expect(await execute()).toMatchObject({ claimed: 1, failed: 1, completed: 0 })
      await sql`UPDATE public.cms_users SET status='active' WHERE user_id=${ownerId}`
      for (const job of [queued, exported]) {
        expect(await services.jobs.get(job.id)).toMatchObject({
          status: 'failed', attempts: 1, retryAvailable: false,
        })
      }
      expect(await execute()).toMatchObject({ claimed: 0 })
      expect(await all()).toEqual([])
      expect((await artifacts()).some(({ purpose }) => purpose === 'output')).toBe(false)
      await client.queueContentImport(model, file(['travel,Travel,travel']), config, locale)
      expect(await execute()).toMatchObject({ completed: 1 })
      expect(await all()).toHaveLength(1)
    }),
  30000,
)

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
    transfers(async ({ client, services, execute, sql }) => {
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
      const ownerId = (await services.jobs.get(job.id)).actor.id
      const metadata = (id = ownerId) =>
        services.importExportBackground.getOutput({ jobId: job.id, ownerId: id })
      expect(await metadata(crypto.randomUUID())).toBeNull()
      expect(await metadata()).toMatchObject({ jobId: job.id, ownerId })
      await sql`UPDATE public.cms_users SET status='inactive' WHERE user_id=${ownerId}`
      await expect(metadata()).rejects.toMatchObject({ code: 'TRANSFER_ACCESS_DENIED' })
      await expect(services.importExportBackground.download({ jobId: job.id, ownerId })).rejects.toMatchObject({ code: 'TRANSFER_ACCESS_DENIED' })
      await sql`UPDATE public.cms_users SET status='active' WHERE user_id=${ownerId}`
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
      expect(await metadata()).toBeNull()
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
        await sql`UPDATE public.cms_job_execution SET input = input - 'inputSha256' WHERE id = ${job.id}::uuid`
        if (replace)
          await sql`UPDATE public.cms_transfer_artifact SET id = ${crypto.randomUUID()}::uuid WHERE job_id = ${job.id}::uuid`
        await execute()
        expect((await client.contentTransferJob(job.id)).status).toBe(
          replace ? 'failed' : 'succeeded',
        )
      }
      expect((await all()).map((row) => row.name)).toEqual(['Old'])
    }),
  30000,
)

test(
  'unique matching never lets a repeated document ID overwrite an earlier import row',
  () =>
    transfers(async ({ client, all }) => {
      await client.importContentTransfer(
        model,
        file(['original,Original,original']),
        config,
        locale,
      )
      const [original] = await all()
      const rows = new File(
        [
          'id,identifier,name,slug\n' +
            [original.id, 'first', 'First', 'first'].join(',') +
            '\n' +
            [original.id, 'second', 'Second', 'second'].join(','),
        ],
        'changes.csv',
      )
      const options = { ...config, mode: 'update', idColumn: 'id', matchField: 'identifier' }
      const preview = await client.validateContentTransfer(model, rows, options, locale)
      expect(await all()).toEqual([original])
      const result = await client.importContentTransfer(model, rows, options, locale)
      expect.soft(preview).toMatchObject({ valid: 1, invalid: 1, updates: 1 })
      expect.soft(result).toMatchObject({ updated: 1, failed: 1, unknown: 0 })
      expect(await all()).toMatchObject([{ id: original.id, identifier: 'first', name: 'First' }])
    }),
  30000,
)

test(
  'upsert matches one existing row, creates a new row and rejects a repeated key',
  () =>
    transfers(async ({ client, all, execute }) => {
      await client.importContentTransfer(model, file(['news,Before,news']), config, locale)
      const [before] = await all()
      const input = file(['news,After,news', 'sport,Sport,sport', 'news,Duplicate,other'])
      const options = { ...config, mode: 'upsert', matchField: 'identifier' }
      expect(await client.validateContentTransfer(model, input, options, locale)).toMatchObject({
        valid: 2,
        invalid: 1,
        creates: 1,
        updates: 1,
      })
      const job = await client.queueContentImport(model, input, options, locale)
      expect(await all()).toEqual([before])
      expect(await execute()).toMatchObject({ completed: 1 })
      expect(await client.contentTransferJob(job.id)).toMatchObject({
        result: { created: 1, updated: 1, failed: 1, unknown: 0 },
      })
      const docs = await all()
      expect(docs).toHaveLength(2)
      expect(docs.find((d) => d.id === before.id)).toMatchObject({ name: 'After', slug: 'news' })
      expect(docs.find((d) => d.id !== before.id)).toMatchObject({
        name: 'Sport',
        identifier: 'sport',
      })
    }),
  30000,
)

test(
  'invalid match rules never create records or overwrite an unrelated document',
  () =>
    transfers(async ({ client, all }) => {
      await client.importContentTransfer(model, file(['a,Alpha,a', 'b,Beta,b']), config, locale)
      const before = await all()
      const input = new File(
        ['id,identifier,name,slug\n' + before[0].id + ',' + before[1].identifier + ',Wrong,wrong'],
        'conflict.csv',
      )
      for (const matchField of ['identifier', 'name', 'group.child']) {
        const options = { ...config, mode: 'upsert', idColumn: 'id', matchField }
        expect(await client.validateContentTransfer(model, input, options, locale)).toMatchObject({
          valid: 0,
          invalid: 1,
          creates: 0,
          updates: 0,
        })
        expect(await client.importContentTransfer(model, input, options, locale)).toMatchObject({
          created: 0,
          updated: 0,
          failed: 1,
          unknown: 0,
        })
        expect(await all()).toEqual(before)
      }
    }),
  30000,
)

test('a stream exceeding its declared import size is cancelled and its artifact removed', async () => {
  let cancelled = 0
  let body
  await transfers(
    async ({ client, execute, all, artifacts }) => {
      const job = await client.queueContentImport(
        model,
        file(['travel,Travel,travel']),
        config,
        locale,
      )
      expect(await execute()).toMatchObject({ failed: 1 })
      expect(await client.contentTransferJob(job.id)).toMatchObject({
        status: 'failed',
        retryAvailable: false,
      })
      expect(await all()).toEqual([])
      expect(await artifacts()).toEqual([])
      expect(body.locked).toBe(false)
      expect(cancelled).toBe(1)
    },
    (object) => {
      body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(object.size + 1))
        },
        cancel() {
          cancelled++
        },
      })
      return { ...object, body }
    },
  )
}, 30000)

test.each(['wrong key', 'oversized', 'wrong size'])(
  'export download rejects %s storage metadata and closes the unread stream',
  async (fault) => {
    let cancelled = 0
    let body
    await transfers(
      async ({ client, execute, services }) => {
        const doc = await services.api.create({ model, locale, data: { name: 'Report' } })
        const job = await client.queueContentExport(model, {
          format: 'csv',
          scope: 'selected',
          ids: [doc.id],
          fields: ['name'],
          locale,
        })
        expect(await execute()).toMatchObject({ completed: 1 })
        await expect(client.downloadContentTransferJob(job.id)).rejects.toMatchObject({
          status: 404,
        })
        expect(body.locked).toBe(false)
        expect(cancelled).toBe(1)
      },
      (object) => {
        body = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1))
          },
          pull(controller) {
            controller.close()
          },
          cancel() {
            cancelled++
          },
        })
        const metadata =
          fault === 'wrong key'
            ? { key: 'other' }
            : { size: fault === 'oversized' ? 33554433 : object.size + 1 }
        return { ...object, ...metadata, body }
      },
    )
  },
  30000,
)

test(
  'an expired queued import cannot run when storage cleanup is temporarily unavailable',
  () =>
    transfers(async ({ client, sql, services, execute, all, artifacts, failDeletes, storage }) => {
      const job = await client.queueContentImport(
        model,
        file(['travel,Travel,travel']),
        config,
        locale,
      )
      const [input] = await artifacts()
      await sql`UPDATE public.cms_transfer_artifact SET expires_at = now() - interval '1 minute' WHERE job_id = ${job.id}::uuid`
      failDeletes(true)
      const outcome = await execute()
      expect(storage.calls.all.some((call) => call.method === 'get')).toBe(false)
      expect.soft(await all()).toEqual([])
      expect.soft(outcome).toMatchObject({ failed: 1, completed: 0 })
      expect
        .soft(await client.contentTransferJob(job.id))
        .toMatchObject({ status: 'failed', retryAvailable: false })
      expect(await artifacts()).toEqual([input])
      failDeletes(false)
      expect(await services.importExportBackground.cleanupExpired()).toBe(1)
      expect(await storage.adapter.stat(input.storage_key)).toBeNull()
      expect(await artifacts()).toEqual([])
    }),
  30000,
)

test(
  'failed job registration removes the private file and leaves no import to claim',
  () =>
    transfers(async ({ client, sql, storage, artifacts, all, execute }) => {
      await sql`ALTER TABLE public.cms_job_execution ADD CONSTRAINT reject_import CHECK (job_name <> 'content-transfer.import') NOT VALID`
      const queue = () => client.queueContentImport(model, file(['news,News,news']), config, locale)
      try {
        await expect(queue()).rejects.toMatchObject({ status: 500 })
      } finally {
        await sql`ALTER TABLE public.cms_job_execution DROP CONSTRAINT reject_import`
      }
      const uploads = storage.calls.all.filter((call) => call.method === 'put')
      expect(uploads).toHaveLength(1)
      expect(await storage.adapter.stat(uploads[0].key)).toBeNull()
      expect(await artifacts()).toEqual([])
      expect(await execute()).toMatchObject({ claimed: 0 })
      expect(await all()).toEqual([])
      const next = await queue()
      expect(await execute()).toMatchObject({ completed: 1 })
      expect(await client.contentTransferJob(next.id)).toMatchObject({
        result: { created: 1, failed: 0 },
      })
      expect(await all()).toMatchObject([{ name: 'News' }])
      expect(await artifacts()).toEqual([])
    }),
  30000,
)

const assignedKey = (adapter, input) => adapter.put({ ...input, key: 'private/' + input.key })

test(
  'queued import reads and removes the stable provider key after failed cleanup is retried',
  () =>
    transfers(
      async ({ client, execute, storage, artifacts, all, failDeletes, services }) => {
        const job = await client.queueContentImport(model, file(['news,News,news']), config, locale)
        const key = storage.calls.all.find((call) => call.method === 'put').key
        expect((await artifacts())[0].storage_key).toBe(key)
        failDeletes(true)
        expect(await execute()).toMatchObject({ completed: 1 })
        expect(await all()).toMatchObject([{ name: 'News' }])
        expect((await client.contentTransferJob(job.id)).result.created).toBe(1)
        expect(await storage.adapter.stat(key)).not.toBeNull()
        failDeletes(false)
        expect(await services.importExportBackground.cleanupExpired()).toBe(1)
        expect(await storage.adapter.stat(key)).toBeNull()
        expect(await artifacts()).toEqual([])
      },
      undefined,
      assignedKey,
    ),
  30000,
)

test(
  'private export uses the provider key for downloads and expiry',
  () =>
    transfers(
      async ({ client, execute, services, storage, artifacts }) => {
        const doc = await services.api.create({ model, locale, data: { name: 'Stable' } })
        const job = await client.queueContentExport(model, {
          format: 'json',
          scope: 'selected',
          ids: [doc.id],
          fields: ['name'],
          locale,
        })
        expect(await execute()).toMatchObject({ completed: 1 })
        const output = await client.downloadContentTransferJob(job.id)
        expect(JSON.parse(await output.blob.text()).documents).toMatchObject([
          { locales: { en: { name: 'Stable' } } },
        ])
        const key = storage.calls.all.find((call) => call.method === 'put').key
        expect((await artifacts())[0].storage_key).toBe(key)
        expect(await services.importExportBackground.cleanupExpired(new Date('2099-01-01'))).toBe(1)
        expect(await storage.adapter.stat(key)).toBeNull()
        await expect(client.downloadContentTransferJob(job.id)).rejects.toMatchObject({
          status: 404,
        })
      },
      undefined,
      assignedKey,
    ),
  30000,
)

test(
  'inconsistent size after key assignment cleans up the provider object before job registration',
  () =>
    transfers(
      async ({ client, storage, artifacts, execute, all }) => {
        await expect(
          client.queueContentImport(model, file(['news,News,news']), config, locale),
        ).rejects.toMatchObject({ status: 500 })
        const key = storage.calls.all.find((call) => call.method === 'put').key
        expect(await storage.adapter.stat(key)).toBeNull()
        expect(await artifacts()).toEqual([])
        expect(await execute()).toMatchObject({ claimed: 0 })
        expect(await all()).toEqual([])
      },
      undefined,
      async (adapter, input) => ({ ...(await assignedKey(adapter, input)), size: 1 }),
    ),
  30000,
)

test('a provider returning an occupied key cannot redirect or delete another queued input', async () => {
  let first
  await transfers(
    async ({ client, storage, artifacts, execute, all }) => {
      const queue = (name) =>
        client.queueContentImport(model, file([name + ',' + name + ',' + name]), config, locale)
      await queue('news')
      const before = await artifacts()
      await expect(queue('more')).rejects.toMatchObject({ status: 500 })
      expect(await artifacts()).toEqual(before)
      expect(await storage.adapter.stat(first.key)).not.toBeNull()
      expect(await execute()).toMatchObject({ completed: 1 })
      expect(await all()).toMatchObject([{ name: 'news' }])
      expect(await execute()).toMatchObject({ claimed: 0 })
    },
    undefined,
    async (adapter, input) => {
      if (!first) first = await assignedKey(adapter, input)
      else await input.body.cancel()
      return first
    },
  )
}, 30000)

test(
  'lost acknowledgement after provider key binding cleans the committed object without queueing',
  () =>
    transfers(
      async ({ client, services, storage, execute, artifacts }) => {
        const repository = services.database.importExportArtifacts
        const bind = repository.bindStorageKey
        let committed = false
        repository.bindStorageKey = async (...args) => {
          committed = await bind(...args)
          throw Error('lost acknowledgement')
        }
        try {
          await expect(
            client.queueContentImport(model, file(['news,News,news']), config, locale),
          ).rejects.toMatchObject({ status: 500 })
        } finally {
          repository.bindStorageKey = bind
        }
        expect(committed).toBe(true)
        const key = storage.calls.all.find((call) => call.method === 'put').key
        expect(await storage.adapter.stat(key)).toBeNull()
        expect(await artifacts()).toEqual([])
        expect(await execute()).toMatchObject({ claimed: 0 })
      },
      undefined,
      assignedKey,
    ),
  30000,
)

for (const fault of [
  'size mismatch',
  'cleanup lookup unavailable',
  'cleanup storage unavailable',
]) {
  test(
    'failed private export recovers from ' + fault + ' without making bytes downloadable',
    () =>
      transfers(
        async ({ client, services, storage, execute, artifacts, failDeletes }) => {
          const doc = await services.api.create({ model, locale, data: { name: 'Report' } })
          const request = {
            format: 'json',
            scope: 'selected',
            ids: [doc.id],
            fields: ['name'],
            locale,
          }
          const job = await client.queueContentExport(model, request)
          const repository = services.database.importExportArtifacts
          const get = repository.get
          if (fault === 'cleanup lookup unavailable')
            repository.get = async () => {
              throw Error('offline')
            }
          failDeletes(fault === 'cleanup storage unavailable')
          try {
            await execute()
          } finally {
            repository.get = get
            failDeletes(false)
          }
          expect(await services.jobs.get(job.id)).toMatchObject({ status: 'failed' })
          await expect(client.downloadContentTransferJob(job.id)).rejects.toMatchObject({
            status: 404,
          })
          const key = storage.calls.all.find((call) => call.method === 'put').key
          if (fault === 'size mismatch') {
            expect(await artifacts()).toEqual([])
            expect(await storage.adapter.stat(key)).toBeNull()
          } else {
            expect(await artifacts()).toEqual([{ storage_key: key, purpose: 'output' }])
            expect(await storage.adapter.stat(key)).not.toBeNull()
            expect(await services.importExportBackground.cleanupExpired()).toBe(0)
            expect(
              await services.importExportBackground.cleanupExpired(new Date('2099-01-01')),
            ).toBe(1)
          }
          expect(await storage.adapter.stat(key)).toBeNull()
          expect(await artifacts()).toEqual([])
          expect(await services.importExportBackground.cleanupExpired(new Date('2099-01-01'))).toBe(
            0,
          )
        },
        undefined,
        async (adapter, input) => ({ ...(await assignedKey(adapter, input)), size: 1 }),
      ),
    30000,
  )
}

test(
  'a replaced reservation cannot be claimed or removed by a stale uploader',
  () =>
    transfers(
      async ({ client, services, storage, sql, execute, all, artifacts }) => {
        const repository = services.database.importExportArtifacts
        const bind = repository.bindStorageKey
        let claimed
        repository.bindStorageKey = async (id, staging, key) => {
          await sql`UPDATE public.cms_transfer_artifact SET id=gen_random_uuid(), storage_key=${key} WHERE id=${id}::uuid`
          claimed = await bind(id, staging, key)
          return claimed
        }
        try {
          await expect(
            client.queueContentImport(model, file(['news,News,news']), config, locale),
          ).rejects.toMatchObject({ status: 500 })
        } finally {
          repository.bindStorageKey = bind
        }
        expect(claimed).toBe(false)
        expect(await execute()).toMatchObject({ claimed: 0 })
        expect(await all()).toEqual([])
        const key = storage.calls.all.find((call) => call.method === 'put').key
        expect(await artifacts()).toEqual([{ storage_key: key, purpose: 'input' }])
        expect(await storage.adapter.stat(key)).not.toBeNull()
        expect(await services.importExportBackground.cleanupExpired(new Date('2099-01-01'))).toBe(1)
        expect(await storage.adapter.stat(key)).toBeNull()
      },
      undefined,
      assignedKey,
    ),
  30000,
)

test('a short private input cannot commit a valid prefix or leave a locked stream', async () => {
  let body
  await transfers(
    async ({ client, services, execute, artifacts, all, sql }) => {
      const job = await client.queueContentImport(
        model,
        file(['news,News,news', 'other,Other,other']),
        config,
        locale,
      )
      // Isolate the byte-count check from digest verification for legacy jobs.
      await sql`UPDATE public.cms_job_execution SET input = input - 'inputSha256' WHERE id = ${job.id}::uuid`
      await execute()
      expect(await services.jobs.get(job.id)).toMatchObject({ status: 'failed' })
      expect(body.locked).toBe(false)
      expect(await all()).toEqual([])
      expect(await artifacts()).toEqual([])
    },
    async (object) => {
      await object.body.cancel()
      body = new Blob(['identifier,name,slug\nnews,News,news']).stream()
      return { ...object, body }
    },
  )
}, 30000)

test.each([false, true])('reviewed imports preserve intervening creates and updates (queued=%s)', queued =>
  transfers(async ({ client, execute, all }) => {
    const options = { ...config, mode: 'upsert', matchField: 'identifier' }
    await client.importContentTransfer(model, file(['news,Before,news']), config, locale)
    const input = file(['news,Spreadsheet,news', 'sport,Spreadsheet,sport', 'music,Music,music'])
    const review = await client.validateContentTransfer(model, input, options, locale)
    expect(review).toMatchObject({ creates: 2, updates: 1, invalid: 0, reviewId: expect.any(String) })
    const job = queued && await client.queueContentImport(model, input, options, locale, undefined, review.reviewId)
    await client.importContentTransfer(model, file(['news,Manual,news', 'sport,New,sport']), options, locale)
    const manual = await all()
    expect(manual).toHaveLength(2)
    const result = queued
      ? (await execute(), (await client.contentTransferJob(job.id)).result)
      : await client.importContentTransfer(model, input, options, locale, undefined, review.reviewId)
    expect(result).toMatchObject({ created: 1, updated: 0, failed: 2, unknown: 0 })
    if (queued) expect(result.conflicts).toEqual([1, 2])
    if (!queued) expect(result.items.slice(0, 2).map(item => item.issues[0].code))
      .toEqual(['IMPORT_REVIEW_CONFLICT', 'IMPORT_REVIEW_CONFLICT'])
    const after = await all()
    expect(after).toHaveLength(3)
    expect(after).toEqual(expect.arrayContaining(manual))
    const music = after.find(item => item.identifier === 'music')
    const retry = await client.validateContentTransfer(model, input, options, locale, undefined, [1, 2])
    expect(retry).toMatchObject({ total: 2, updates: 2, invalid: 0 })
    expect(retry.reviewId).toBeTruthy()
    expect(await client.importContentTransfer(model, input, options, locale, undefined, retry.reviewId))
      .toMatchObject({ total: 2, updated: 2, failed: 0 })
    expect(await all()).toContainEqual(music)
    await expect(client.importContentTransfer(model, input, options, locale, undefined, review.reviewId))
      .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
  }), 30000)

test('changed reviewed input is rejected before the first write', () =>
  transfers(async ({ client, all }) => {
    const input = file(['news,Before,news'])
    for (const [source, settings, language = locale] of [
      [file(['news,After,news']), config],
      [input, { ...config, emptyCell: 'null' }],
      [input, { ...config, mapping: config.mapping.slice(0, 2) }],
      [input, config, 'pl'],
    ]) {
      const review = await client.validateContentTransfer(model, input, config, locale)
      expect(review.reviewId).toBeTruthy()
      await expect(client.importContentTransfer(model, source, settings, language, undefined, review.reviewId))
        .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    }
    expect(await all()).toEqual([])
  }), 30000)

test('reviewed unique match cannot be redirected to another document with the same version', () =>
  transfers(async ({ client, all }) => {
    await client.importContentTransfer(model, file(['news,Before,news']), config, locale)
    const [original] = await all()
    const options = { ...config, mode: 'update', matchField: 'identifier' }
    const input = file(['news,Overwrite,news'])
    const review = await client.validateContentTransfer(model, input, options, locale)
    expect(review).toMatchObject({ updates: 1, reviewId: expect.any(String) })
    const moved = new File(['id,identifier,name,slug\n' + original.id + ',other,Other,other'], 'move.csv')
    await client.importContentTransfer(model, moved, { ...config, mode: 'update', idColumn: 'id' }, locale)
    await client.importContentTransfer(model, file(['news,Manual,news']), config, locale)
    const before = await all()
    expect(before).toHaveLength(2)
    const result = await client.importContentTransfer(model, input, options, locale, undefined, review.reviewId)
    expect(result).toMatchObject({ updated: 0, failed: 1, items: [{ issues: [{ code: 'IMPORT_REVIEW_CONFLICT' }] }] })
    expect(await all()).toEqual(before)
  }), 30000)

test('a concurrent write after the last reviewed lookup wins at the transaction boundary', () =>
  transfers(async ({ client, services, all }) => {
    await client.importContentTransfer(model, file(['news,Before,news']), config, locale)
    const source = file(['news,Spreadsheet,news'])
    const settings = { ...config, mode: 'update', matchField: 'identifier' }
    let review
    const input = {
      ...settings, locale, model, filename: source.name, bytes: new Uint8Array(await source.arrayBuffer()),
      authorization: { assertModel() {}, assertFields() {}, assertDocument() {} },
    }
    await services.importExport.validate({ ...input, captureReview(value) { review = value } })
    expect(review).toBeDefined()
    let intervening
    const result = await services.importExport.importFile({
      ...input, review, authorization: {
        ...input.authorization,
        async assertDocument() {
          await client.importContentTransfer(model, file(['news,Manual,news']), settings, locale)
          intervening = await all()
        },
      },
    })
    expect(intervening).toMatchObject([{ name: 'Manual' }])
    expect(result).toMatchObject({ updated: 0, failed: 1, items: [{ issues: [{ code: 'IMPORT_REVIEW_CONFLICT' }] }] })
    expect(await all()).toEqual(intervening)
  }), 30000)

test(
  'revocation at an import checkpoint stops before the next document transaction',
  () =>
    transfers(async ({ client, services, sql, execute, all }) => {
      const job = await client.queueContentImport(
        model, file(['first,First,first', 'second,Second,second']), config, locale,
      )
      await sql.unsafe(`CREATE FUNCTION disable_transfer_owner() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE public.cms_users SET status = 'inactive' WHERE user_id IN
            (SELECT actor_id FROM public.cms_job_execution WHERE status = 'running' AND job_name = 'content-transfer.import');
          RETURN NEW;
        END $$`)
      await sql.unsafe(`CREATE TRIGGER revoke_after_first_document AFTER INSERT
        ON public.categories FOR EACH ROW
        EXECUTE FUNCTION disable_transfer_owner()`)
      expect(await execute()).toMatchObject({ failed: 1, completed: 0 })
      expect(await services.jobs.get(job.id)).toMatchObject({ status: 'failed', attempts: 1 })
      expect((await all()).map((row) => row.name)).toEqual(['First'])
      expect((await services.api.find({ model, locale, stage: 'published' })).results).toEqual([])
      expect(await execute()).toMatchObject({ claimed: 0 })
    }),
  30000,
)

import {
  signSanityUploadReceipt,
  verifySanityUploadTicket,
} from '../../modules/media/protocol/sanity-upload.js'
import { createAdminAPI } from '../src/api/admin-api.js'
import { atApiPath } from '../src/api/route-prefix.js'
import { DashboardClient } from '../src/dashboard/api/client.js'
import { expect, test } from 'vite-plus/test'
import { createHash } from 'node:crypto'
import { compileAppSchema } from '../src/application/app-services.js'
import { createAppHost } from '../src/application/instance.js'
import { Model, text, media as mediaField, group, richText } from '../src/models/declarations.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { extractMediaReferences } from '../src/database/index.js'
import { login } from './testing/workflows.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { diffSchema } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const bytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const image = (name) => new File([bytes], name, { type: 'image/png' })
function interruptedImage(size) {
  return new ReadableStream({
    start(controller) {
      const chunk = new Uint8Array(size)
      chunk.set(bytes.subarray(0, size))
      controller.enqueue(chunk)
    },
    pull() {
      throw new Error('upstream disconnected')
    },
  })
}
const recipe = { kind: 'image', output: { format: 'image/png' } }

async function session(host, credentials, apiPath = '/api') {
  const origin = 'http://127.0.0.1:4178'
  const signIn = await host.authentication.handle(
    new Request(origin + '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(credentials),
    }),
    '127.0.0.1',
  )
  expect(signIn.status).toBe(200)
  const cookie = signIn.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const api = atApiPath(createAdminAPI(host.services, {
    apiPath,
    authentication: host.authentication,
    runRequest: host.runRequest,
    production: false,
    allowLocalMutations: true,
  }), apiPath)
  const fetch = (url, init = {}) =>
    api.request(
      new Request(url, {
        ...init,
        headers: {
          ...Object.fromEntries(new Headers(init.headers)),
          cookie,
          origin,
          host: new URL(origin).host,
        },
      }),
    )
  return { origin, fetch, api }
}

async function library(run, transport, owners = [], contentAPI, enumerate = true, multipart = false, archiveAdapter) {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const models = [
      Model({
        name: 'asset',
        localization: 'none',
        upload: {
          mimeTypes: ['image/png'],
          ...(transport ? { maxSizeBytes: transport.maxSizeBytes, destinations: ['archive', 'images'] } : {}),
        },
        schema: { title: text({ required: true }) },
      }),
      ...owners,
    ]
    const storage = fakeStorage()
    const uploads = new Map()
    const multipartCalls = { complete: 0, abort: 0, completeStarted: Promise.withResolvers(), completeRelease: Promise.withResolvers(),
      partStarted: Promise.withResolvers(), partRelease: Promise.withResolvers() }
    const multipartOperations = multipart ? {
      async create(input) {
        const uploadId = crypto.randomUUID()
        uploads.set(uploadId, { ...input, parts: new Map() })
        return uploadId
      },
      async uploadPart(input) {
        const upload = uploads.get(input.uploadId)
        if (!upload || upload.key !== input.key) throw new Error('Unknown multipart upload')
        if (multipartCalls.blockPart) {
          multipartCalls.partStarted.resolve()
          await multipartCalls.partRelease.promise
          multipartCalls.blockPart = false
        }
        let body
        try { body = Buffer.from(await new Response(input.body).arrayBuffer()) }
        catch (error) { multipartCalls.uploadPartError = String(error); throw error }
        if (body.length !== input.size) throw new Error('Invalid multipart part size')
        const etag = createHash('sha256').update(body).digest('hex')
        upload.parts.set(input.partNumber, { partNumber: input.partNumber, size: body.length, etag, body })
        return { partNumber: input.partNumber, size: body.length, etag }
      },
      async listParts(input) {
        const upload = uploads.get(input.uploadId)
        if (!upload || upload.key !== input.key) throw new Error('Unknown multipart upload')
        return [...upload.parts.values()].sort((a, b) => a.partNumber - b.partNumber)
      },
      async complete(input) {
        const upload = uploads.get(input.uploadId)
        if (!upload || upload.key !== input.key) throw new Error('Unknown multipart upload')
        multipartCalls.complete++
        if (multipartCalls.blockComplete) {
          multipartCalls.completeStarted.resolve()
          await multipartCalls.completeRelease.promise
          multipartCalls.blockComplete = false
        }
        const data = Buffer.concat(input.parts.map(part => {
          const stored = upload.parts.get(part.partNumber)
          if (!stored || stored.etag !== part.etag) throw new Error('Multipart evidence mismatch')
          return stored.body
        }))
        await storage.adapter.put({ key: input.key, contentType: upload.contentType, filename: upload.filename,
          maxBytes: 90_000_000, body: new Blob([data]).stream() })
        uploads.delete(input.uploadId)
        if (multipartCalls.failAfterComplete) {
          multipartCalls.failAfterComplete = false
          multipartCalls.failNextStat = true
          throw new Error('completion response lost')
        }
      },
      async abort(input) {
        multipartCalls.abort++
        if (multipartCalls.failAbort) {
          multipartCalls.failAbort = false
          throw new Error('abort failed')
        }
        uploads.delete(input.uploadId)
      },
    } : undefined
    const failures = new Set()
    const failedDeletes = new Set()
    const listing = { keys: [], failed: false, scans: 0 }
    const reads = new Map()
    const adapter = {
      ...storage.adapter,
      async *listKeys() {
        listing.scans++
        yield* listing.keys
        if (listing.failed) throw new Error('Listing unavailable')
      },
      ...(transport
        ? {
            capabilities: {
              ...storage.adapter.capabilities,
              directUpload: true,
              directUploadProtocols: [transport.protocol],
            },
            directUploadContext: { projectId: 'testproject', dataset: 'testdataset' },
            ...(multipartOperations ? { multipart: multipartOperations } : {}),
          }
        : {}),
      async get(input) {
        const stored = await storage.adapter.get(input)
        return stored && reads.has(input.key) ? { ...stored, body: reads.get(input.key) } : stored
      },
      async delete(key) {
        if (failedDeletes.has(key)) throw new Error('Delete unavailable')
        return storage.adapter.delete(key)
      },
      async stat(key) {
        if (multipartCalls.failNextStat) {
          multipartCalls.failNextStat = false
          throw new Error('provider temporarily unavailable')
        }
        if (failures.has(key)) throw new Error('Storage unavailable')
        return storage.adapter.stat(key)
      },
    }
    if (!enumerate) delete adapter.listKeys
    const archive = transport ? fakeStorage('archive') : undefined
    const providers = { storage: { default: adapter, ...(archive && { images: adapter, archive: archiveAdapter ?? archive.adapter }) }, ...(transport ? { upload: transport } : {}) }
    const schema = compilePostgresSchema(compileAppSchema({ models, providers }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const openHost = (storageProvider = adapter) => createAppHost(
      {
        models,
        ...(contentAPI ? { contentAPI } : {}),
        database: { url, migrations: playgroundMigrations },
        providers: { ...providers, storage: { ...providers.storage, default:storageProvider } },
      },
      { production: false },
    )
    const host = await openHost()
    try {
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const options = { actor: await login(host, credentials.email, credentials.password) }
      const media = host.app.media
      const upload = async (name, title) => {
        const { document } = await media.upload({ file: image(name), data: { title } }, options)
        return { model: 'asset', id: document.id }
      }
      await run({
        host, openHost: () => openHost({ ...adapter, close:async () => {} }),
        credentials,
        sql,
        options,
        media,
        upload,
        storage,
        failures,
        failedDeletes,
        reads,
        listing,
        multipartCalls,
        uploads,
      })
    } finally {
      await host.close()
    }
  })
}

test('storage migration resumes after a lost destination put response without switching early or copying twice', () => {
  const archive = fakeStorage('archive')
  let failAfterPut = true
  const wrappedDestination = {
    ...archive.adapter,
    async put(input) {
      const metadata = await archive.adapter.put(input)
      if (failAfterPut) {
        failAfterPut = false
        throw new Error('destination response lost')
      }
      return metadata
    },
  }
  return library(async ({ media, options, upload, storage }) => {
    const asset = await upload('migration-source.png', 'Migration source')
    const [source] = await media.planStorageMigration({ destination: 'archive' }, options)
    expect(source).toMatchObject({ status: 'ready', sourceStorage: 'local' })
    const migration = {
      ...asset,
      destination: 'archive',
      sourceStorage: source.sourceStorage,
      sourceKey: source.sourceKey,
      expectedSourceVersion: source.sourceVersion,
    }
    await expect(media.migrateStorage(migration, options)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await media.planStorageMigration({ destination: 'archive' }, options)).toEqual([source])
    const sourceCalls = storage.calls.all.length
    const destinationCalls = archive.calls.all.length
    const beforeRetry = await media.get(asset, options)
    expect(Buffer.from(await new Response(beforeRetry.body).arrayBuffer())).toEqual(bytes)
    expect(storage.calls.all.slice(sourceCalls)).toContainEqual(expect.objectContaining({ method: 'get', key: source.sourceKey }))
    expect(archive.calls.all).toHaveLength(destinationCalls)
    const migrated = await media.migrateStorage(migration, options)
    expect(migrated).toMatchObject({ status: 'migrated', destination: 'archive' })
    expect(await media.migrateStorage(migration, options)).toMatchObject({ status: 'already-migrated' })
    expect(archive.calls.all.filter(call => call.method === 'put')).toHaveLength(1)
    const read = await media.get(asset, options)
    expect(Buffer.from(await new Response(read.body).arrayBuffer())).toEqual(bytes)
  }, {
    id: 'migration-test', endpoint: 'https://uploads.test', storage: 'local', protocol: 'sanity-assets-v1',
    secret: crypto.randomUUID() + crypto.randomUUID(), maxSizeBytes: 1024,
  }, [], undefined, true, false, wrappedDestination)
}, 60000)

test('media pickers traverse a bounded catalog and reject changed filters', () =>
  library(async ({ media, options, upload }) => {
    const a = await upload('ant.png', 'Ant')
    const z = await upload('zebra.png', 'Zebra')
    const list = (cursor, search) => media.list({ model: 'asset', sort: 'filename', search,
      pagination: { mode: 'cursor', limit: 1, ...cursor } }, options)
    const first = await list({})
    expect(first.results[0].id).toBe(a.id)
    expect(first.pagination.total).toBeUndefined()
    const after = first.pagination.nav.cursors.next
    const next = await list({ after })
    expect(next.results[0].id).toBe(z.id)
    expect((await list({ before: next.pagination.nav.cursors.prev })).results).toEqual(first.results)
    await expect(list({ after }, 'Zebra')).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
  }, undefined, [], { cursorSecret: crypto.randomUUID() }), 60000)

test(
  'catalog filtering, range reads and deletion keep original and rendition identities separate',
  () =>
    library(async ({ media, options, upload, storage }) => {
      const z = await upload('zebra.png', 'Zebra')
      const a = await upload('ant.png', 'Ant')
      const list = (input) => media.list({ model: ['asset'], pagination: { total: true }, ...input }, options)
      const single = await media.list({ model: 'asset', pagination: { total: true }, search: 'ant' }, options)
      expect(await list({ search: 'ant' })).toEqual(single)
      expect(await list({ model: ['asset', 'asset'], search: 'ant' })).toEqual(single)
      for (const invalid of [{ model: [] }, { model: 'missing' }, { models: ['asset'] }])
        await expect(media.list(invalid, options)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(await list({ sort: 'filename', pagination: { limit: 1, page: 2, total: true } })).toMatchObject({
        pagination: { total: { items: 2 } },
        results: [{ ...z, filename: 'zebra.png' }],
      })
      expect(
        await list({
          search: 'ant',
          kinds: ['image'],
          minBytes: bytes.length,
          maxBytes: bytes.length,
        }),
      ).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [{ ...a, file: { width: 1, height: 1, size: bytes.length } }],
      })
      expect((await list({ maxBytes: bytes.length - 1 })).pagination.total.items).toBe(0)
      expect((await list({ kinds: ['video'] })).pagination.total.items).toBe(0)
      expect(await media.listVisual({ model: 'asset', search: 'Zebra' }, options)).toMatchObject({
        pagination: { nav: { has: { next: false } } },
        results: [{ document: { id: z.id, title: 'Zebra' } }],
      })
      expect((await media.usage(a, options)).docs).toEqual([])
      for (const pagination of [{ limit: 101 }, { page: 0 }])
        await expect(list({ pagination })).rejects.toMatchObject({ code: 'INVALID_PAGINATION' })
      for (const input of [
        { search: 'a\0b' },
        { sort: 'unknown' },
        { minBytes: 10, maxBytes: 1 },
        { from: '2026-03-01', to: '2026-02-01' },
        { filterExpression: { type: 'invalid' } },
      ])
        await expect(list(input)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const rendition = await media.createRendition(
        { ...z, recipe, body: image('small.png').stream(), filename: 'small.png' },
        options,
      )
      const derived = { ...z, renditionId: rendition.renditionId }
      expect(await media.renditions(z, options)).toMatchObject([derived])
      for (const target of [z, derived]) {
        const result = await media.get({ ...target, start: 1, end: 5 }, options)
        expect(result).not.toHaveProperty('key')
        expect(Buffer.from(await new Response(result.body).arrayBuffer())).toEqual(
          bytes.subarray(1, 6),
        )
      }
      expect(await media.get({ ...a, renditionId: rendition.renditionId }, options)).toBeNull()
      await expect(media.deleteMany([z, z], options)).rejects.toMatchObject({
        code: 'INVALID_OPERATION',
      })
      expect((await list({})).pagination.total.items).toBe(2)
      expect(await media.deleteMany([z, a], options)).toMatchObject(
        [z, a].map((asset) => ({
          ...asset,
          status: 'blocked',
          errorReason: 'mediaReferenceIndexUnavailable',
        })),
      )
      expect((await media.reconcile({}, options)).issues).toEqual([])
      expect(await media.deleteMany([z, a], options)).toMatchObject([
        { ...z, status: 'deleted' },
        { ...a, status: 'deleted' },
      ])
      expect((await list({})).pagination.total.items).toBe(0)
      expect(await media.get(derived, options)).toBeNull()
      for (const { key } of storage.calls.all.filter((call) => call.method === 'put'))
        expect(await storage.adapter.stat(key)).toBeNull()
    }),
  60000,
)

test(
  'failed uploads clean reservations and reconciliation distinguishes missing objects from unavailable storage',
  () =>
    library(async ({ sql, media, options, upload, storage, failures }) => {
      for (const file of [
        new File([], 'empty.png'),
        new File(['broken'], 'fake.png', { type: 'image/png' }),
      ])
        await expect(
          media.upload({ file, data: { title: 'Invalid' } }, options),
        ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(storage.calls.all.filter((call) => call.method === 'put')).toHaveLength(0)
      await expect(
        media.upload({ file: image('invalid.png'), data: { title: null } }, options),
      ).rejects.toThrow(/title/i)
      const original = storage.calls.all.find((call) => call.method === 'put')
      expect((await media.reconcile({}, options)).issues).toMatchObject([{ status: 'staged' }])
      await sql`UPDATE public.media SET created_at=now()-interval '2 hours' WHERE state='staged'`
      expect((await media.reconcile({}, options)).cleaned).toHaveLength(1)
      expect(await storage.adapter.stat(original.key)).toBeNull()
      expect((await media.list({ model: ['asset'], pagination: { total: true } }, options)).pagination.total.items).toBe(0)
      storage.calls.clear()
      const intact = await upload('available.png', 'Available')
      const missing = await upload('gone.png', 'Missing')
      const [first, second] = storage.calls.all.filter((call) => call.method === 'put')
      failures.add(first.key)
      await storage.adapter.delete(second.key)
      const report = await media.reconcile({}, options)
      expect(report.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ ...intact, status: 'storage-unavailable' }),
          expect.objectContaining({ ...missing, status: 'missing' }),
        ]),
      )
      failures.clear()
      expect(await media.get(missing, options)).toBeNull()
      expect(await media.stat(intact, options)).toMatchObject({ size: bytes.length })
      const retry = await media.reconcile({}, options)
      expect(retry.issues.map((issue) => issue.id)).not.toContain(intact.id)
      expect((await media.list({ model: ['asset'], pagination: { total: true } }, options)).pagination.total.items).toBe(2)
    }),
  60000,
)

async function derive(media, asset, options) {
  const { renditionId } = await media.createRendition(
    { ...asset, recipe, body: image('preview.png').stream(), filename: 'preview.png' },
    options,
  )
  return { ...asset, renditionId }
}

test(
  'rendition reads never substitute the original when a provider or object disappears',
  () =>
    library(async ({ sql, media, options, upload, storage, failures }) => {
      const asset = await upload('original.png', 'Original')
      const derived = await derive(media, asset, options)
      const [, preview] = storage.calls.all.filter((c) => c.method === 'put')
      expect(await media.stat(derived, options)).toMatchObject({
        filename: 'preview.png',
        width: 1,
        height: 1,
      })
      expect(await media.stat({ ...asset, renditionId: 'unknown' }, options)).toBeNull()
      await sql`UPDATE public.media_renditions SET storage='retired'`
      expect(await media.stat(derived, options)).toBeNull()
      expect(await media.get(derived, options)).toBeNull()
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: derived.renditionId, status: 'storage-unavailable' }),
      )
      await sql`UPDATE public.media_renditions SET storage=${storage.adapter.id}`
      failures.add(preview.key)
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: derived.renditionId, status: 'storage-unavailable' }),
      )
      failures.clear()
      await storage.adapter.delete(preview.key)
      expect(await media.get(derived, options)).toBeNull()
      expect(await media.stat(derived, options)).toBeNull()
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: derived.renditionId, status: 'missing' }),
      )
      expect(await media.stat(asset, options)).toMatchObject({ filename: 'original.png' })
    }),
  60000,
)

test(
  'failed cleanup preserves a retryable journal while unrelated deletes commit',
  () =>
    library(async ({ sql, media, options, upload, storage, failedDeletes }) => {
      const asset = await upload('original.png', 'Original')
      const derived = await derive(media, asset, options)
      const other = await upload('other.png', 'Other')
      const [original, preview, otherObject] = storage.calls.all.filter((c) => c.method === 'put')
      await expect(media.reconcile({ stagedGraceMs: 999 }, options)).rejects.toThrow(/1000/)
      await media.reconcile({}, options)
      failedDeletes.add(preview.key)
      expect(await media.deleteMany([asset, other], options)).toMatchObject([
        { ...asset, status: 'pending' },
        { ...other, status: 'deleted' },
      ])
      expect(await storage.adapter.stat(original.key)).toBeNull()
      expect(await storage.adapter.stat(otherObject.key)).toBeNull()
      expect(await storage.adapter.stat(preview.key)).not.toBeNull()
      expect(await media.stat(derived, options)).toBeNull()
      const report = await media.reconcile({}, options)
      expect(report.issues).toContainEqual(
        expect.objectContaining({ id: asset.id, status: 'cleanup-failed' }),
      )
      expect(await sql`SELECT state FROM public.media`).toEqual([{ state: 'pending' }])
      expect(await sql`SELECT rendition_id FROM public.media_renditions`).toEqual([
        { rendition_id: derived.renditionId },
      ])
      failedDeletes.clear()
      expect(await media.reconcile({}, options)).toMatchObject({ cleaned: [asset], issues: [] })
      expect(await storage.adapter.stat(preview.key)).toBeNull()
      expect(await sql`SELECT state FROM public.media_renditions`).toEqual([])
      expect(await media.reconcile({}, options)).toMatchObject({ cleaned: [], issues: [] })
    }),
  60000,
)

test(
  'Dashboard and Management agree on catalog identities, rendition delivery, byte ranges and post-delete visibility',
  () =>
    library(async ({ host, credentials, media, options, upload }) => {
      const { origin, fetch } = await session(host, credentials)
      const client = new DashboardClient(origin + '/api/admin', fetch)
      const { id, model } = await upload('press.png', 'Press')
      const base = origin + '/api/admin/management/v1/media'
      expect((await fetch(base + '?models=asset')).status).toBe(400)
      const resource = base + '/' + model + '/' + id
      expect(await client.getAssetMetadata(model, id)).toMatchObject({
        filename: 'press.png',
        width: 1,
        height: 1,
      })
      expect(
        (await client.listAssets(model, { pagination: { page: 1 }, search: 'Press', kind: 'image' })).results,
      ).toMatchObject([{ document: { id } }])
      const query = {
        model: [model],
        kinds: ['image'],
        minBytes: bytes.length,
        maxBytes: bytes.length,
        pagination: { page: 1, limit: 10, total: true },
        sort: 'filename',
      }
      const catalog = await client.mediaCatalog(query)
      expect(catalog).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id, model, filename: 'press.png' }] })
      expect(JSON.stringify(catalog)).not.toContain('objectKey')
      for (const patch of [
        { kinds: ['bogus'] },
        { sort: 'unknown' },
        { model: [''] },
        { pagination: { page: -1 } },
        { pagination: { limit: 101 } },
      ])
        await expect(client.mediaCatalog({ ...query, ...patch })).rejects.toMatchObject({
          status: 400,
        })
      expect((await client.mediaUsage({ model, id }, 1)).docs).toEqual([])
      const preview = await client.createMediaRendition(
        model,
        id,
        recipe,
        image('preview.png'),
        'preview.png',
      )
      expect(await client.listMediaRenditions(model, id)).toMatchObject([
        { renditionId: preview.renditionId },
      ])
      const rendition = '?rendition=' + preview.renditionId
      for (const url of [resource + '/file', client.assetDeliveryURL(model, id)]) {
        const head = await fetch(url + rendition, {
          method: 'HEAD',
          headers: { range: 'bytes=1-3' },
        })
        expect(head.status).toBe(206)
        expect(head.headers.get('content-range')).toBe('bytes 1-3/' + bytes.length)
        expect(head.body).toBeNull()
        const part = await fetch(url + rendition, { headers: { range: 'bytes=-5' } })
        expect(part.status).toBe(206)
        expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(-5))
        const bad = await fetch(url, { headers: { range: 'bytes=9999-' } })
        expect(bad.status).toBe(416)
        expect(bad.headers.get('content-range')).toBe('bytes */' + bytes.length)
      }
      for (const path of ['/file?download=true', '/file?unknown=1'])
        expect((await fetch(resource + path)).status).toBe(400)
      expect(
        (await fetch(resource + '/file?download=1')).headers.get('content-disposition'),
      ).toContain('attachment')
      expect((await fetch(client.assetThumbnailURL(model, id))).status).toBe(200)
      await media.reconcile({}, options)
      expect(await client.deleteAssets([{ model, id }])).toMatchObject([
        { model, id, status: 'deleted' },
      ])
      expect((await fetch(client.assetThumbnailURL(model, id))).status).toBe(404)
      expect((await fetch(resource + '/file' + rendition)).status).toBe(404)
      expect((await client.mediaCatalog(query)).pagination.total.items).toBe(0)
    }),
  60000,
)

function directUploads(run, apiPath = '/api') {
  const secret = crypto.randomUUID() + crypto.randomUUID()
  const transport = {
    id: 'cloudflare',
    endpoint: 'https://uploads.test',
    storage: 'local',
    protocol: 'sanity-assets-v1',
    secret,
    maxSizeBytes: bytes.length,
  }
  return library(async ({ host, credentials, storage, reads }) => {
    const { origin, fetch, api } = await session(host, credentials, apiPath)
    const bootstrap = origin + apiPath + '/admin/bootstrap'
    const signedOut = await (await api.request(bootstrap)).json()
    expect(signedOut.models).toBeUndefined()
    const editor = await (await fetch(bootstrap)).json()
    expect(editor.models.find(model => model.id === 'asset').upload).toMatchObject({ destinations: ['images'], defaultDestination: 'images' })
    const base = origin + apiPath + '/admin/media/upload-intents'
    const post = async (path, data, status = 200) => {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
      const body = await response.json()
      expect(response.status, body.error?.message).toBe(status)
      if (status < 400) expect(response.headers.get('cache-control')).toContain('no-store')
      else expect(body.error.code).toBeTruthy()
      return body
    }
    const input = {
      model: 'asset',
      filename: 'photo.png',
      size: bytes.length,
      contentType: 'image/png',
    }
    async function reserve(destination) {
      const { ticket, id, endpoint } = await post('', { ...input, destination }, 201)
      const claims = await verifySanityUploadTicket(ticket, secret, { audience: endpoint })
      expect(claims.claimEndpoint).toBe(origin + apiPath + '/media/upload-intents/asset/' + id + '/claim')
      const path = '/asset/' + id
      const key = 'image-' + crypto.randomUUID().replaceAll('-', '') + '-1x1-png'
      const receipt = (
        await signSanityUploadReceipt(
          {
            assetId: key,
            audience: endpoint,
            dataset: claims.dataset,
            filename: claims.filename,
            issuedAt: Date.now(),
            mimeType: claims.mimeType,
            nonce: claims.nonce,
            projectId: claims.projectId,
            size: bytes.length,
            version: claims.version,
          },
          secret,
        )
      ).token
      return {
        subject: claims.subject,
        ticket,
        id,
        receipt,
        claim: async (token = ticket) =>
          (
            await api.request(claims.claimEndpoint, {
              method: 'POST',
              headers: { host: new URL(origin).host, authorization: 'Bearer ' + token },
            })
          ).status,
        cancel: (status, token = ticket) => post(path + '/cancel', { ticket: token }, status),
        finish: (status, proof = receipt) =>
          post(path + '/finalize', { ticket, receipt: proof }, status),
        seed: (data = bytes) =>
          storage.adapter.put({
            key,
            contentType: input.contentType,
            filename: input.filename,
            maxBytes: bytes.length,
            body: new Blob([data]).stream(),
          }),
        read: () => host.services.api.findById({ model: 'asset', id }),
        overrideRead: (body) => (body ? reads.set(key, body) : reads.delete(key)),
        remove: () => storage.adapter.delete(key),
      }
    }
    await run({ input, post, reserve, host })
  }, transport)
}

test('direct upload tickets point to the configured API prefix', () =>
  directUploads(async ({ reserve }) => {
    const transfer = await reserve()
    expect(await transfer.claim()).toBe(201)
    await transfer.cancel(200)
  }, '/cms/backend'), 60000)

test(
  'direct uploads bind claims and cancellation to one reservation and never create cancelled assets',
  () =>
    directUploads(async ({ input, post, reserve }) => {
      for (const invalid of [
        { size: 0 },
        { size: bytes.length + 1 },
        { size: 1.5 },
        { contentType: 'text/html' },
        { contentType: 'image' },
        { subject: 'other' },
        { destination: 'private' },
        { destination: 'default' },
        { destination: 'archive' },
      ])
        await post('', { ...input, ...invalid }, 400)
      const a = await reserve('images'),
        b = await reserve()
      expect(await a.claim(b.ticket)).toBe(400)
      await a.cancel(400, b.ticket)
      expect(await a.claim()).toBe(201)
      expect(await a.claim()).toBe(201)
      for (const transfer of [a, b]) {
        expect(await transfer.cancel()).toMatchObject({ cancelled: true })
        expect(await transfer.cancel()).toMatchObject({ cancelled: true })
        expect(await transfer.claim()).toBe(400)
        await transfer.finish(400)
        expect(await transfer.read()).toBeNull()
      }
    }),
  30000,
)

test(
  'finalization checks provider bytes, survives retry and recovers a completed upload without duplicating it',
  () =>
    directUploads(async ({ reserve, host }) => {
      const a = await reserve()
      await a.finish(400)
      expect(await a.claim()).toBe(201)
      await a.finish(400)
      await a.seed(bytes.subarray(1))
      await a.finish(400)
      await a.seed(Buffer.alloc(bytes.length))
      await a.finish(400)
      expect(await a.read()).toBeNull()
      await a.seed()
      await expect(
        host.services.media.completeUploadTransfer({
          model: 'asset',
          id: a.id,
          ticket: a.ticket,
          receipt: a.receipt,
          subject: 'another',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const result = await a.finish()
      expect(result.document).toMatchObject({ id: a.id, title: 'photo.png' })
      expect(await a.cancel()).toMatchObject({ cancelled: false })
      expect(await a.claim()).toBe(201)
      expect((await a.finish()).document).toEqual(result.document)
      expect((await host.services.api.find({ model: 'asset', pagination: { total: true } })).pagination.total.items).toBe(1)
      await a.remove()
      await expect(
        host.services.media.completeUploadTransfer({
          model: 'asset',
          id: a.id,
          ticket: a.ticket,
          receipt: a.receipt,
          subject: a.subject,
        }),
      ).rejects.toMatchObject({ code: 'UPLOAD_FAILED' })
    }),
  30000,
)

test('multipart resumes confirmed provider parts and reconciles lost completion without duplicate assets', async () => {
  const partSize = 8 * 1024 * 1024
  const size = partSize * 2 + 11
  const source = Buffer.concat([bytes, Buffer.alloc(size - bytes.length)])
  const transport = { id: 's3', storage: 'local', protocol: 's3-multipart-v1', maxSizeBytes: 90_000_000 }
  await library(async ({ host, credentials, options, multipartCalls, uploads, sql }) => {
    const { origin, fetch } = await session(host, credentials)
    const base = origin + '/api/admin/media/upload-intents'
    const reserve = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'asset', filename: 'large.png', contentType: 'image/png', size }) })
    const transfer = await reserve.json()
    expect(reserve.status, transfer.error?.message).toBe(201)
    const resume = async () => {
      const response = await fetch(base + '/asset/' + transfer.id + '/resume', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: transfer.ticket }) })
      return { status: response.status, body: await response.json() }
    }
    const sendPart = async partNumber => {
      const start = (partNumber - 1) * partSize
      const body = source.subarray(start, Math.min(source.length, start + partSize))
      return fetch(base + '/asset/' + transfer.id + '/parts/' + partNumber, { method: 'PUT',
        headers: { authorization: 'Bearer ' + transfer.ticket, 'content-type': 'application/octet-stream', 'content-length': String(body.length) }, body })
    }
    expect((await resume()).body).toMatchObject({ partCount: 3, completedParts: [] })
    const firstPart = await sendPart(1)
    expect(firstPart.status, `${await firstPart.clone().text()} ${multipartCalls.uploadPartError ?? ''}`).toBe(200)
    const secondPart = await sendPart(2)
    expect(secondPart.status, await secondPart.clone().text()).toBe(200)
    expect(await host.services.media.get({ model: 'asset', id: transfer.id })).toBeNull()
    await expect(host.services.media.resumeUploadTransfer({ model: 'asset', id: transfer.id,
      ticket: transfer.ticket, subject: options.actor.id, origin: 'https://attacker.example.test' })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(host.services.media.resumeUploadTransfer({ model: 'asset', id: transfer.id,
      ticket: transfer.ticket, subject: 'another-actor', origin })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(host.services.media.uploadTransferPart({ model: 'asset', id: transfer.id, ticket: transfer.ticket,
      subject: 'another-actor', origin, partNumber: 1, size: partSize, body: new Blob([source.subarray(0, partSize)]).stream() }))
      .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(host.services.media.uploadTransferPart({ model: 'asset', id: transfer.id, ticket: transfer.ticket,
      subject: options.actor.id, origin, partNumber: 1, size: partSize - 1, body: new Blob([source.subarray(0, partSize - 1)]).stream() }))
      .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(host.services.media.uploadTransferPart({ model: 'asset', id: transfer.id, ticket: transfer.ticket,
      subject: options.actor.id, origin: 'https://attacker.example.test', partNumber: 1, size: partSize,
      body: new Blob([source.subarray(0, partSize)]).stream() })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect((await resume()).body).toMatchObject({ partCount: 3, completedParts: [1, 2] })
    expect(await sql`SELECT upload_intent->'multipart'->'confirmedParts'->0 ? 'body' AS retained FROM public.media WHERE id=${transfer.id}`).toEqual([{ retained: false }])
    await expect(host.services.media.completeUploadTransfer({ model: 'asset', id: transfer.id, ticket: transfer.ticket,
      subject: options.actor.id, origin })).rejects.toMatchObject({ code: 'INVALID_OPERATION', errorReason: 'mediaUploadCompletionInvalid' })
    expect((await resume()).body).toMatchObject({ partCount: 3, completedParts: [1, 2] })
    expect((await sendPart(3)).status).toBe(200)
    await expect(host.services.media.completeUploadTransfer({ model: 'asset', id: transfer.id, ticket: transfer.ticket,
      subject: options.actor.id, origin: 'https://attacker.example.test' })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(host.services.media.cancelUploadTransfer({ model: 'asset', id: transfer.id, ticket: transfer.ticket,
      subject: options.actor.id, origin: 'https://attacker.example.test' })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    const finish = () => fetch(base + '/asset/' + transfer.id + '/finalize', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: transfer.ticket }) })
    multipartCalls.blockComplete = true
    const firstFinalize = finish()
    await multipartCalls.completeStarted.promise
    expect(await (await finish()).json()).toMatchObject({ error: { code: 'UPLOAD_FAILED' } })
    const finalizeRaceCancel = await fetch(base + '/asset/' + transfer.id + '/cancel', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: transfer.ticket }) })
    expect((await finalizeRaceCancel.json()).cancelled).toBe(false)
    multipartCalls.failAfterComplete = true
    multipartCalls.completeRelease.resolve()
    expect((await firstFinalize).ok).toBe(false)
    // The provider consumed the upload ID. Recover from the object after the previous lease lapses.
    await sql`UPDATE public.media SET upload_intent=jsonb_set(upload_intent, '{finalizingAt}', to_jsonb('2000-01-01T00:00:00Z'::text)) WHERE id=${transfer.id}`
    expect((await finish()).status).toBe(200)
    expect((await finish()).status).toBe(200)
    expect(multipartCalls.complete).toBe(1)
    expect((await resume()).body).toMatchObject({ partCount: 3, finalizing: true })
    expect((await host.services.api.find({ model: 'asset', pagination: { total: true } })).pagination.total.items).toBe(1)
    const stored = await host.services.media.get({ model: 'asset', id: transfer.id })
    expect(Buffer.from(await new Response(stored.body).arrayBuffer()).equals(source)).toBe(true)

    const cancelledResponse = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'asset', filename: 'cancelled.png', contentType: 'image/png', size }) })
    const cancelled = await cancelledResponse.json()
    expect(cancelledResponse.status).toBe(201)
    expect((await fetch(base + '/asset/' + cancelled.id + '/parts/1', { method: 'PUT',
      headers: { authorization: 'Bearer ' + cancelled.ticket, 'content-type': 'application/octet-stream', 'content-length': String(partSize) },
      body: source.subarray(0, partSize) })).status).toBe(200)
    multipartCalls.failAbort = true
    const cancel = await fetch(base + '/asset/' + cancelled.id + '/cancel', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: cancelled.ticket }) })
    expect((await cancel.json()).cancelled).toBe(false)
    expect(await host.services.media.get({ model: 'asset', id: cancelled.id })).toBeNull()
    expect(await sql`SELECT upload_intent->'multipart'->>'cleanupStatus' AS status FROM public.media WHERE id=${cancelled.id}`)
      .toEqual([{ status: 'failed' }])
    expect((await fetch(base + '/asset/' + cancelled.id + '/finalize', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: cancelled.ticket }) })).status).toBe(400)
    const retryCancel = await fetch(base + '/asset/' + cancelled.id + '/cancel', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: cancelled.ticket }) })
    expect((await retryCancel.json()).cancelled).toBe(true)
    expect(multipartCalls.abort).toBe(2)
    expect(await sql`SELECT upload_intent->'multipart'->>'cleanupStatus' AS status FROM public.media WHERE id=${cancelled.id}`)
      .toEqual([])
    expect(uploads.size).toBe(0)

    const racingResponse = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'asset', filename: 'racing.png', contentType: 'image/png', size }) })
    const racing = await racingResponse.json()
    multipartCalls.blockPart = true
    const inFlightPart = host.services.media.uploadTransferPart({ model: 'asset', id: racing.id, ticket: racing.ticket,
      subject: options.actor.id, origin, partNumber: 1, size: partSize, body: new Blob([source.subarray(0, partSize)]).stream() })
    await multipartCalls.partStarted.promise
    let cancelFinished = false
    const racingCancel = host.services.media.cancelUploadTransfer({ model: 'asset', id: racing.id, ticket: racing.ticket,
      subject: options.actor.id, origin }).then(result => { cancelFinished = true; return result })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(cancelFinished).toBe(false)
    multipartCalls.partRelease.resolve()
    await inFlightPart
    expect(await racingCancel).toBe(true)
    expect(uploads.size).toBe(0)
    expect(await host.services.media.get({ model: 'asset', id: racing.id })).toBeNull()

    const expiredResponse = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'asset', filename: 'expired.png', contentType: 'image/png', size }) })
    const expired = await expiredResponse.json()
    await sql`UPDATE public.media SET upload_intent=jsonb_set(upload_intent, '{expiresAt}', to_jsonb('2000-01-01T00:00:00.000Z'::text)) WHERE id=${expired.id}`
    expect((await fetch(base + '/asset/' + expired.id + '/resume', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: expired.ticket }) })).status).toBe(400)
    expect(multipartCalls.abort).toBe(4)
    expect(uploads.size).toBe(0)

    const sweptResponse = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'asset', filename: 'swept.png', contentType: 'image/png', size }) })
    const swept = await sweptResponse.json()
    await sql`UPDATE public.media SET upload_intent=jsonb_set(upload_intent, '{expiresAt}', to_jsonb('2000-01-01T00:00:00.000Z'::text)) WHERE id=${swept.id}`
    multipartCalls.failAbort = true
    const failedCleanup = await host.app.media.reconcile({ stagedGraceMs: 1000 }, options)
    expect(failedCleanup.issues).toContainEqual(expect.objectContaining({ model: 'asset', id: swept.id, status: 'cleanup-failed' }))
    expect(await sql`SELECT upload_intent->'multipart'->>'cleanupStatus' AS status FROM public.media WHERE id=${swept.id}`)
      .toEqual([{ status: 'failed' }])
    const retriedCleanup = await host.app.media.reconcile({ stagedGraceMs: 1000 }, options)
    expect(retriedCleanup.cleaned).toContainEqual({ model: 'asset', id: swept.id })
    expect(await sql`SELECT id FROM public.media WHERE id=${swept.id}`).toEqual([])
    expect(uploads.size).toBe(0)
  }, transport, [], undefined, true, true)
}, 120000)

test(
  'Management raw uploads enforce kind constraints and conditional metadata updates preserve the file',
  () =>
    library(async ({ host, credentials, storage, media, options }) => {
      const { origin, fetch } = await session(host, credentials)
      const base = origin + '/api/admin/management/v1/media/asset/'
      const upload = (query) =>
        fetch(base + 'upload?' + query, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: bytes,
        })
      for (const query of ['kind=image', 'filename=a.png&kind=bad', 'filename=a.png&kinds=video']) {
        const res = await upload(query)
        expect(res.status, await res.text()).toBe(400)
      }
      expect(storage.calls.all.filter((c) => c.method === 'put')).toHaveLength(0)
      const res = await upload('filename=original.png&kind=image')
      const created = await res.json()
      expect(res.status, JSON.stringify(created.error)).toBe(201)
      expect(created.file).toMatchObject({ filename: 'original.png', width: 1, height: 1 })
      const url = base + created.id
      const read = async () =>
        (
          await (
            await fetch(origin + '/api/admin/management/v1/models/asset/documents/' + created.id)
          ).json()
        ).document
      const original = await read()
      const write = (expectedUpdatedAt, title) =>
        fetch(url + '/metadata', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedUpdatedAt, data: { title } }),
        })
      const updated = await write(original.updatedAt, 'First')
      expect(updated.status, await updated.clone().text()).toBe(200)
      const saved = await updated.json()
      expect((await write(original.updatedAt, 'Stale')).status).toBe(409)
      expect((await write('bad', 'Invalid')).status).toBe(400)
      expect(await read()).toMatchObject({ updatedAt: saved.updatedAt, title: 'First' })
      expect(Buffer.from(await (await fetch(url + '/file')).arrayBuffer())).toEqual(bytes)
      const remove = () =>
        fetch(url, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
      const blocked = await remove()
      expect(blocked.status).toBe(409)
      expect(await read()).toMatchObject({ title: 'First' })
      expect(await blocked.json()).toMatchObject({ error: { code: 'RELATIONSHIP_CONFLICT' } })
      await media.reconcile({}, options)
      expect((await remove()).status).toBe(200)
      expect((await fetch(url + '/metadata')).status).toBe(404)
      expect(await read()).toBeUndefined()
    }),
  30000,
)

test(
  'upload verification releases the source reader on success, rejection and interrupted reads',
  () =>
    library(async ({ host, sql }) => {
      const send = (body) =>
        host.services.media.upload({
          model: 'asset',
          body,
          filename: 'source.png',
          data: { title: 'Original' },
        })
      const valid = image('valid.png').stream()
      const saved = await send(valid)
      expect(saved.file.size).toBe(bytes.length)
      expect.soft(valid.locked).toBe(false)
      let cancelled = 0
      const invalid = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(256 * 1024))
        },
        cancel() {
          cancelled++
        },
      })
      await expect(send(invalid)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(cancelled).toBe(1)
      expect.soft(invalid.locked).toBe(false)
      for (const size of [32, 256 * 1024]) {
        const interrupted = interruptedImage(size)
        await expect(send(interrupted)).rejects.toThrow('upstream disconnected')
        expect.soft(interrupted.locked).toBe(false)
      }
      expect(await sql`SELECT id FROM public.media WHERE state='ready'`).toEqual([
        { id: saved.document.id },
      ])
    }),
  60000,
)

test(
  'invalid renditions remain invisible and cleanup retries after storage recovers',
  () =>
    library(async ({ media, options, upload, sql, storage, failedDeletes }) => {
      const asset = await upload('original.png', 'Original')
      const render = (body) =>
        media.createRendition({ ...asset, recipe, body, filename: 'preview.png' }, options)
      for (const [data, errorReason] of [
        [new Uint8Array(), 'emptyUpload'],
        [Buffer.from('GIF89a'), 'mediaFormatInvalid'],
        [bytes.subarray(0, 8), 'mediaFormatInvalid'],
      ]) {
        const body = new Blob([data]).stream()
        await expect(render(body)).rejects.toMatchObject({ code: 'INVALID_OPERATION', errorReason })
        expect.soft(body.locked).toBe(false)
      }
      expect(await media.renditions(asset, options)).toEqual([])
      const staged =
        await sql`SELECT rendition_id,object_key FROM public.media_renditions WHERE state='staged'`
      expect(staged).toHaveLength(3)
      const [, preview] = storage.calls.all.filter((c) => c.method === 'put')
      const stale = staged.find((r) => r.object_key === preview.key)
      expect(stale).toBeDefined()
      await sql`UPDATE public.media_renditions SET created_at=now()-interval '2 hours'`
      failedDeletes.add(preview.key)
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: stale.rendition_id, status: 'cleanup-failed' }),
      )
      expect(await sql`SELECT rendition_id FROM public.media_renditions`).toEqual([
        { rendition_id: stale.rendition_id },
      ])
      failedDeletes.clear()
      expect((await media.reconcile({}, options)).issues).toEqual([])
      expect(await storage.adapter.stat(preview.key)).toBeNull()
      expect(await sql`SELECT state FROM public.media_renditions`).toEqual([])
      expect(await media.stat(asset, options)).toMatchObject({ size: bytes.length })
      const valid = await derive(media, asset, options)
      expect(await media.renditions(asset, options)).toMatchObject([valid])
    }),
  60000,
)

test(
  'finalization cancels an oversized provider stream and keeps a valid receipt retryable',
  () =>
    directUploads(async ({ reserve }) => {
      const transfer = await reserve()
      expect(await transfer.claim()).toBe(201)
      await transfer.seed()
      let cancelled = false
      const oversized = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(256 * 1024))
        },
        cancel() {
          cancelled = true
        },
      })
      transfer.overrideRead(oversized)
      await transfer.finish(400)
      expect(cancelled).toBe(true)
      expect(oversized.locked).toBe(false)
      expect(await transfer.read()).toBeNull()
      transfer.overrideRead()
      const finished = await transfer.finish()
      expect(finished.document.id).toBe(transfer.id)
    }),
  60000,
)

test('dry runs inventory duplicate originals and stale objects without changing the journal, index or storage', () =>
  library(async ({ sql, media, options, upload, storage, listing }) => {
    const first = await upload('one.png', 'One')
    const second = await upload('two.png', 'Two')
    const missing = await upload('missing.png', 'Missing')
    const keys = storage.calls.all.filter(call => call.method === 'put').map(call => call.key)
    await storage.adapter.delete(keys[2])
    for (const filename of ['expired.png', 'live.png']) {
      await expect(media.upload({ file: image(filename), data: { title: null } }, options)).rejects.toThrow(/title/i)
    }
    await sql`UPDATE public.media SET created_at=now()-interval '2 hours'
      WHERE id=(SELECT id FROM public.media WHERE state='staged' ORDER BY created_at LIMIT 1)`
    listing.keys = [...storage.calls.all.filter(call => call.method === 'put').map(call => call.key), 'orphan', 'orphan']
    const snapshot = () => sql`SELECT id, xmin::text AS version FROM public.media
      UNION ALL SELECT id, xmin::text FROM public.media_index_state ORDER BY id`
    const before = await snapshot()
    storage.calls.clear()
    const inspect = () => media.reconcile({ dryRun: true, compareBytes: true }, options)
    const report = await inspect()
    expect(await inspect()).toEqual(report)
    expect(report.indexed).toBe(0)
    expect(report.cleaned).toEqual([])
    expect(report.duplicates).toHaveLength(1)
    expect(report.duplicates[0]).toHaveLength(2)
    expect(report.duplicates[0]).toEqual(expect.arrayContaining([first, second].map(item => ({ ...item, storage: 'local' }))))
    expect(report.issues).toHaveLength(3)
    expect(report.issues).toEqual(expect.arrayContaining([
      { ...missing, storage: 'local', status: 'missing' },
      { id: 'orphan', storage: 'local', status: 'orphan' },
      expect.objectContaining({ status: 'cleanup-candidate' }),
    ]))
    expect(await snapshot()).toEqual(before)
    expect(storage.calls.all.every(call => ['stat', 'get'].includes(call.method))).toBe(true)
    await expect(media.reconcile({ dryRun: 'true' }, options)).rejects.toThrow(/boolean/)
    await expect(media.reconcile({ dryRun: true })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  }), 60_000)

test('dry run reports incomplete inventory when the adapter cannot list keys', () =>
  library(async ({ media, options }) => {
    expect((await media.reconcile({ dryRun: true }, options)).issues).toEqual([
      { storage: 'local', id: 'local', status: 'listing-unavailable' },
    ])
  }, undefined, [], undefined, false), 60_000)

test(
  'reconciliation distinguishes known objects from duplicate orphans and repairs recovered metadata',
  () =>
    library(async ({ media, options, upload, storage, sql, listing }) => {
      const asset = await upload('original.png', 'Original')
      const rendition = await derive(media, asset, options)
      const [original, preview] = storage.calls.all.filter((c) => c.method === 'put')
      const orphan = 'untracked.png'
      await storage.adapter.put({
        key: orphan,
        body: image(orphan).stream(),
        filename: orphan,
        contentType: 'image/png',
        maxBytes: bytes.length,
      })
      listing.keys = [original.key, orphan, preview.key, orphan]
      listing.failed = true
      const report = await media.reconcile({}, options)
      expect(report.issues).toEqual([
        { storage: 'local', id: orphan, status: 'orphan' },
        { storage: 'local', id: 'local', status: 'storage-unavailable' },
      ])
      expect(report.cleaned).toEqual([])
      expect(await storage.adapter.stat(orphan)).not.toBeNull()
      expect(listing.scans).toBe(1)
      listing.failed = false
      await storage.adapter.delete(original.key)
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ ...asset, status: 'missing' }),
      )
      expect(await sql`SELECT file FROM public.media WHERE id=${asset.id}`).toEqual([
        { file: null },
      ])
      await storage.adapter.put({
        ...original,
        body: image('restored.png').stream(),
        filename: 'restored.png',
      })
      const recovered = await media.reconcile({}, options)
      expect(recovered.issues).toEqual([{ storage: 'local', id: orphan, status: 'orphan' }])
      expect((await media.list({ model: ['asset'] }, options)).results).toMatchObject([
        { ...asset, filename: 'restored.png' },
      ])
      expect(await media.stat(rendition, options)).toMatchObject({ filename: 'preview.png' })
      expect(await media.reconcile({}, options)).toEqual(recovered)
    }),
  60000,
)

test('asset usage redacts restricted paths and counts only authorized owners before pagination', () => {
  const gallery = Model({
    name: 'gallery',
    localization: 'none',
    access: { read: { title: { eq: 'Visible' } } },
    schema: {
      title: text({ required: false }),
      cover: mediaField({ required: false }),
      copy: mediaField({ required: false }),
      info: group({ required: false, fields: { internal: mediaField({ required: false, trackChanges: false }) } }),
    },
  })
  const localized = Model({
    name: 'localizedGallery',
    localization: 'field',
    access: { read: { title: { eq: 'Visible' } } },
    schema: { title: text({ required: false, localized: true }), cover: mediaField({ required: false, localized: true }) },
  })
  return library(
    async ({ host, media, options, upload }) => {
      const asset = await upload('asset.png', 'Asset')
      const cover = { model: asset.model, assetId: asset.id }
      const create = (title) =>
        host.services.api.create({
          model: 'gallery',
          data: { title, cover, copy: cover, info: { internal: cover } },
        })
      const visible = await create('Visible')
      await create('Private')
      await host.services.api.create({
        model: 'localizedGallery',
        locale: 'en',
        data: { title: 'Visible', cover },
      })
      const all = await media.usage(asset, options)
      expect(all.total).toBe(5)
      expect(JSON.stringify(all.docs)).not.toContain('internal')
      const read = (page) => host.services.media.usage({ ...asset, page, limit: 1 })
      const first = await read(1),
        second = await read(2)
      for (const page of [first, second])
        expect(page).toMatchObject({
          total: 2,
          working: 2,
          documents: 1,
        })
      expect([first.docs[0].path, second.docs[0].path]).toEqual(['copy', 'cover'])
      expect([first.docs[0].id, second.docs[0].id]).toEqual([visible.id, visible.id])
      expect(new Set([first.docs[0].occurrenceId, second.docs[0].occurrenceId]).size).toBe(2)
      expect((await read(3)).docs).toEqual([])
      expect(await media.deleteMany([asset], options)).toMatchObject([
        { status: 'blocked', reason: 'assetReferenced' },
      ])
      expect(await media.stat(asset, options)).not.toBeNull()
    },
    undefined,
    [gallery, localized],
  )
}, 60000)

test('a sole hidden reference blocks retirement without disclosing the owner or field', () => {
  const gallery = Model({
    name: 'gallery',
    localization: 'none',
    access: { read: { title: { eq: 'Visible' } } },
    schema: { title: text({ required: false }), privateCover: mediaField({ required: false }) },
  })
  return library(async ({ host, media, options, upload }) => {
    const asset = await upload('private-cover.png', 'Cover')
    const owner = await host.services.api.create({
      model: 'gallery',
      data: { title: 'Private', privateCover: { model: asset.model, assetId: asset.id } },
    })
    expect(await media.usage(asset, options)).toMatchObject({
      total: 1, docs: [{ id: owner.id, path: 'privateCover' }],
    })
    expect((await media.reconcile({}, options)).issues).toEqual([])
    const restricted = host.services.media
    expect(await restricted.usage(asset)).toMatchObject({
      ready: true, total: 0, documents: 0, working: 0, docs: [],
    })
    const retirement = await restricted.previewRetirement({ ...asset, context: {
      actor: { type: 'integration', id: 'retirement-review-fixture' },
      authorization: { roles: [], superAdmin: false, permissions: ['media:delete'], models: ['asset'], locales: '*' },
    } })
    expect(retirement).toMatchObject({ status: 'incomplete', evidence: { referenceIndex: 'complete' } })
    expect(retirement.evidence.retainedSources).toBe('incomplete')
    expect(JSON.stringify(retirement)).not.toContain(owner.id)
    expect(JSON.stringify(retirement)).not.toContain('privateCover')
    await expect(host.services.api.delete({ ...asset, expectedVersion: 1 })).rejects.toMatchObject({
      message: '[RELATIONSHIP_CONFLICT] Asset is still referenced.', errorReason: 'mediaDeleteReferences',
    })
    const result = await restricted.deleteMany([asset])
    expect(result).toEqual([{
      ...asset, status: 'blocked', reason: 'assetReferenced',
      errorCode: 'RELATIONSHIP_CONFLICT', errorReason: 'mediaDeleteReferences',
    }])
    expect(await media.stat(asset, options)).not.toBeNull()
  }, undefined, [gallery])
}, 60000)

test('localized asset usage preserves the same occurrence independently in each stored locale', () => {
  const localized = Model({
    name: 'localizedUsageStory',
    localization: 'field',
    schema: {
      title: text({ required: true, localized: true }),
      cover: mediaField({ required: true, localized: true }),
    },
  })
  return library(async ({ host, media, options, upload }) => {
    const asset = await upload('shared-localized.png', 'Shared')
    const cover = { model: asset.model, assetId: asset.id }
    const english = await host.services.api.create({
      model: 'localizedUsageStory',
      locale: 'en',
      data: { title: 'English story', cover },
    })
    await host.services.api.createLocale({
      model: 'localizedUsageStory',
      id: english.id,
      expectedVersion: english.version,
      locale: 'pl',
      data: { title: 'Polska historia', cover },
    })

    const usage = await media.usage(asset, options)
    expect(usage).toMatchObject({ total: 2, documents: 1, working: 2, published: 0, historical: 0 })
    expect(usage.docs.toSorted((a, b) => a.locale.localeCompare(b.locale))).toMatchObject([
      { id: english.id, locale: 'en', scope: 'working', path: 'cover', title: 'English story' },
      { id: english.id, locale: 'pl', scope: 'working', path: 'cover', title: 'Polska historia' },
    ])
    expect(new Set(usage.docs.map(reference => reference.recordId)).size).toBe(2)
    expect(new Set(usage.docs.map(reference => reference.occurrenceId)).size).toBe(2)
  }, undefined, [localized])
}, 60000)

test('hand-authored usage ledger reconciles nested occurrences, locale totals and retirement protection', () => {
  const declaration = Model({
    name: 'ledgerStory',
    localization: 'field',
    content: { public: true },
    schema: {
      title: text({ required: true, localized: true }),
      cover: mediaField({ required: false, localized: true, to: 'asset', content: { public: true, media: ['id', 'framing'] } }),
      body: richText({ required: false, localized: true, editor: { features: ['media'] }, content: { public: true } }),
    },
  })
  const story = { ...declaration, fields: [...declaration.fields,
    { name: 'relatedAsset', type: 'relationship', relationTo: 'asset', weak: true, localized: false },
  ] }
  const privateStory = Model({
    name: 'ledgerPrivateStory',
    localization: 'none',
    access: { read: { title: { eq: 'Visible' } } },
    schema: { title: text({ required: false }), cover: mediaField({ required: false }) },
  })
  const delivered = []
  const url = 'https://images.example.test/ledger.png'
  return library(async ({ host, media, options, upload, sql }) => {
    const asset = await upload('ledger.png', 'Ledger asset')
    await media.reconcile({}, options)
    expect((await media.usage(asset, options)).retirement).toBe('unused')
    const use = { model: asset.model, assetId: asset.id, framing: { focalPoint: { x: 0.25, y: 0.75 } } }
    const inline = { ...use, framing: { focalPoint: { x: 0.75, y: 0.25 } } }
    const body = {
      type: 'doc',
      content: [
        { type: 'mediaImage', attrs: { id: 'hero-image', usage: use } },
        { type: 'mediaImage', attrs: { id: 'inline-image', usage: inline } },
      ],
    }
    const english = await host.services.api.create({
      model: 'ledgerStory', locale: 'en', data: { title: 'Ledger', relatedAsset: asset.id, cover: use, body },
    })
    await host.services.api.createLocale({
      model: 'ledgerStory', id: english.id, expectedVersion: english.version, locale: 'pl',
      data: { title: 'Rejestr', cover: use, body },
    })
    await host.services.api.create({
      model: 'ledgerPrivateStory', data: { title: 'Hidden', cover: use },
    })

    const compiled = host.services.schema.models.find(model => model.id === 'ledgerStory')
    const uploads = new Set(['asset'])
    const values = { cover: use, body, relatedAsset: asset.id }
    const weakReferences = await sql`SELECT target_model, target_id, weak FROM public.content_reference_index
      WHERE source_model='ledgerStory' AND source_id=${english.id} AND path='relatedAsset'`
    expect(weakReferences).toContainEqual({ target_model: 'asset', target_id: asset.id, weak: true })
    const extracted = extractMediaReferences(compiled, values, uploads)
    const sourceLedger = [
      { model: asset.model, assetId: asset.id, path: 'cover', kind: 'visual' },
      { model: asset.model, assetId: asset.id, path: 'body{hero-image}', kind: 'image' },
      { model: asset.model, assetId: asset.id, path: 'body{inline-image}', kind: 'image' },
    ]
    expect(extracted.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual(
      sourceLedger.toSorted((a, b) => a.path.localeCompare(b.path)),
    )

    const usage = await media.usage(asset, options)
    expect(usage).toMatchObject({ total: 7, documents: 2, working: 7, published: 0, historical: 0, retirement: 'blocked' })
    expect(usage.docs.filter(ref => ref.model === 'ledgerStory')).toHaveLength(6)
    expect(usage.docs.filter(ref => ref.model === 'ledgerPrivateStory')).toHaveLength(1)
    expect(new Set(usage.docs.filter(ref => ref.model === 'ledgerStory').map(ref => ref.occurrenceId)).size).toBe(6)
    expect(usage.docs.filter(ref => ref.model === 'ledgerStory').map(({ locale, path }) => `${locale}:${path}`).toSorted())
      .toEqual(['en:body{hero-image}', 'en:body{inline-image}', 'en:cover',
        'pl:body{hero-image}', 'pl:body{inline-image}', 'pl:cover'])
    const restricted = await host.services.media.usage(asset)
    expect(restricted).toMatchObject({ total: 6, documents: 1, working: 6, published: 0, historical: 0, retirement: 'blocked' })
    expect(restricted.docs.filter(ref => ref.model === 'ledgerStory')).toHaveLength(6)
    expect(JSON.stringify(restricted.docs)).not.toContain('ledgerPrivateStory')

    const hiddenOnly = await upload('hidden-only.png', 'Hidden only')
    await host.services.api.create({ model: 'ledgerPrivateStory', data: { title: 'Hidden', cover: {
      model: hiddenOnly.model, assetId: hiddenOnly.id,
    } } })
    const noVisibleUses = await host.services.media.usage(hiddenOnly)
    expect(noVisibleUses).toMatchObject({ total: 0, working: 0, docs: [], retirement: 'incomplete' })
    expect(JSON.stringify(noVisibleUses)).not.toContain('ledgerPrivateStory')

    for (const [view, read] of [
      [usage, query => media.usage(query, options)],
      [restricted, query => host.services.media.usage(query)],
    ]) {
      const occurrences = []
      for (let page = 1; page <= view.total; page++) {
        const slice = await read({ ...asset, page, limit:1 })
        expect(slice).toMatchObject({ total:view.total, documents:view.documents })
        expect(slice.docs).toHaveLength(1)
        occurrences.push(slice.docs[0].occurrenceId)
      }
      expect(occurrences).toEqual(view.docs.map(row => row.occurrenceId))
      expect(new Set(occurrences).size).toBe(view.total)
    }

    const scopedUsage = (locales, permissions) => host.services.media.usage({ ...asset, page:1, limit:1, context:{
      actor:{ type:'integration', id:'usage-fixture' },
      authorization:{ roles:[], superAdmin:false, permissions, locales },
    } })
    const polish = await scopedUsage(['pl'], ['content:draft'])
    expect(polish).toMatchObject({ total:3, documents:1, docs:[{ locale:'pl' }] })
    expect(await scopedUsage([], ['content:draft'])).toMatchObject({ total:0, docs:[] })
    expect(await scopedUsage(['pl'], [])).toMatchObject({ total:0, docs:[] })
    const storyKey = { model: 'ledgerStory', id: english.id, locale: 'en' }
    const current = await host.services.api.findById(storyKey)
    const reordered = await host.services.api.update({
      ...storyKey, expectedVersion: current.version, data: { body: { ...body, content: body.content.toReversed() } },
    })
    expect(reordered.body.content.map(node => node.attrs.id)).toEqual(['inline-image', 'hero-image'])
    const pages = async total => {
      const rows = []
      for (let page = 1; page <= 4; page++) {
        const result = await host.services.media.usage({ ...asset, page, limit: 2 })
        expect(result).toMatchObject({ total, documents: 1, working: total })
        expect(result.docs).toHaveLength(Math.max(0, Math.min(2, total - rows.length)))
        rows.push(...result.docs)
      }
      return rows.map(({ locale, path, occurrenceId }) => [locale, path, occurrenceId])
    }
    const identities = restricted.docs.map(({ locale, path, occurrenceId }) => [locale, path, occurrenceId])
    expect(await pages(6)).toEqual(identities)
    await host.services.api.update({
      ...storyKey, expectedVersion: reordered.version, data: { body: { ...body, content: [body.content[1]] } },
    })
    expect(await pages(5)).toEqual(identities.filter(([locale, path]) => locale !== 'en' || path !== 'body{hero-image}'))

    for (const locale of ['en', 'pl']) {
      const beforeDelivery = delivered.length
      const result = await host.services.content.query({
        operation: 'findById', model: storyKey.model, id: storyKey.id, locale,
        select: { cover: true, body: true },
      })
      expect(result.cover).toEqual({ id: asset.id, framing: use.framing })
      expect(result.body.content.map(node => node.attrs.asset)).toMatchObject(
        (locale === 'en' ? [inline] : [use, inline]).map(({ framing }) => ({ id: asset.id, url, framing })),
      )
      expect(delivered.slice(beforeDelivery)).toEqual([asset.id])
    }
    expect(await media.deleteMany([asset], options)).toMatchObject([{ status: 'blocked', reason: 'assetReferenced' }])
    expect(await media.stat(asset, options)).not.toBeNull()

    const weakAsset = await upload('legacy-only.png', 'Only a legacy use')
    const legacy = await host.services.api.create({
      model: 'ledgerStory', locale: 'en', data: { title: 'Legacy', relatedAsset: weakAsset.id },
    })
    await media.reconcile({}, options)
    expect(await media.usage(weakAsset, options)).toMatchObject({ ready: true, total: 0, docs: [] })
    expect(await media.deleteMany([asset], options)).toMatchObject([{ status: 'blocked', reason: 'assetReferenced' }])
    expect(await media.delete(weakAsset, options)).toBe(true)
    expect(await media.stat(weakAsset, options)).toBeNull()
    expect(await host.services.api.findById({ model: 'ledgerStory', id: legacy.id, locale: 'en' }))
      .toMatchObject({ relatedAsset: weakAsset.id })
  }, undefined, [story, privateStory], {
    publicMediaCollections: ['asset'],
    publicMediaUrl: resource => { delivered.push(resource.id); return url },
  })
}, 60000)

test('public delivery requires a ready asset and approved URL without exposing storage or unrelated usage properties', () => {
  const model = 'catalogs'
  const cover = mediaField({
    to: 'asset',
    content: { public: true, media: ['id', 'url', 'width', 'height', 'alt'] },
  })
  const catalog = Model({
    name: model,
    localization: 'none',
    content: { public: true },
    schema: {
      cover,
      thumbnail: mediaField({ required: false, to: 'asset', content: { public: true, media: ['alt'] } }),
    },
  })
  const publicUrl = 'https://images.example.test/photo.png?w=120'
  let url = publicUrl
  const resolved = []
  return library(
    async ({ host, upload, sql }) => {
      const asset = await upload('photo.png', 'Private asset record')
      const { api, content } = host.services
      const usage = { model: 'asset', assetId: asset.id, alt: 'Portrait', caption: 'Not exposed' }
      const { id } = await api.create({
        model,
        data: { cover: usage, thumbnail: { ...usage, alt: 'Small' } },
      })
      const beforeQuery = resolved.length
      const query = (select = { cover: true, thumbnail: true }) =>
        content.query({ operation: 'findById', model, id, select })
      expect(await query()).toEqual({
        cover: { id: asset.id, url: publicUrl, width: 1, height: 1, alt: 'Portrait' },
        thumbnail: { alt: 'Small' },
      })
      expect(resolved.slice(beforeQuery)).toEqual([asset.id])
      expect(await query({ cover: { url: true } })).toEqual({ cover: { url: publicUrl } })
      await expect(query({ cover: { filename: true } })).rejects.toThrow()
      await expect(
        content.query({ operation: 'findById', ...asset, select: { title: true } }),
      ).rejects.toThrow()
      expect(await content.resolvePublicMedia(asset)).toEqual({
        id: asset.id,
        url: publicUrl,
        filename: 'photo.png',
        mimeType: 'image/png',
        width: 1,
        height: 1,
        size: bytes.length,
        duration: null,
      })
      for (url of [
        undefined,
        'https://images.example.test/photo.png?token=private',
        'https://images.example.test/photo.png#w',
        'https://images.example.test/photo.png?w=1&w=2',
      ]) {
        expect(await query()).toEqual({ cover: null, thumbnail: null })
        expect(await content.resolvePublicMedia(asset)).toBeNull()
      }
      url = publicUrl
      const calls = resolved.length
      await sql`UPDATE public.media SET state='staged' WHERE id=${asset.id}`
      expect(await query()).toEqual({ cover: null, thumbnail: null })
      expect(await content.resolvePublicMedia(asset)).toBeNull()
      expect(resolved).toHaveLength(calls)
      await sql`UPDATE public.media SET state='ready' WHERE id=${asset.id}`
      expect(await query({ cover: { alt: true } })).toEqual({ cover: { alt: 'Portrait' } })
    },
    undefined,
    [catalog],
    {
      publicMediaCollections: ['asset'],
      publicMediaUrl: (resource) => {
        resolved.push(resource.id)
        return url
      },
    },
  )
}, 60000)

test('Management pages media and redacted references consistently with the authenticated Dashboard', () => {
  const gallery = Model({
    name: 'gallery',
    localization: 'none',
    schema: { title: text({ required: false }), photo: mediaField({ required: false }), internal: mediaField({ required: false, trackChanges: false }) },
  })
  return library(
    async ({ host, credentials, upload, media, options, storage, sql }) => {
      const { origin, fetch } = await session(host, credentials)
      const client = new DashboardClient(origin + '/api/admin', fetch)
      const base = origin + '/api/admin/management/v1/media'
      const second = await upload('b.png', 'Second')
      const first = await upload('a.png', 'First')
      const photo = { model: first.model, assetId: first.id }
      const owner = await host.services.api.create({
        model: 'gallery',
        data: { title: 'Owner', photo, internal: photo },
      })
      const usage = base + '/asset/' + first.id + '/usage'
      const read = async (url) => {
        const response = await fetch(url)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        return response.json()
      }
      for (const [page, asset] of [
        [1, first],
        [2, second],
      ]) {
        const catalog = await read(base + '?sort=filename&model=asset&pagination=' + JSON.stringify({ limit: 1, page, total: true }))
        expect(catalog).toMatchObject({ contractVersion: 1, result: { pagination: { total: { items: 2 } }, results: [asset] } })
        expect(catalog.result).toEqual(
          await client.mediaCatalog({ model: ['asset'], sort: 'filename', pagination: { limit: 1, page, total: true } }),
        )
      }
      const result = await read(usage + '?limit=1&page=1')
      expect(result).toMatchObject({
        contractVersion: 1,
        usage: { total: 1, documents: 1, docs: [{ id: owner.id, path: 'photo' }] },
      })
      expect(JSON.stringify(result)).not.toContain('internal')
      expect((await read(usage + '?limit=1&page=2')).usage.docs).toEqual([])

      const readState = () => sql`SELECT
        (SELECT count(*) FROM public.media_reference WHERE asset_model='asset' AND asset_id=${first.id}) AS references,
        (SELECT count(*) FROM public.content_outbox_event) AS outbox,
        (SELECT count(*) FROM public.media_index_state WHERE id='references') AS media_index`
      const beforeInitialReview = await readState()
      const writesBeforeInitialReview = storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete').length
      const incompleteReview = await client.mediaRetirement(first)
      expect(incompleteReview).toMatchObject({ status: 'incomplete', evidence: { referenceIndex: 'incomplete' } })
      expect(await readState()).toEqual(beforeInitialReview)
      expect(storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toHaveLength(writesBeforeInitialReview)
      await media.reconcile({}, options)
      const review = await client.mediaRetirement(first)
      expect(review).toMatchObject({ model: 'asset', id: first.id, scope: 'media.permanent-delete',
        evidence: { assetVersion: 'verified', currentSource: 'verified', referenceIndex: 'complete' }, impactToken: expect.stringMatching(/^[a-f0-9]{64}$/) })
      expect(review.status).toBe('blocked')
      const beforeRevalidation = await readState()
      const writesBefore = storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete').length
      const staleIndexReview = await client.revalidateMediaRetirement({ model: incompleteReview.model, id: incompleteReview.id,
        scope: incompleteReview.scope, expectedVersion: incompleteReview.expectedVersion,
        ...(incompleteReview.expectedSourceVersion ? { expectedSourceVersion: incompleteReview.expectedSourceVersion } : {}),
        impactToken: incompleteReview.impactToken })
      expect(staleIndexReview).toMatchObject({ unchanged: false, current: { status: 'blocked' } })
      expect(await readState()).toEqual(beforeRevalidation)
      expect(storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toHaveLength(writesBefore)
      const revalidated = await client.revalidateMediaRetirement({ model: review.model, id: review.id, scope: review.scope,
        expectedVersion: review.expectedVersion, ...(review.expectedSourceVersion ? { expectedSourceVersion: review.expectedSourceVersion } : {}), impactToken: review.impactToken })
      expect(revalidated).toMatchObject({ unchanged: true, current: { impactToken: review.impactToken } })
      const blockedConfirmation = await client.confirmMediaRetirement({ model: review.model, id: review.id, scope: review.scope,
        expectedVersion: review.expectedVersion, ...(review.expectedSourceVersion ? { expectedSourceVersion: review.expectedSourceVersion } : {}),
        impactToken: review.impactToken, confirm: true })
      expect(blockedConfirmation).toMatchObject({ confirmed: false, reason: 'blocked', current: { status: 'blocked' } })
      expect(await readState()).toEqual(beforeRevalidation)
      expect(storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toHaveLength(writesBefore)
      const permissions = { roles: ['media-reviewer'], permissions: ['media:delete'], superAdmin: false, models: ['asset'], locales: '*' }
      const permissionReview = await host.services.media.previewRetirement({ ...first,
        context: { actor: options.actor, authorization: permissions } })
      const changedPermissions = await host.services.media.revalidateRetirement({ model: first.model, id: first.id,
        scope: permissionReview.scope, expectedVersion: permissionReview.expectedVersion,
        ...(permissionReview.expectedSourceVersion ? { expectedSourceVersion: permissionReview.expectedSourceVersion } : {}),
        impactToken: permissionReview.impactToken,
        context: { actor: options.actor, authorization: { ...permissions, permissions: ['media:read'] } } })
      expect(changedPermissions.unchanged).toBe(false)
      await host.services.api.create({ model: 'gallery', data: { title: 'Second owner', photo } })
      const beforeChangedRevalidation = await readState()
      const changed = await client.revalidateMediaRetirement({ model: review.model, id: review.id, scope: review.scope,
        expectedVersion: review.expectedVersion, ...(review.expectedSourceVersion ? { expectedSourceVersion: review.expectedSourceVersion } : {}), impactToken: review.impactToken })
      expect(changed.unchanged).toBe(false)
      expect(await readState()).toEqual(beforeChangedRevalidation)
      expect(storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toHaveLength(writesBefore)
      await sql`INSERT INTO public.media_reference (asset_model, asset_id, owner_model, owner_id, scope, record_id, locale, path)
        SELECT 'asset', ${first.id}, 'gallery', ${owner.id}, 'working', ${owner.id}, '', 'photo[' || idx || ']'
        FROM generate_series(1,1001) idx`
      const beforeBoundedReview = await readState()
      const bounded = await client.mediaRetirement(first)
      expect(bounded).toMatchObject({ status: 'blocked', evidence: { referenceIndex: 'incomplete' } })
      expect(await readState()).toEqual(beforeBoundedReview)
      await sql`DELETE FROM public.media_reference WHERE asset_model='asset' AND asset_id=${first.id} AND path LIKE 'photo[%'`
      const sourceReplacement = await media.replace({ ...first, expectedSourceVersion: review.expectedSourceVersion,
        file: new File([Buffer.concat([bytes, Buffer.from('new reviewed source')])], 'a-next.png', { type: 'image/png' }) }, options)
      expect(sourceReplacement.sourceVersion).not.toBe(review.expectedSourceVersion)
      const staleSourceReview = await client.revalidateMediaRetirement({ model: review.model, id: review.id, scope: review.scope,
        expectedVersion: review.expectedVersion, ...(review.expectedSourceVersion ? { expectedSourceVersion: review.expectedSourceVersion } : {}), impactToken: review.impactToken })
      expect(staleSourceReview.unchanged).toBe(false)
      expect(staleSourceReview.current.expectedSourceVersion).toBe(sourceReplacement.sourceVersion)
      const unreferencedReview = await client.mediaRetirement(second)
      expect(unreferencedReview.status).toBe('unused')
      const unusedConfirmation = await client.confirmMediaRetirement({ model: unreferencedReview.model, id: unreferencedReview.id,
        scope: unreferencedReview.scope, expectedVersion: unreferencedReview.expectedVersion,
        ...(unreferencedReview.expectedSourceVersion ? { expectedSourceVersion: unreferencedReview.expectedSourceVersion } : {}),
        impactToken: unreferencedReview.impactToken, confirm: true })
      expect(unusedConfirmation).toMatchObject({ confirmed: true, current: { status: 'unused' } })
      await sql`UPDATE public.media SET storage='missing-provider' WHERE model='asset' AND id=${second.id}`
      const unknownProviderReview = await client.mediaRetirement(second)
      expect(unknownProviderReview).toMatchObject({ status: 'incomplete', evidence: { currentSource: 'incomplete' } })
      const incompleteConfirmation = await client.confirmMediaRetirement({ model: unknownProviderReview.model, id: unknownProviderReview.id,
        scope: unknownProviderReview.scope, expectedVersion: unknownProviderReview.expectedVersion,
        ...(unknownProviderReview.expectedSourceVersion ? { expectedSourceVersion: unknownProviderReview.expectedSourceVersion } : {}),
        impactToken: unknownProviderReview.impactToken, confirm: true })
      expect(incompleteConfirmation).toMatchObject({ confirmed: false, reason: 'incomplete' })
      const missingKey = storage.calls.all.find(call => call.method === 'put' && call.filename === 'b.png')?.key
      expect(missingKey).toBeTruthy()
      await sql`UPDATE public.media SET storage=${storage.adapter.id} WHERE model='asset' AND id=${second.id}`
      await storage.adapter.delete(missingKey)
      const writesAfterMissingSource = storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete').length
      const missingSourceReview = await client.mediaRetirement(second)
      expect(missingSourceReview).toMatchObject({ status: 'incomplete', evidence: { currentSource: 'incomplete' } })
      const missingSourceRevalidation = await client.revalidateMediaRetirement({ model: unreferencedReview.model, id: unreferencedReview.id,
        scope: unreferencedReview.scope, expectedVersion: unreferencedReview.expectedVersion,
        ...(unreferencedReview.expectedSourceVersion ? { expectedSourceVersion: unreferencedReview.expectedSourceVersion } : {}),
        impactToken: unreferencedReview.impactToken })
      expect(missingSourceRevalidation.unchanged).toBe(false)
      expect(storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toHaveLength(writesAfterMissingSource)
      for (const url of [
        usage + '?page=1&page=2',
        usage + '?limit=51',
        usage + '?sort=title',
        base + '?minBytes=2&maxBytes=1',
        base + '?kinds=image&kinds=video',
      ]) {
        expect((await fetch(url)).status, url).toBe(400)
      }
      expect((await read(base + '/asset/' + second.id + '/usage')).usage.total).toBe(0)
    },
    undefined,
    [gallery],
  )
}, 30000)

test(
  'Dashboard upload constraints reject incompatible files before storing a usable asset',
  () =>
    library(async ({ host, credentials, storage, sql }) => {
      const { origin, fetch } = await session(host, credentials)
      const client = new DashboardClient(origin + '/api/admin', fetch)
      const url = origin + '/api/admin/models/asset/assets'
      for (const query of [
        'filename=a.png&kind=bad',
        'filename=a.png&kind=image&kinds=video',
        'filename=a.png&kinds=image&kinds=audio',
        'kind=image',
      ]) {
        expect(
          (await fetch(url + '?' + query, { method: 'POST', body: bytes })).status,
          query,
        ).toBe(400)
      }
      expect((await fetch(url + '?filename=empty.png', { method: 'POST' })).status).toBe(400)
      expect(await sql`SELECT state FROM public.media`).toEqual([])
      expect(storage.calls.all.filter((call) => call.method === 'put')).toHaveLength(0)
      const { document } = await client.uploadAsset('asset', image('image + 1.png'), 'image', [
        'image',
        'video',
      ])
      expect(await client.getAssetMetadata('asset', document.id)).toMatchObject({
        filename: 'image + 1.png',
        size: bytes.length,
      })
      expect((await host.services.api.find({ model: 'asset' })).results).toMatchObject([
        { id: document.id, title: 'image + 1.png' },
      ])
      expect(await sql`SELECT state FROM public.media`).toEqual([{ state: 'ready' }])
    }),
  30000,
)

test(
  'thumbnail generation releases failed readers and retries without caching failures',
  () =>
    library(async ({ host, credentials, upload, storage, reads, media, options }) => {
      const { origin, fetch } = await session(host, credentials)
      const asset = await upload('original.png', 'Original')
      const afterInspection = storage.calls.all.length
      const url = origin + '/api/admin/models/asset/assets/' + asset.id + '/thumbnail'
      const { key } = storage.calls.all.find((call) => call.method === 'put')
      const empty = new Blob([]).stream()
      reads.set(key, empty)
      expect((await fetch(url)).status).toBe(400)
      expect(empty.locked).toBe(false)
      const failed = new ReadableStream({
        start(controller) {
          controller.error(new Error('storage interrupted'))
        },
      })
      reads.set(key, failed)
      expect((await fetch(url)).status).toBe(500)
      expect(failed.locked).toBe(false)
      reads.delete(key)
      const [first, second] = await Promise.all([fetch(url), fetch(url)])
      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      const thumbnail = Buffer.from(await first.arrayBuffer())
      expect(thumbnail.readUInt32BE(16)).toBe(64)
      expect(thumbnail.readUInt32BE(20)).toBe(64)
      expect(Buffer.from(await second.arrayBuffer())).toEqual(thumbnail)
      expect(first.headers.get('cache-control')).toContain('no-store')
      expect(storage.calls.all.slice(afterInspection).filter((call) => call.method === 'get')).toHaveLength(3)
      expect(await media.stat(asset, options)).toMatchObject({ size: bytes.length })
    }),
  30000,
)

test(
  'storage without key enumeration still detects missing originals and rebuilds deletion safety',
  () =>
    library(
      async ({ media, options, upload, storage, listing }) => {
        const missing = await upload('missing.png', 'Missing')
        const intact = await upload('intact.png', 'Intact')
        const [first, second] = storage.calls.all.filter((call) => call.method === 'put')
        await storage.adapter.delete(first.key)
        const report = await media.reconcile({}, options)
        expect(report.issues).toMatchObject([{ ...missing, status: 'missing' }])
        expect(listing.scans).toBe(0)
        expect(await media.stat(missing, options)).toBeNull()
        expect(await media.stat(intact, options)).toMatchObject({ filename: 'intact.png' })
        expect(await media.deleteMany([intact], options)).toMatchObject([
          { ...intact, status: 'deleted' },
        ])
        expect(await storage.adapter.stat(second.key)).toBeNull()
      },
      undefined,
      [],
      undefined,
      false,
    ),
  30000,
)

test('revision restore rejects missing storage bytes even when the media journal remains ready', () => {
  const model = 'story'
  const story = Model({ name: model, localization: 'field', lifecycle: { drafts: true, revisions: true },
    schema: { cover: mediaField({ required: true, localized: true }) } })
  return library(async ({ host, upload, storage }) => {
    const api = host.services.api
    const original = await upload('original.png', 'Original')
    const { key } = storage.calls.all.find(call => call.method === 'put')
    const created = await api.create({ model, locale: 'en', data: { cover: { model: original.model, assetId: original.id } } })
    const target = { model, id: created.id, locale: 'en' }
    const [revision] = (await api.findRevisions(target)).results
    const input = { ...target, revisionId: revision.id, expectedVersion: created.version }
    const { impactToken } = await api.previewRevisionRestore(input)
    expect(impactToken).toBeTruthy()
    await storage.adapter.delete(key)
    const issues = [{ field: 'cover', code: 'MEDIA_UNAVAILABLE' }]
    expect((await api.previewRevisionRestore(input)).issues).toMatchObject(issues)
    await expect(api.restoreRevision({ ...input, impactToken })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT', issues })
    expect((await api.findRevisions(target)).results).toHaveLength(1)
  }, undefined, [story])
}, 60000)

test('withdrawal retains rich content and media identifiers independently of newer draft links', () => {
  const story = Model({
    name: 'story',
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    schema: { cover: mediaField({ required: false, localized: false }), body: richText({ required: false, localized: true }) },
  })
  return library(async ({ host, upload, media, options, sql }) => {
    const api = host.services.api
    const original = await upload('original.png', 'Original')
    const replacement = await upload('replacement.png', 'Replacement')
    const referenceState = asset => api.transaction((_tx, db) => db.media.referenceState(asset))
    expect(await referenceState(original)).toBe('unavailable')
    await media.reconcile({}, options)
    expect(await referenceState(original)).toBe('unused')
    const cover = asset => ({ model: asset.model, assetId: asset.id })
    const body = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Story', marks: [{ type: 'bold' }] }] },
    ] }
    const created = await api.create({ model: 'story', locale: 'en', data: { cover: cover(original), body } })
    const key = { model: 'story', id: created.id, locale: 'en' }
    await api.publish({ ...key, expectedVersion: 1 })
    await api.update({ ...key, expectedVersion: 2, data: { cover: cover(replacement) } })
    expect((await api.findById({ ...key, stage: 'published' })).cover).toMatchObject(cover(original))
    expect(await referenceState(original)).toBe('active')
    const publishRevision = (await api.findRevisions(key)).results.find(row => row.operation === 'publish')
    const campaignEntry = [{ model: key.model, documentId: key.id, operation: 'publish', locales: ['en'],
      includeShared: true, revisionIds: [publishRevision.id], expectedVersion: 3 }]
    const campaigns = await sql`INSERT INTO public.cms_content_release (id, name, created_by, status, scheduled_at, time_zone, entries)
      SELECT gen_random_uuid(), label, ${options.actor.id}, 'scheduled', now() + interval '1 day', 'UTC', ${JSON.stringify(campaignEntry)}::jsonb
      FROM (VALUES ('A'), ('B')) AS campaign(label) RETURNING id, name`
    // Independently seed each representation around the real published story
    // and its retained revisions. Only the fixture changes the reference index.
    const extraUses = [
      ['published', 'pl', 'cover'],
      ['working', 'en', 'illustration'],
      ['working', '', 'blocks[shared].image'],
      ['working', 'pl', 'clip.poster'],
    ]
    for (const [scope, locale, path] of extraUses) {
      await sql`INSERT INTO public.media_reference (asset_model, asset_id, owner_model, owner_id, scope, record_id, locale, path)
        VALUES (${original.model}, ${original.id}, 'story', ${created.id}, ${scope}, ${created.id}, ${locale}, ${path})`
    }
    const ledger = [...extraUses]
    while (ledger.length) {
      const current = await media.usage(original, options)
      expect(current).toMatchObject({
        published: 1 + ledger.filter(([scope]) => scope === 'published').length,
        working: ledger.filter(([scope]) => scope === 'working').length,
        posters: ledger.filter(([, , path]) => path.endsWith('.poster')).length,
        pinned: 1, retirement: 'blocked',
      })
      expect((await media.previewRetirement(original, options)).status).toBe('blocked')
      const [scope, locale, path] = ledger.shift()
      await sql`DELETE FROM public.media_reference WHERE asset_id=${original.id} AND owner_id=${created.id}
        AND scope=${scope} AND locale=${locale} AND path=${path}`
    }
    const checkLive = async pinned => {
      const usage = await media.usage(original, options)
      expect(usage).toMatchObject({ working: 0, published: 1, pinned, retirement: 'blocked' })
      expect((await media.previewRetirement(original, options)).status).toBe('blocked')
    }
    await checkLive(1)
    for (const name of ['A', 'B']) {
      const campaign = campaigns.find(item => item.name === name)
      await sql`UPDATE public.cms_content_release SET status='completed' WHERE id=${campaign.id}`
      await checkLive(name === 'A' ? 1 : 0)
    }
    await api.unpublish({ ...key, expectedVersion: 3 })
    expect((await api.findById({ ...key, stage: 'draft' })).cover).toMatchObject(cover(replacement))
    const revisions = (await api.findRevisions(key)).results
    const withdrawn = revisions.find(row => row.operation === 'unpublish')
    const detail = await api.findRevision({ ...key, revisionId: withdrawn.id })
    expect(detail.snapshot).toMatchObject({ cover: cover(original), body: created.body })
    expect(detail.snapshot.cover).not.toHaveProperty('title')
    const retained = await media.usage(original, options)
    expect(await referenceState(original)).toBe('historical')
    expect(await referenceState(replacement)).toBe('active')
    expect(retained).toMatchObject({ historical: 3, total: 3, documents: 1, retirement: 'history-only' })
    expect((await media.previewRetirement(original, options)).status).toBe('history-only')
    expect(retained.docs).toHaveLength(3)
    const v1 = (await media.inspect(original, options)).sourceVersion
    expect(retained.docs.map(row => row.sourceVersion)).toEqual([v1,v1,v1])
    const selected = revisions.find(row => row.operation === 'publish')
    await sql`UPDATE public.media_reference SET owner_model='disabledOwner'
      WHERE asset_id=${original.id} AND record_id=${selected.id}`
    const disabled = await media.usage(original, options)
    expect(disabled).toMatchObject({ retirement: 'incomplete', historical: 2, total: 2 })
    expect(JSON.stringify(disabled)).not.toContain('disabledOwner')
    expect((await media.previewRetirement(original, options)).status).toBe('incomplete')
    await sql`UPDATE public.media_reference SET owner_model='story'
      WHERE asset_id=${original.id} AND record_id=${selected.id}`
    const entries = [{ model:key.model, documentId:key.id, operation:'publish', locales:['en'],
      includeShared:true, revisionIds:[selected.id], expectedVersion:4 }]
    const release = async owner => sql`INSERT INTO public.cms_content_release (id, name, created_by, status, entries)
      VALUES (gen_random_uuid(), 'Review', ${owner}, 'draft', ${JSON.stringify(entries)}::jsonb)`
    await release('another-editor')
    expect((await media.usage(original, options)).pinned).toBe(0)
    expect((await media.usage(original, options)).retirement).toBe('incomplete')
    expect(await referenceState(original)).toBe('active')
    await release(options.actor.id)
    await release(options.actor.id)
    const pinned = await media.usage(original, options)
    expect(pinned).toMatchObject({ pinned:1, total:3, historical:3, retirement:'blocked' })
    expect((await media.previewRetirement(original, options)).status).toBe('blocked')
    expect(pinned.docs.filter(row => row.pinned).map(row => row.recordId)).toEqual([selected.id])
    await sql`UPDATE public.cms_content_release SET status='cancelled' WHERE created_by=${options.actor.id}`
    expect((await media.usage(original, options)).pinned).toBe(0)
    expect((await media.usage(original, options)).retirement).toBe('incomplete')
    expect((await media.previewRetirement(original, options)).status).toBe('incomplete')
    for (const status of ['failed', 'conflict', 'executing', 'scheduled', 'completed']) {
      await sql`UPDATE public.cms_content_release SET status=${status}, scheduled_at=now() + interval '1 day', time_zone='UTC' WHERE created_by='another-editor'`
      const impact = await media.previewRetirement(original, options)
      expect(impact.status).toBe(status === 'completed' ? 'history-only' : 'incomplete')
      expect((await media.usage(original, options)).pinned).toBe(0)
    }
    await media.replace({ ...original, expectedSourceVersion:v1,
      file:new File([Buffer.concat([bytes, Buffer.from('new source')])], 'next.png', { type:'image/png' }) }, options)
    await media.reconcile({}, options)
    const after = await media.usage(original, options)
    expect(after.docs.map(row => row.sourceVersion)).toEqual([v1,v1,v1])
    expect((await media.previewRetirement(original, options)).status).toBe('history-only')
    await sql`UPDATE public.media_reference SET source_version=${'f'.repeat(64)}
      WHERE asset_id=${original.id} AND record_id=${selected.id}`
    expect((await media.previewRetirement(original, options)).status).toBe('incomplete')
    await sql`UPDATE public.media_reference SET source_version=${v1}
      WHERE asset_id=${original.id} AND record_id=${selected.id}`
    const prior = await media.get({ ...original, sourceVersion:after.docs[0].sourceVersion }, options)
    expect(Buffer.from(await new Response(prior.body).arrayBuffer())).toEqual(bytes)
    for (const operation of ['create', 'publish', 'unpublish']) {
      const revision = revisions.find(row => row.operation === operation)
      expect(retained.docs).toContainEqual(expect.objectContaining({
        id: created.id, recordId: revision.id, locale: 'en', scope: 'revision', path: 'cover',
      }))
    }
    expect(await media.deleteMany([original], options)).toMatchObject([
      { status: 'blocked', reason: 'assetReferenced' },
    ])
    expect(await media.deleteMany([replacement], options)).toMatchObject([
      { status: 'blocked', reason: 'assetReferenced' },
    ])
  }, undefined, [story])
}, 60000)

test('named uploads reject private and ambiguous targets and read by persisted storage ID', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const images = fakeStorage('image-store')
    const documents = fakeStorage('document-store')
    const transfer = fakeStorage('transfer-store')
    const asset = destinations => Model({
      name: 'asset', localization: 'none', upload: { destinations, mimeTypes: ['image/png'] },
      schema: { title: text({ required: true }) },
    })
    // The test owns the backing stores across host shutdown. Both providers use the same object key.
    const client = ({ adapter }) => {
      const { close, ...store } = adapter
      return { ...store, put: input => adapter.put({ ...input, key: 'shared-key' }) }
    }
    const publicStore = fakeStorage('public-images')
    const exposed = { ...publicStore.adapter, capabilities: { ...publicStore.adapter.capabilities, publiclyReadable: true } }
    const stores = { images: client(images), documents: client(documents), private: transfer.adapter, exposed }
    const models = [asset(['images', 'documents', 'exposed'])]
    for (const purpose of ['private', 'unknown']) {
      expect(() => compileAppSchema({ models: [asset([purpose])], providers: { storage: stores } })).toThrow('non-private')
    }
    for (const storage of [
      { private: transfer.adapter, media: transfer.adapter },
      { private: transfer.adapter, default: transfer.adapter },
      { private: { ...transfer.adapter, id: 'local' } },
    ]) {
      expect(() => compileAppSchema({ models: [asset(undefined)], providers: { storage } })).toThrow('private transfer storage')
    }
    const schema = compilePostgresSchema(compileAppSchema({ models, providers: { storage: stores } }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const auth = { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() }
    const open = (storage, registered = models) => createAppHost({
      models: registered, authentication: auth, database: { url, migrations: playgroundMigrations }, providers: { storage },
    }, { production: false })
    const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
    const first = await open(stores)
    let id
    try {
      await first.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const options = { actor: await login(first, credentials.email, credentials.password) }
      const upload = destination => first.app.media.upload({ file: image('a.png'), destination, data: { title: 'A' } }, options)
      const forbidden = image('blocked.png')
      forbidden.stream = () => { throw new Error('Rejected uploads must not open the stream') }
      await expect(first.app.media.upload({ file: forbidden, destination: 'unknown' }, options)).rejects.toThrow('allowed upload destination')
      await expect(first.app.media.upload({ file: forbidden, destination: 'exposed' }, options)).rejects.toThrow('allowed upload destination')
      const pdf = new File([bytes], 'private.pdf', { type: 'application/pdf' })
      pdf.stream = forbidden.stream
      await expect(first.app.media.upload({ file: pdf, destination: 'images' }, options)).rejects.toThrow('declared file type')
      await expect(upload('private')).rejects.toThrow('allowed upload destination')
      await expect(upload(undefined)).rejects.toThrow('allowed upload destination')
      expect([images, documents, transfer, publicStore].flatMap(store => store.calls.all.filter(call => call.method === 'put'))).toEqual([])
      id = (await upload('images')).document.id
    } finally { await first.close() }
    const second = await open({ ...stores, media: stores.documents })
    try {
      const options = { actor: await login(second, credentials.email, credentials.password) }
      const other = Buffer.concat([bytes, Buffer.from('second')])
      const uploaded = await second.app.media.upload({ file: new File([other], 'b.png', { type: 'image/png' }), data: { title: 'B' } }, options)
      const current = await second.app.media.get({ model: 'asset', id: uploaded.document.id }, options)
      expect(Buffer.from(await new Response(current.body).arrayBuffer())).toEqual(other)
      expect(documents.calls.all.filter(call => call.method === 'put')).toHaveLength(1)
      const file = await second.app.media.get({ model: 'asset', id }, options)
      expect(Buffer.from(await new Response(file.body).arrayBuffer())).toEqual(bytes)
      expect(images.calls.all.some(call => call.method === 'get')).toBe(true)
    } finally { await second.close() }
    const disabled = await open({ media: stores.documents }, [asset([])])
    try {
      const options = { actor: await login(disabled, credentials.email, credentials.password) }
      const before = documents.calls.all.length
      expect(await disabled.app.media.get({ model: 'asset', id }, options)).toBeNull()
      await disabled.app.media.deleteMany([{ model: 'asset', id }], options)
      await expect(disabled.app.media.upload({ file: image('disabled.png') }, options)).rejects.toThrow('allowed upload destination')
      expect(documents.calls.all.slice(before).filter(call => ['get', 'delete', 'put'].includes(call.method))).toEqual([])
    } finally { await disabled.close() }
  })
}, 30000)

test('asset retirement waits for an incoming reference and rechecks it after commit', () => {
  const story = Model({
    name: 'story',
    localization: 'none',
    schema: { cover: mediaField({ required: false }) },
  })
  return library(async ({ host, media, options, upload, sql }) => {
    const asset = await upload('incoming.png', 'Incoming')
    const inserted = Promise.withResolvers()
    const commit = Promise.withResolvers()
    const writing = host.services.api.transaction(async api => {
      const row = await api.create({
        model: 'story',
        data: { cover: { model: asset.model, assetId: asset.id } },
      })
      inserted.resolve()
      await commit.promise
      return row
    })
    await Promise.race([inserted.promise, writing])
    const retirement = media.deleteMany([asset], options)
    let blocked = false
    try {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const waiting = await sql`SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`
        if (waiting.length) {
          blocked = true
          break
        }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    } finally { commit.resolve() }
    const [owner, result] = await Promise.all([writing, retirement])
    expect(result).toMatchObject([{ status: 'blocked', reason: 'assetReferenced' }])
    expect(blocked).toBe(true)
    expect((await media.usage(asset, options)).docs).toMatchObject([{ id: owner.id, path: 'cover' }])
    expect(await media.stat(asset, options)).not.toBeNull()
  }, undefined, [story])
}, 60000)

test('incomplete media usage projection still protects an active strong reference from retirement', () => {
  const story = Model({
    name: 'story',
    localization: 'none',
    schema: { cover: mediaField({ required: false }) },
  })
  return library(async ({ host, media, options, upload, sql }) => {
    const asset = await upload('indexed-reference.png', 'Indexed reference')
    const owner = await host.services.api.create({
      model: 'story',
      data: { cover: { model: asset.model, assetId: asset.id } },
    })
    const raw = await sql`SELECT owner_model, owner_id, asset_model, asset_id, path
      FROM public.media_reference WHERE asset_model=${asset.model} AND asset_id=${asset.id}`
    expect(raw).toMatchObject([{ owner_model: 'story', owner_id: owner.id, path: 'cover' }])

    await sql`DELETE FROM public.media_index_state WHERE id='references'`
    const usage = await media.usage(asset, options)
    expect(usage).toMatchObject({ ready: false, total: 1, documents: 1 })
    expect((await media.previewRetirement(asset, options)).status).toBe('incomplete')
    expect(usage.docs).toMatchObject([{ model: 'story', id: owner.id, path: 'cover', scope: 'working' }])
    expect(await media.deleteMany([asset], options)).toMatchObject([
      { status: 'blocked', reason: 'assetReferenced', errorReason: 'mediaReferenceIndexUnavailable' },
    ])
    expect(await media.stat(asset, options)).not.toBeNull()
  }, undefined, [story])
}, 60000)

test('replacing source bytes preserves published and draft framing without editing their owner', () => {
  const story = Model({
    name: 'story',
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    schema: { cover: mediaField({ required: false, localized: true, to: 'asset' }) },
  })
  return library(async ({ host, upload, media, options }) => {
    const api = host.services.api
    const asset = await upload('original.png', 'Original')
    const published = { model: asset.model, assetId: asset.id, alt: 'Portrait', caption: 'Print', framing: { aspectRatio: 1 } }
    const draft = { ...published, alt: 'Landscape', caption: 'Web', framing: { aspectRatio: 16 / 9 } }
    const created = await api.create({ model: 'story', locale: 'en', data: { cover: published } })
    const key = { model: 'story', id: created.id, locale: 'en' }
    await api.publish({ ...key, expectedVersion: 1 })
    const updated = await api.update({ ...key, expectedVersion: 2, data: { cover: draft } })
    const revisions = async () => (await api.findRevisions(key)).results.map(row => row.id)
    const before = await revisions()
    const expectedSourceVersion = (await media.inspect(asset, options)).sourceVersion
    const replaced = await media.replace({
      ...asset, expectedSourceVersion,
      file: new File([bytes, 'replacement'], 'replacement.png', { type: 'image/png' }),
    }, options)
    expect(replaced.sourceVersion).not.toBe(expectedSourceVersion)
    expect((await api.findById({ ...key, stage: 'published' })).cover).toMatchObject(published)
    expect(await api.findById({ ...key, stage: 'draft' })).toMatchObject({ version: updated.version, cover: draft })
    expect(await revisions()).toEqual(before)
  }, undefined, [story])
})

test('an interrupted replacement leaves the original readable and a retry preserves the referring document', () => {
  const story = Model({
    name: 'story',
    localization: 'none',
    schema: { cover: mediaField({ required: false }) },
  })
  return library(async ({ host, media, options, upload }) => {
    const asset = await upload('original.png', 'Original')
    const cover = { model: asset.model, assetId: asset.id, alt: 'Portrait', caption: 'Author' }
    const owner = await host.services.api.create({ model: 'story', data: { cover } })
    const readOwner = () => host.services.api.findById({ model: 'story', id: owner.id })
    const before = await readOwner()
    expect(before.cover).toMatchObject(cover)
    const expectedSourceVersion = (await media.inspect(asset, options)).sourceVersion
    const replace = file => media.replace({ ...asset, expectedSourceVersion, file }, options)
    const read = async target => Buffer.from(await new Response((await media.get(target, options)).body).arrayBuffer())

    const interrupted = interruptedImage(256 * 1024)
    const file = image('interrupted.png')
    file.stream = () => interrupted
    await expect(replace(file)).rejects.toThrow('upstream disconnected')
    expect(interrupted.locked).toBe(false)
    expect((await media.inspect(asset, options)).sourceVersion).toBe(expectedSourceVersion)
    expect(await read(asset)).toEqual(bytes)
    expect(await readOwner()).toEqual(before)

    const next = Buffer.concat([bytes, Buffer.from('retry')])
    await replace(new File([next], 'retry.png', { type: 'image/png' }))
    expect(await read(asset)).toEqual(next)
    expect(await read({ ...asset, sourceVersion: expectedSourceVersion })).toEqual(bytes)
    expect(await readOwner()).toEqual(before)
    expect(await media.usage(asset, options)).toMatchObject({
      total: 1, docs: [{ id: owner.id, path: 'cover' }],
    })
  }, undefined, [story])
}, 60000)

test('asset replacement retains prior bytes, hides stale renditions, and protects shared archived keys on deletion', () =>
  library(async ({ media, options, upload, storage, listing, sql, failedDeletes }) => {
    const asset = await upload('original.png', 'Original')
    const oldSourceVersion = (await media.inspect(asset, options)).sourceVersion
    const oldRendition = await derive(media, asset, options)
    const [derivative] = await sql`SELECT object_key FROM public.media_renditions
      WHERE model=${asset.model} AND asset_id=${asset.id} AND rendition_id=${oldRendition.renditionId}`
    const nextBytes = Buffer.concat([bytes, Buffer.from('replacement')])

    const replaced = await media.replace({
      ...asset,
      file: new File([nextBytes], 'replacement.png', { type: 'image/png' }),
      expectedSourceVersion: oldSourceVersion,
    }, options)

    expect(replaced.file.filename).toBe('replacement.png')
    expect(replaced.sourceVersion).not.toBe(oldSourceVersion)
    expect((await media.list({ model: 'asset' }, options)).results.map(item => item.id)).toEqual([asset.id])
    expect(await media.renditions(asset, options)).toEqual([])
    expect(await media.get(oldRendition, options)).toBeNull()
    expect(Buffer.from(await new Response((await media.get(asset, options)).body).arrayBuffer())).toEqual(nextBytes)
    expect(Buffer.from(await new Response((await media.get({ ...asset, sourceVersion: oldSourceVersion }, options)).body).arrayBuffer())).toEqual(bytes)

    const archived = (await sql`SELECT storage, object_key FROM public.media_source_versions WHERE model=${asset.model} AND asset_id=${asset.id}`)[0]
    listing.keys = storage.calls.all.filter(call => call.method === 'put').map(call => call.key)
    const writesBeforeInventory = storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete').length
    const report = await media.reconcile({ dryRun: true }, options)
    expect(report.issues.filter(issue => issue.status === 'orphan')).toEqual([])
    expect(report.retainedSources).toEqual(expect.arrayContaining([{
      model: asset.model, id: asset.id, storage: archived.storage, objectKey: archived.object_key,
      version: oldSourceVersion, status: 'verified',
    }]))
    expect(report.derivatives).toEqual(expect.arrayContaining([expect.objectContaining({
      model: asset.model, id: asset.id, renditionId: oldRendition.renditionId, state: 'pending', status: 'pending',
    })]))
    expect(storage.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toHaveLength(writesBeforeInventory)
    failedDeletes.add(derivative.object_key)
    expect((await media.reconcile({}, options)).issues).toContainEqual(
      expect.objectContaining({ id: oldRendition.renditionId, status: 'cleanup-failed' }),
    )
    expect(await media.get(oldRendition, options)).toBeNull()
    failedDeletes.clear()
    await media.reconcile({}, options)
    expect(await storage.adapter.stat(derivative.object_key)).toBeNull()
    expect(await sql`SELECT rendition_id FROM public.media_renditions WHERE rendition_id=${oldRendition.renditionId}`).toEqual([])
    const other = await upload('other.png', 'Other')
    await sql`UPDATE public.media SET storage=${archived.storage}, object_key=${archived.object_key} WHERE model=${other.model} AND id=${other.id}`
    expect((await media.previewRetirement(asset, options)).evidence.retainedSources).toBe('incomplete')
    expect(await media.delete(asset, options)).toBe(true)
    expect(await storage.adapter.stat(archived.object_key)).not.toBeNull()
    expect(Buffer.from(await new Response((await media.get(other, options)).body).arrayBuffer())).toEqual(bytes)

  }), 60000)

test('archive survives reopening without breaking existing uses or allowing new attachments', () => {
  const story = Model({ name:'archiveStory', localization:'none',
    schema:{ title:text({ required:true }), photo:mediaField({ required:false }) } })
  return library(async ({ host, openHost, credentials, media, upload, options }) => {
    const asset = await upload('saved.png', 'Saved')
    const photo = { model:asset.model, assetId:asset.id }
    const model = 'archiveStory'
    const create = () => host.services.api.create({ model, data:{ title:'Story', photo } })
    const existing = await create()
    const original = await media.inspect(asset, options)
    await media.setArchived({ ...asset, archived:true }, options)
    expect((await media.list({ model:['asset'] }, options)).results).toEqual([])
    expect((await media.listVisual({ model:'asset' }, options)).results).toEqual([])
    expect((await media.inspect(asset, options)).sourceVersion).toBe(original.sourceVersion)
    await expect(create()).rejects.toMatchObject({ code:'RELATIONSHIP_CONFLICT' })
    await host.services.api.update({ model, id:existing.id, expectedVersion:existing.version, data:{ title:'Edited' } })
    expect(await media.usage(asset, options)).toMatchObject({ documents:1, working:1 })
    const reopened = await openHost()
    try {
      const session = { actor:await login(reopened, credentials.email, credentials.password) }
      expect((await reopened.app.media.list({ model:['asset'] }, session)).results).toEqual([])
      await expect(reopened.app.media.setArchived({ ...asset, archived:false })).rejects.toThrow()
      await reopened.app.media.setArchived({ ...asset, archived:false }, session)
    } finally { await reopened.close() }
    expect((await media.listVisual({ model:'asset' }, options)).results[0].document.id).toBe(asset.id)
    await create()
    expect(await media.usage(asset, options)).toMatchObject({ documents:2, working:2 })
  }, undefined, [story])
}, 60000)

test('asset replacement uses source-version compare-and-swap and rejects invalid or unauthorized writes', () =>
  library(async ({ media, options, upload, storage }) => {
    const asset = await upload('original.png', 'Original')
    const expectedSourceVersion = (await media.inspect(asset, options)).sourceVersion
    const write = suffix => media.replace({
      ...asset,
      file: new File([Buffer.concat([bytes, Buffer.from(suffix)])], `${suffix}.png`, { type: 'image/png' }),
      expectedSourceVersion,
    }, options)
    const concurrent = await Promise.allSettled([write('first'), write('second')])
    expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(concurrent.filter(result => result.status === 'rejected')).toHaveLength(1)
    expect(concurrent.find(result => result.status === 'rejected').reason).toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect(storage.calls.all.filter(call => call.method === 'put')).toHaveLength(3)
    const winner = concurrent.find(result => result.status === 'fulfilled').value
    expect(winner.file.filename).toMatch(/^(first|second)\.png$/)
    expect(winner.sourceVersion).not.toBe(expectedSourceVersion)
    const current = await media.get(asset, options)
    const currentBytes = Buffer.from(await new Response(current.body).arrayBuffer())
    expect(currentBytes.equals(Buffer.concat([bytes, Buffer.from('first')])) ||
      currentBytes.equals(Buffer.concat([bytes, Buffer.from('second')]))).toBe(true)

    await expect(media.replace({
      ...asset,
      file: new File([Buffer.from('not an image')], 'invalid.png', { type: 'image/png' }),
      expectedSourceVersion: winner.sourceVersion,
    }, options)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(media.replace({
      ...asset,
      file: image('unauthorized.png'),
      expectedSourceVersion: winner.sourceVersion,
    })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect((await media.inspect(asset, options)).sourceVersion).toBe(winner.sourceVersion)
    expect(Buffer.from(await new Response((await media.get(asset, options)).body).arrayBuffer())).toEqual(currentBytes)
  }), 60000)

test('failed replacement promotion rolls back metadata and reconciliation retries staged object cleanup', () =>
  library(async ({ media, options, upload, sql, storage, failedDeletes }) => {
    const asset = await upload('original.png', 'Original')
    const previous = await media.inspect(asset, options)
    await sql.unsafe(`CREATE FUNCTION reject_source_archive() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected archive failure'; END $$`)
    await sql.unsafe(`CREATE TRIGGER reject_source_archive BEFORE INSERT ON public.media_source_versions
      FOR EACH ROW EXECUTE FUNCTION reject_source_archive()`)

    await expect(media.replace({
      ...asset,
      file: new File([Buffer.concat([bytes, Buffer.from('uncommitted')])], 'uncommitted.png', { type: 'image/png' }),
      expectedSourceVersion: previous.sourceVersion,
    }, options)).rejects.toThrow()

    expect((await media.inspect(asset, options)).sourceVersion).toBe(previous.sourceVersion)
    const putCalls = storage.calls.all.filter(call => call.method === 'put')
    expect(putCalls).toHaveLength(2)
    const stagedKey = putCalls[1].key
    expect(await storage.adapter.stat(stagedKey)).not.toBeNull()
    await sql`UPDATE public.media SET created_at=now()-interval '2 hours' WHERE state='staged'`
    failedDeletes.add(stagedKey)
    expect((await media.reconcile({}, options)).issues).toContainEqual(
      expect.objectContaining({ status: 'cleanup-failed', storage: 'local' }),
    )
    expect(await storage.adapter.stat(stagedKey)).not.toBeNull()
    failedDeletes.clear()
    expect(await media.reconcile({}, options)).toMatchObject({ issues: [], cleaned: expect.any(Array) })
    expect(await storage.adapter.stat(stagedKey)).toBeNull()
    expect((await media.inspect(asset, options)).sourceVersion).toBe(previous.sourceVersion)
  }), 60000)

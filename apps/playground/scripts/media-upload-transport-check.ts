import { createAppServices, actorOperationContext } from 'aonida/internal'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { type StorageObjectBody, type StorageObjectMetadata, type StorageProvider } from 'aonida'
import { createServerMediaProcessor } from 'aonida/media/server-processing'
import { sanityStorage, type SanityStorageClient } from 'aonida/storage/sanity'
import { postgres } from 'aonida/database/postgres'
import { createAdminAPI } from 'aonida'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'
import cloudflareUploadWorker from '@aonida/cloudflare-upload'
import { signSanityUploadReceipt, verifySanityUploadTicket } from 'aonida/media/upload-protocol'

const uploadSecret = 'local-worker-integration-secret-with-32-bytes-minimum'

await withIsolatedFixture(async ({ url }) => {
  const provider = memoryProvider()
  const cmsConfig = {
    ...config,
    database: postgres({ url }),
    providers: {
      ...config.providers,
      storage: { ...config.providers?.storage, media: provider },
      upload: { id: 'cloudflare', endpoint: 'http://127.0.0.1:8787', storage: provider.id, protocol: 'sanity-assets-v1', secret: uploadSecret, maxSizeBytes: 90_000_000 },
    },
  }
  let cms = await createAppServices(cmsConfig)
  const png = fixturePng()
  let identity: { model: string; id: string }
  let objectKey: string
  try {
    await assert.rejects(createAppServices({ ...cmsConfig, providers: { ...cmsConfig.providers, upload: { ...cmsConfig.providers.upload, protocol: 'unsupported-provider-protocol' } } }))
    await assert.rejects(createAppServices({ ...cmsConfig, providers: { ...cmsConfig.providers, upload: { ...cmsConfig.providers.upload, maxSizeBytes: 90_000_001 } } }))
    const transfer = await cms.media.createUploadTransfer({ model: 'assets', filename: 'transport-check.png', contentType: 'image/png', size: png.byteLength, subject: 'fixture-actor', origin: 'https://cms.test' })
    identity = { model: transfer.model, id: transfer.id }
    assert(transfer.ticket.length > 43)
    assert.equal(new URL(transfer.endpoint).origin, 'http://127.0.0.1:8787')
    assert.equal(transfer.size, png.byteLength)
    assert(Date.parse(transfer.expiresAt) > Date.now())
    await assert.rejects(cms.media.claimUploadTransfer({ ...identity, ticket: 'A'.repeat(43) }))
    await cms.media.claimUploadTransfer({ ...identity, ticket: transfer.ticket })
    await cms.media.claimUploadTransfer({ ...identity, ticket: transfer.ticket })
    objectKey = `image-${crypto.randomUUID().replaceAll('-', '')}-2x2-png`
    provider.seed(objectKey, png, 'image/png', transfer.filename)
    const claims = await verifySanityUploadTicket(transfer.ticket, uploadSecret, { audience: transfer.endpoint })
    const receipt = (await signSanityUploadReceipt({ assetId: objectKey, audience: claims.audience, dataset: claims.dataset, filename: claims.filename,
      issuedAt: Date.now(), mimeType: claims.mimeType, nonce: claims.nonce, projectId: claims.projectId, size: png.byteLength, version: claims.version }, uploadSecret)).token
    await assert.rejects(cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, receipt: 'invalid-receipt', subject: 'fixture-actor' }))
    const complete = await cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, receipt, subject: 'fixture-actor' })
    assert.equal(complete.document.id, identity.id)
    assert.equal(complete.file.kind, 'image')
    assert.equal(complete.file.width, 2)
    assert.equal(complete.file.height, 2)
    assert.deepEqual(Buffer.from(await new Response((await cms.media.get(identity))!.body).arrayBuffer()), png)
    const repeated = await cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, receipt, subject: 'fixture-actor' })
    assert.equal(repeated.document.id, identity.id, 'duplicate completion returns the original asset')
    assert.equal(provider.keys().filter(key => key === objectKey).length, 1)

    const cancelled = await cms.media.createUploadTransfer({ model: 'assets', filename: 'cancelled.pdf', contentType: 'application/pdf', size: 12, subject: 'fixture-actor', origin: 'https://cms.test' })
    const cancelIdentity = { model: cancelled.model, id: cancelled.id }
    assert.equal(await cms.media.cancelUploadTransfer({ ...cancelIdentity, ticket: cancelled.ticket }), true)
    await assert.rejects(cms.media.claimUploadTransfer({ ...cancelIdentity, ticket: cancelled.ticket }))
    await assert.rejects(cms.media.completeUploadTransfer({ ...cancelIdentity, ticket: cancelled.ticket, receipt, subject: 'fixture-actor' }))
  } finally { await cms.close() }

  cms = await createAppServices(cmsConfig)
  try {
    const metadata = await cms.media.stat(identity!)
    assert(metadata)
    assert.equal(metadata.filename, 'transport-check.png')
    assert.deepEqual(Buffer.from(await new Response((await cms.media.get(identity!))!.body).arrayBuffer()), png)
    console.log('Upload-intent contract passed: CMS authorization, destination-bound tickets, replayable claims, provider verification, cancellation, canonical Sanity-style identity, duplicate finalization, and PostgreSQL restart persistence.')
  } finally { await cms.close() }

  await acceptWorkerSanityIntegration(url, png)
})

async function acceptWorkerSanityIntegration(url: string, png: Buffer) {
  const ffmpegPath = process.env.AONIDA_FFMPEG_PATH
  const ffprobePath = process.env.AONIDA_FFPROBE_PATH
  if (Boolean(ffmpegPath) !== Boolean(ffprobePath) || ffmpegPath && !ffmpegPath.startsWith('/') || ffprobePath && !ffprobePath.startsWith('/')) throw new Error('AONIDA_FFMPEG_PATH and AONIDA_FFPROBE_PATH must both be administrator-provisioned absolute executable paths.')
  const projectId = 'testproject', dataset = 'testdataset'
  const objects = new Map<string, { document: Record<string, unknown>; bytes: Uint8Array }>()
  const storeSanityObject = (bytes: Uint8Array, filename: string, contentType: string) => {
    const image = contentType.startsWith('image/')
    const hash = createHash('sha1').update(bytes).digest('hex')
    const extension = contentType === 'image/png' ? 'png' : 'bin'
    const dimensions = image && contentType === 'image/png' && bytes.byteLength >= 24
      ? `${readUInt32(bytes, 16)}x${readUInt32(bytes, 20)}` : '2x2'
    const assetId = image ? `image-${hash}-${dimensions}-${extension}` : `file-${hash}-${extension}`
    const assetURL = image
      ? `https://cdn.sanity.io/images/${projectId}/${dataset}/${hash}-${dimensions}.${extension}`
      : `https://cdn.sanity.io/files/${projectId}/${dataset}/${hash}.${extension}`
    const document = { _id: assetId, assetId: hash, _type: image ? 'sanity.imageAsset' : 'sanity.fileAsset', _createdAt: new Date().toISOString(),
      url: assetURL, originalFilename: filename, mimeType: contentType, size: bytes.byteLength }
    objects.set(assetId, { document, bytes: new Uint8Array(bytes) })
    return document
  }
  const client: SanityStorageClient = {
    assets: { async upload(_type, body, options) {
      const chunks: Buffer[] = []
      for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array))
      return storeSanityObject(Buffer.concat(chunks), options.filename, options.contentType)
    } },
    async getDocument(id) { return objects.get(id)?.document ?? null },
  }
  const provider = sanityStorage({ projectId, dataset, client, fetch: (async input => {
    const stored = [...objects.values()].find(value => value.document.url === String(input))
    return stored ? new Response(Buffer.from(stored.bytes), { status: 200, headers: { 'content-length': String(stored.bytes.byteLength) } }) : new Response(null, { status: 404 })
  }) as typeof globalThis.fetch })
  const env = {
    CMS_BASE_URL: 'http://127.0.0.1:1', SANITY_PROJECT_ID: projectId, SANITY_DATASET: dataset,
    SANITY_STORAGE_ID: provider.id, SANITY_API_TOKEN: 'test-only-worker-secret', SANITY_UPLOAD_SECRET: uploadSecret, ALLOW_LOCAL_HTTP: 'true', ALLOWED_ORIGINS: 'https://dashboard.test',
  }
  const workerServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => cloudflareUploadWorker.fetch(request, env) })
  const cmsConfig = {
    ...config,
    database: postgres({ url }),
    providers: {
      ...config.providers,
      storage: { ...config.providers?.storage, media: provider },
      upload: { id: 'cloudflare', endpoint: workerServer.url.origin, storage: provider.id, protocol: 'sanity-assets-v1', secret: uploadSecret, maxSizeBytes: 90_000_000 },
    },
    ...(ffmpegPath && ffprobePath ? { media: { serverProcessor: createServerMediaProcessor({ ffmpegPath, ffprobePath }) } } : {}),
  }
  let cms: Awaited<ReturnType<typeof createAppServices>> | undefined
  let cmsServer: ReturnType<typeof Bun.serve> | undefined
  const originalFetch = globalThis.fetch
  try {
    cms = await createAppServices(cmsConfig)
    const app = createAdminAPI(cms, { origin: 'http://127.0.0.1', allowLocalMutations: true,
      authentication: {} as Parameters<typeof createAdminAPI>[1]['authentication'],
      runRequest: (actor, source, work) => {
        if (!actor) return Promise.reject(new Error('The Dashboard fixture requires an authenticated actor.'))
        return cms!.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
      } })
    cmsServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
    env.CMS_BASE_URL = cmsServer.url.origin
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const target = new URL(input instanceof Request ? input.url : String(input))
      if (target.hostname !== `${projectId}.api.sanity.io`) return originalFetch(input, init)
      const bytes = new Uint8Array(await new Response(init?.body).arrayBuffer())
      const contentType = init?.headers && new Headers(init.headers).get('content-type') || 'application/octet-stream'
      const filename = target.searchParams.get('filename') ?? 'asset.bin'
      const document = storeSanityObject(bytes, filename, contentType)
      return Response.json({ document }, { status: 201 })
    }) as typeof globalThis.fetch

    const transfer = await cms.media.createUploadTransfer({ model: 'assets', filename: 'worker-original.png', contentType: 'image/png', size: png.byteLength, subject: 'fixture-actor', origin: cmsServer.url.origin })
    const firstAttempt = await originalFetch(transfer.endpoint, { method: 'POST', headers: {
      authorization: `Bearer ${transfer.ticket}`, origin: 'https://dashboard.test', 'content-type': 'image/png', 'content-length': String(png.byteLength),
    }, body: new Blob([Uint8Array.from(png)]) })
    assert.equal(firstAttempt.status, 200, await firstAttempt.clone().text())
    // Simulate the Worker succeeding while its signed receipt is lost in transit.
    await firstAttempt.arrayBuffer()
    const result = await originalFetch(transfer.endpoint, { method: 'POST', headers: {
      authorization: `Bearer ${transfer.ticket}`, origin: 'https://dashboard.test', 'content-type': 'image/png', 'content-length': String(png.byteLength),
    }, body: new Blob([Uint8Array.from(png)]) })
    assert.equal(result.status, 200, await result.clone().text())
    const receiptBody = await result.json() as { receipt: string }
    assert.equal(typeof receiptBody.receipt, 'string')
    const identity = { model: 'assets', id: transfer.id }
    const finalized = await cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, receipt: receiptBody.receipt, subject: 'fixture-actor' })
    assert.equal(finalized.document.id, transfer.id)
    const replayReceipt = await originalFetch(transfer.endpoint, { method: 'POST', headers: {
      authorization: `Bearer ${transfer.ticket}`, origin: 'https://dashboard.test', 'content-type': 'image/png', 'content-length': String(png.byteLength),
    }, body: new Blob([Uint8Array.from(png)]) }).then(response => response.json() as Promise<{ receipt: string }>)
    const replayFinalized = await cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, receipt: replayReceipt.receipt, subject: 'fixture-actor' })
    assert.equal(replayFinalized.document.id, transfer.id, 'a replayed receipt for the same provider object recovers the existing logical asset')
    assert.equal(objects.size, 1, 'replayed Sanity uploads resolve to one provider asset')
    const conflictingReceipt = (await signSanityUploadReceipt({ assetId: `image-${'f'.repeat(40)}-2x2-png`, audience: transfer.endpoint,
      dataset: 'testdataset', filename: transfer.filename, issuedAt: Date.now(), mimeType: transfer.contentType, nonce: (await verifySanityUploadTicket(transfer.ticket, uploadSecret)).nonce,
      projectId: 'testproject', size: png.byteLength, version: 1 }, uploadSecret)).token
    await assert.rejects(cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, receipt: conflictingReceipt, subject: 'fixture-actor' }))
    assert.equal(await cms.media.cancelUploadTransfer({ ...identity, ticket: transfer.ticket }), false, 'a completed asset cannot be cancelled')
    const original = await cms.media.get(identity)
    assert(original)
    assert.deepEqual(Buffer.from(await new Response(original.body).arrayBuffer()), png)
    if (ffmpegPath && ffprobePath) {
      const rendition = await cms.media.createServerRendition({ ...identity,
        recipe: { kind: 'image', resize: { width: 4, height: 4, fit: 'contain' }, output: { format: 'image/png' } } })
      assert.equal(rendition.file.width, 4)
      assert.equal(rendition.file.height, 4)
      const delivered = await cms.media.get({ ...identity, renditionId: rendition.renditionId })
      assert(delivered)
      assert.equal(delivered.contentType, 'image/png')
      console.log('Worker integration passed: local Worker to CMS intent verification, Sanity-compatible direct upload, receipt recovery, one provider object, provider readback, asset finalization, server rendition persistence and delivery.')
    } else console.log('Worker integration passed: local Worker to CMS intent verification, Sanity-compatible direct upload, receipt recovery, one provider object, provider readback and asset finalization. Server rendition check skipped because administrator-provisioned FFmpeg/ffprobe are unavailable.')
  } finally {
    globalThis.fetch = originalFetch
    cmsServer?.stop(true)
    workerServer.stop(true)
    await cms?.close()
  }
}

function memoryProvider() {
  const objects = new Map<string, { metadata: StorageObjectMetadata; bytes: Uint8Array }>()
  const provider: StorageProvider & { seed(key: string, bytes: Uint8Array, contentType: string, filename: string): void; keys(): string[] } = {
    id: 'sanity',
    directUploadContext: { projectId: 'testproject', dataset: 'testdataset' },
    durable: true,
    capabilities: { rangeReads: true, directUpload: true, directUploadProtocols: ['sanity-assets-v1'], imageTransformations: true, videoTransformations: false, signedDelivery: false, publiclyReadable: true },
    async put(input) {
      const bytes = new Uint8Array(await new Response(input.body).arrayBuffer())
      if (bytes.byteLength > input.maxBytes) throw new RangeError('Provider fixture received too many bytes.')
      this.seed(input.key, bytes, input.contentType, input.filename)
      return objects.get(input.key)!.metadata
    },
    async get({ key, start = 0, end }) {
      const value = objects.get(key)
      if (!value) return null
      const last = end ?? value.bytes.byteLength - 1
      const bytes = value.bytes.slice(start, last + 1)
      const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
      return { ...value.metadata, body, start, end: last } satisfies StorageObjectBody
    },
    async stat(key) { return objects.get(key)?.metadata ?? null },
    async delete(key) { objects.delete(key) },
    async *listKeys() { yield* objects.keys() },
    seed(key, bytes, contentType, filename) {
      objects.set(key, { metadata: { key, contentType, filename, size: bytes.byteLength, createdAt: new Date().toISOString(), ...(contentType === 'image/png' ? { width: 2, height: 2 } : {}) }, bytes: new Uint8Array(bytes) })
    },
    keys() { return [...objects.keys()] },
  }
  return provider
}

function fixturePng(): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const type = Buffer.from(name), body = Buffer.concat([type, data]), output = Buffer.alloc(12 + data.byteLength)
    output.writeUInt32BE(data.byteLength, 0); body.copy(output, 4); output.writeUInt32BE(crc32(body), 8 + data.byteLength)
    return output
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(2, 0); header.writeUInt32BE(2, 4); header[8] = 8; header[9] = 6
  const pixels = Buffer.from([0, 240, 40, 40, 255, 0, 0, 0, 255, 0, 40, 220, 40, 255, 240, 200, 30, 255])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0) }
  return (crc ^ 0xffffffff) >>> 0
}

function readUInt32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
}

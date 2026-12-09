import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { createCMS, type StorageObjectBody, type StorageObjectMetadata, type StorageProvider } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

await withIsolatedFixture(async ({ url }) => {
  const provider = memoryProvider()
  const cmsConfig = {
    ...config,
    database: postgres({ url }),
    storage: [provider],
    defaultStorage: provider.id,
    uploadTransport: { id: 'cloudflare', endpoint: 'http://127.0.0.1:8787', storage: provider.id, protocol: 'sanity-assets-v1', maxSizeBytes: 90_000_000 },
  }
  let cms = await createCMS(cmsConfig)
  const png = fixturePng()
  let identity: { model: string; id: string }
  let objectKey: string
  try {
    await assert.rejects(createCMS({ ...cmsConfig, uploadTransport: { ...cmsConfig.uploadTransport, protocol: 'unsupported-provider-protocol' } }))
    await assert.rejects(createCMS({ ...cmsConfig, uploadTransport: { ...cmsConfig.uploadTransport, maxSizeBytes: 90_000_001 } }))
    const transfer = await cms.media.createUploadTransfer({ model: 'assets', filename: 'transport-check.png', contentType: 'image/png', size: png.byteLength })
    identity = { model: transfer.model, id: transfer.id }
    assert.match(transfer.ticket, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(new URL(transfer.endpoint).origin, 'http://127.0.0.1:8787')
    assert.equal(transfer.size, png.byteLength)
    assert(Date.parse(transfer.expiresAt) > Date.now())
    await assert.rejects(cms.media.authorizeUploadTransfer({ ...identity, ticket: 'A'.repeat(43) }))
    const authorized = await cms.media.authorizeUploadTransfer({ ...identity, ticket: transfer.ticket })
    assert.deepEqual(authorized, {
      ...identity, storage: provider.id, filename: 'transport-check.png', contentType: 'image/png', size: png.byteLength, expiresAt: transfer.expiresAt,
    })
    objectKey = `image-${crypto.randomUUID().replaceAll('-', '')}-2x2-png`
    provider.seed(objectKey, png, 'image/png', transfer.filename)
    await assert.rejects(cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, objectKey: 'file-unrelated-pdf' }))
    const complete = await cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket, objectKey })
    assert.equal(complete.document.id, identity.id)
    assert.equal(complete.file.kind, 'image')
    assert.equal(complete.file.width, 2)
    assert.equal(complete.file.height, 2)
    assert.deepEqual(Buffer.from(await new Response((await cms.media.get(identity))!.body).arrayBuffer()), png)
    const repeated = await cms.media.completeUploadTransfer({ ...identity, ticket: transfer.ticket })
    assert.equal(repeated.document.id, identity.id, 'duplicate completion returns the original asset')
    assert.equal(provider.keys().filter(key => key === objectKey).length, 1)

    const cancelled = await cms.media.createUploadTransfer({ model: 'assets', filename: 'cancelled.pdf', contentType: 'application/pdf', size: 12 })
    const cancelIdentity = { model: cancelled.model, id: cancelled.id }
    await cms.media.cancelUploadTransfer({ ...cancelIdentity, ticket: cancelled.ticket })
    await assert.rejects(cms.media.authorizeUploadTransfer({ ...cancelIdentity, ticket: cancelled.ticket }))
    await assert.rejects(cms.media.completeUploadTransfer({ ...cancelIdentity, ticket: cancelled.ticket, objectKey: 'file-unused-pdf' }))
  } finally { await cms.close() }

  cms = await createCMS(cmsConfig)
  try {
    const metadata = await cms.media.stat(identity!)
    assert(metadata)
    assert.equal(metadata.filename, 'transport-check.png')
    assert.deepEqual(Buffer.from(await new Response((await cms.media.get(identity!))!.body).arrayBuffer()), png)
    console.log('Upload-intent contract passed: CMS authorization, opaque expiring tickets, destination binding, provider completion verification, duplicate completion, cancellation, canonical Sanity-style identity, and PostgreSQL restart persistence.')
  } finally { await cms.close() }
})

function memoryProvider() {
  const objects = new Map<string, { metadata: StorageObjectMetadata; bytes: Uint8Array }>()
  const provider: StorageProvider & { seed(key: string, bytes: Uint8Array, contentType: string, filename: string): void; keys(): string[] } = {
    id: 'sanity',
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

import { mkdtemp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localStorage } from 'aonida/storage/local'
import { sanityStorage, type SanityAssetDocument } from 'aonida/storage/sanity'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, test, vi } from 'vite-plus/test'
import { storageContract } from '../../tooling/testing/storage-contract.js'
import { s3Storage } from 'aonida/storage/s3'

// Keep real SDK serialization and signing. Only the final HTTP hop is redirected to loopback.
const r2Host = 'a'.repeat(32) + '.r2.cloudflarestorage.com'
let r2Port: number | undefined
vi.mock(import('@aws-sdk/client-s3'), async original => {
  const sdk = await original()
  class FixtureClient extends sdk.S3Client {
    constructor(...args: ConstructorParameters<typeof sdk.S3Client>) {
      super(...args)
      const handler = this.config.requestHandler
      const send = handler.handle.bind(handler)
      handler.handle = (request, options) => {
        if (request.hostname === '127.0.0.1') return send(request, options)
        if (!r2Port || request.hostname !== r2Host || request.protocol !== 'https:' ||
            !request.headers.authorization?.includes('/auto/s3/aws4_request')) throw new Error('Unexpected storage destination')
        return send({ ...request, hostname: '127.0.0.1', protocol: 'http:', port: r2Port }, options)
      }
    }
  }
  return { ...sdk, S3Client: FixtureClient }
})

const options = {
  bucket: 'fixture-assets', prefix: 'first', region: 'us-east-1',
  accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret',
}
const key = 'asset_01ar8z5nr9rdqag8m75zcdr001'
const put = () => ({
  key, filename: 'binary.bin', contentType: 'application/octet-stream',
  body: new Blob([new Uint8Array([0, 1, 2, 255, 4, 5])]).stream(), maxBytes: 6,
})

async function fixture(r2 = false) {
  const objects = new Map<string, { bytes: Buffer; headers: Record<string, string> }>()
  const uploads = new Map<string, { path: string; parts: Map<number, { bytes: Buffer; etag: string }> }>()
  let unavailable = false
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1')
    const path = decodeURIComponent(url.pathname)
    if (!request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') || !path.startsWith('/fixture-assets/')) {
      response.writeHead(403).end()
      return
    }
    if (unavailable) { response.writeHead(503).end(); return }
    const uploadId = url.searchParams.get('uploadId')
    if (request.method === 'POST' && url.searchParams.has('uploads')) {
      const id = crypto.randomUUID()
      uploads.set(id, { path, parts: new Map() })
      response.writeHead(200, { 'content-type': 'application/xml' }).end(`<InitiateMultipartUploadResult><Bucket>fixture-assets</Bucket><Key>${path.slice('/fixture-assets/'.length)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`)
      return
    }
    if (uploadId && request.method === 'PUT') {
      const upload = uploads.get(uploadId)
      const partNumber = Number(url.searchParams.get('partNumber'))
      if (!upload || upload.path !== path || !Number.isSafeInteger(partNumber) || partNumber < 1) { response.writeHead(404).end(); return }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const bytes = Buffer.concat(chunks)
      const etag = '"' + createHash('md5').update(bytes).digest('hex') + '"'
      upload.parts.set(partNumber, { bytes, etag })
      response.writeHead(200, { etag }).end()
      return
    }
    if (uploadId && request.method === 'GET') {
      const upload = uploads.get(uploadId)
      if (!upload || upload.path !== path) { response.writeHead(404).end(); return }
      response.writeHead(200, { 'content-type': 'application/xml' }).end(`<ListPartsResult><Bucket>fixture-assets</Bucket><Key>${path.slice('/fixture-assets/'.length)}</Key><UploadId>${uploadId}</UploadId><IsTruncated>false</IsTruncated>${[...upload.parts].sort(([a], [b]) => a - b).map(([number, part]) => `<Part><PartNumber>${number}</PartNumber><ETag>${part.etag}</ETag><Size>${part.bytes.length}</Size><LastModified>2026-01-02T03:04:05.000Z</LastModified></Part>`).join('')}</ListPartsResult>`)
      return
    }
    if (uploadId && request.method === 'POST') {
      const upload = uploads.get(uploadId)
      if (!upload || upload.path !== path) { response.writeHead(404).end(); return }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const xml = Buffer.concat(chunks).toString().replaceAll('&quot;', '"')
      const parts = [...upload.parts].sort(([a], [b]) => a - b)
      if (!parts.length || parts.some(([number, part]) =>
        !xml.includes(`<PartNumber>${number}</PartNumber>`) || !xml.includes(`<ETag>${part.etag}</ETag>`))) {
        response.writeHead(400).end()
        return
      }
      const bytes = Buffer.concat(parts.map(([, part]) => part.bytes))
      objects.set(path, { bytes, headers: { 'content-type': 'application/octet-stream' } })
      uploads.delete(uploadId)
      const etag = '"' + createHash('md5').update(bytes).digest('hex') + '-' + parts.length + '"'
      response.writeHead(200, { 'content-type': 'application/xml' }).end(`<CompleteMultipartUploadResult><Location>http://127.0.0.1${path}</Location><Bucket>fixture-assets</Bucket><Key>${path.slice('/fixture-assets/'.length)}</Key><ETag>${etag}</ETag></CompleteMultipartUploadResult>`)
      return
    }
    if (uploadId && request.method === 'DELETE') {
      const upload = uploads.get(uploadId)
      if (!upload || upload.path !== path) { response.writeHead(404).end(); return }
      uploads.delete(uploadId)
      response.writeHead(204).end()
      return
    }
    if (request.method === 'PUT') {
      const chunks: Buffer[] = []
      try { for await (const chunk of request) chunks.push(chunk as Buffer) }
      catch { response.destroy(); return }
      if (!request.complete) return
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string' && (name === 'content-type' || name.startsWith('x-amz-meta-'))) headers[name] = value
      }
      objects.set(path, { bytes: Buffer.concat(chunks), headers })
      response.writeHead(200).end()
      return
    }
    if (request.method === 'DELETE') {
      objects.delete(path)
      response.writeHead(204).end()
      return
    }
    if (url.searchParams.has('list-type')) {
      const keys = [...objects.keys()].map(name => name.slice('/fixture-assets/'.length))
      response.writeHead(200, { 'content-type': 'application/xml' }).end(
        '<ListBucketResult><IsTruncated>false</IsTruncated>' +
        keys.map(name => '<Contents><Key>' + name + '</Key></Contents>').join('') + '</ListBucketResult>')
      return
    }
    const current = objects.get(path)
    if (!current) { response.writeHead(404).end(); return }
    const { bytes, headers } = current
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
    const part = range ? bytes.subarray(Number(range[1]), Number(range[2]) + 1) : bytes
    if (range) response.setHeader('content-range', 'bytes ' + range[1] + '-' + range[2] + '/' + bytes.length)
    response.writeHead(range ? 206 : 200, { ...headers, 'content-length': part.length }).end(part)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture address')
  const endpoint = 'http://127.0.0.1:' + address.port
  if (r2) r2Port = address.port
  const storage = s3Storage(r2
    ? { ...options, endpoint: 'https://' + r2Host, region: 'auto', compatibility: 'r2' }
    : { ...options, endpoint })
  return {
    storage, endpoint, objects, uploads, disconnect: () => { unavailable = true },
    close: async () => {
      await storage.close?.()
      if (r2) r2Port = undefined
      server.close()
      server.closeAllConnections()
      await once(server, 'close')
    },
  }
}

storageContract('S3-compatible loopback', fixture, { deletion: 'owned' })
storageContract('simulated R2', () => fixture(true), { deletion: 'owned' })

test('S3 multipart uses signed loopback requests for resume, completion and abort', async () => {
  const { storage, objects, uploads, close } = await fixture()
  const multipart = storage.multipart!
  const objectKey = crypto.randomUUID()
  const bytes = Buffer.from([0, 1, 2, 255, 4, 5])
  try {
    const uploadId = await multipart.create({ key: objectKey, filename: 'binary.bin', contentType: 'application/octet-stream' })
    expect(uploads.has(uploadId)).toBe(true)
    const part = await multipart.uploadPart({ key: objectKey, uploadId, partNumber: 1, size: bytes.length,
      body: new Blob([bytes]).stream() })
    expect(part).toMatchObject({ partNumber: 1, size: bytes.length })
    expect(await multipart.listParts({ key: objectKey, uploadId })).toEqual([part])
    await multipart.complete({ key: objectKey, uploadId, parts: [part] })
    expect(uploads.has(uploadId)).toBe(false)
    expect(objects.get('/fixture-assets/first/managed/' + objectKey)?.bytes).toEqual(bytes)
    const abortedKey = crypto.randomUUID()
    const abortedId = await multipart.create({ key: abortedKey, filename: 'binary.bin', contentType: 'application/octet-stream' })
    await multipart.abort({ key: abortedKey, uploadId: abortedId })
    expect(uploads.has(abortedId)).toBe(false)
  } finally { await close() }
})

test('isolates managed, raw and other application keys and distinguishes unavailable storage', async () => {
  const { storage, endpoint, objects, disconnect, close } = await fixture()
  const other = s3Storage({ ...options, endpoint, prefix: 'second' })
  try {
    await storage.put(put())
    await storage.raw!.put(put())
    expect(objects.size).toBe(2)
    expect(await other.stat(key)).toBeNull()
    expect(await other.raw!.stat(key)).toBeNull()
    expect(await Array.fromAsync(other.listKeys!())).toEqual([])
    expect(await Array.fromAsync(storage.listKeys!())).toEqual([key])
    await expect(other.raw!.delete('../../first/managed/' + key)).rejects.toThrow()
    await storage.raw!.delete(key)
    expect(await storage.stat(key)).toMatchObject({ size: 6 })
    disconnect()
    await expect(storage.stat(key)).rejects.toThrow(/unavailable/)
  } finally { await other.close?.(); await close() }
})

storageContract('Local', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-storage-'))
  return { storage: localStorage({ directory: join(directory, 'objects') }),
    close: () => rm(directory, { recursive: true, force: true }) }
}, { deletion: 'owned' })

storageContract('Simulated Sanity', async () => {
  let uploaded: SanityAssetDocument | null = null
  let uploadedBytes = new Uint8Array()
  const storage = sanityStorage({
    projectId: 'project', dataset: 'dataset',
    client: {
      assets: { async upload(_type, body, options) {
        const chunks: Uint8Array[] = []
        for await (const chunk of body) chunks.push(new Uint8Array(chunk as Uint8Array))
        uploadedBytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0))
        let offset = 0
        for (const chunk of chunks) { uploadedBytes.set(chunk, offset); offset += chunk.byteLength }
        uploaded = { _id: 'file-contract-bin', _type: 'sanity.fileAsset', _createdAt: '2026-01-02T03:04:05.000Z',
          url: 'https://cdn.sanity.io/files/project/dataset/contract.bin', originalFilename: options.filename,
          mimeType: options.contentType, size: uploadedBytes.byteLength }
        return uploaded
      } },
      async getDocument(id) { return uploaded?._id === id ? uploaded : null },
    },
    fetch: async (_input, init) => {
      const request = new Request('https://cdn.sanity.io/files/project/dataset/contract.bin', init)
      const range = request.headers.get('range')
      if (!range) return new Response(uploadedBytes)
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      if (!match) return new Response(null, { status: 416 })
      const start = Number(match[1])
      const end = Number(match[2])
      return new Response(uploadedBytes.slice(start, end + 1), { status: 206,
        headers: { 'content-range': `bytes ${start}-${end}/${uploadedBytes.byteLength}`, 'content-length': String(end - start + 1) } })
    },
  })
  return { storage }
}, { deletion: 'shared' })

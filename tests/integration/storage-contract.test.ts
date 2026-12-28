import { mkdtemp, rm } from 'node:fs/promises'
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
  let unavailable = false
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1')
    const path = decodeURIComponent(url.pathname)
    if (!request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') || !path.startsWith('/fixture-assets/')) {
      response.writeHead(403).end()
      return
    }
    if (unavailable) { response.writeHead(503).end(); return }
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
    storage, endpoint, objects, disconnect: () => { unavailable = true },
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

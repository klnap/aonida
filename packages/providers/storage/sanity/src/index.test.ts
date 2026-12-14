import { describe, expect, test } from 'vite-plus/test'
import { Readable } from 'node:stream'
import { sanityStorage, type SanityAssetDocument } from './index.js'

const asset: SanityAssetDocument = {
  _id: 'image-abc123-2x2-png', _type: 'sanity.imageAsset', _createdAt: '2026-01-02T03:04:05.000Z',
  url: 'https://cdn.sanity.io/images/project/dataset/abc123-2x2.png', originalFilename: 'photo.png',
  mimeType: 'image/png', size: 8,
}
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

describe('sanityStorage', () => {
  test('uploads to canonical Sanity identity and returns metadata without exposing the client', async () => {
    let uploadedType: string | undefined
    let uploadedFilename: string | undefined
    let uploadedBytes: number[] = []
    const storage = sanityStorage({
      projectId: 'project', dataset: 'dataset',
      client: {
        assets: { async upload(type, body, options) {
          uploadedType = type
          uploadedFilename = options.filename
          for await (const chunk of body) uploadedBytes.push(...new Uint8Array(chunk as Uint8Array))
          return asset
        } },
        async getDocument(id) { return id === asset._id ? asset : null },
      },
    })

    const result = await storage.put({ key: 'opaque-stage-key', filename: '../photo.png', contentType: 'image/png', maxBytes: 32,
      body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }), width: 2, height: 2 })

    expect(uploadedType).toBe('image')
    expect(uploadedFilename).toBe('photo.png')
    expect(uploadedBytes).toEqual([...bytes])
    expect(result).toMatchObject({ key: asset._id, contentType: 'image/png', filename: 'photo.png', size: 8, width: 2, height: 2 })
    const duplicate = await storage.put({ key: 'different-stage-key', filename: 'photo.png', contentType: 'image/png', maxBytes: 32,
      body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }) })
    expect(duplicate.key).toBe(result.key)
    expect(await storage.stat(asset._id)).toMatchObject({ key: asset._id, createdAt: asset._createdAt })
    expect(await storage.stat('opaque-stage-key')).toBeNull()
  })

  test('streams validated byte ranges and refuses malformed range responses', async () => {
    const requests: Request[] = []
    const storage = sanityStorage({
      projectId: 'project', dataset: 'dataset',
      client: { assets: { async upload() { return asset } }, async getDocument() { return asset } },
      fetch: async (input, init) => {
        requests.push(new Request(input, init))
        return new Response(bytes.slice(2, 5), { status: 206, headers: { 'content-length': '3', 'content-range': 'bytes 2-4/8' } })
      },
    })

    const ranged = await storage.get({ key: asset._id, start: 2, end: 4 })
    expect(requests[0]?.headers.get('range')).toBe('bytes=2-4')
    expect(ranged && new Uint8Array(await new Response(ranged.body).arrayBuffer())).toEqual(bytes.slice(2, 5))

    const invalid = sanityStorage({
      projectId: 'project', dataset: 'dataset',
      client: { assets: { async upload() { return asset } }, async getDocument() { return asset } },
      fetch: async () => new Response(bytes.slice(2, 5), { status: 206, headers: { 'content-range': 'bytes 1-3/8' } }),
    })
    expect(await invalid.get({ key: asset._id, start: 2, end: 4 })).toBeNull()
  })

  test('never deletes a shared or externally owned Sanity asset', async () => {
    let documentReads = 0
    const storage = sanityStorage({
      projectId: 'project', dataset: 'dataset',
      client: { assets: { async upload() { return asset } }, async getDocument() { documentReads++; return asset } },
    })
    await storage.delete(asset._id)
    expect(documentReads).toBe(0)
    expect(storage.capabilities).toMatchObject({ directUpload: true, imageTransformations: true, videoTransformations: false, signedDelivery: false, publiclyReadable: true })
  })

  test('rejects upload overflow and provider responses outside the configured dataset', async () => {
    const client = (response: unknown) => ({
      assets: { async upload(_type: 'image' | 'file', body: NodeJS.ReadableStream) {
        for await (const _chunk of body) { /* consume the provider request */ }
        return response
      } },
      async getDocument() { return response },
    })
    const tooSmall = sanityStorage({ projectId: 'project', dataset: 'dataset', client: client(asset) })
    await expect(tooSmall.put({ key: 'stage', filename: 'photo.png', contentType: 'image/png', maxBytes: 4,
      body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }) })).rejects.toThrow(/exceeds/)

    const wrongDataset = sanityStorage({ projectId: 'project', dataset: 'dataset', client: client({ ...asset, url: 'https://cdn.sanity.io/images/project/other/abc123-2x2.png' }) })
    await expect(wrongDataset.put({ key: 'stage', filename: 'photo.png', contentType: 'image/png', maxBytes: 32,
      body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }) })).rejects.toThrow(/verifiable/)
  })
})

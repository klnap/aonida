import { S3Client } from '@aws-sdk/client-s3'
import { expect, test, vi } from 'vite-plus/test'
import { s3Storage } from './index.js'

const options = {
  bucket: 'fixture-assets', prefix: 'first', region: 'us-east-1',
  accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret',
}
test('validates explicit R2 settings independently of S3 and exposes only supported capabilities', async () => {
  const config = { ...options, compatibility: 'r2' as const, region: 'auto', endpoint: 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com' }
  for (const patch of [{ region: 'us-east-1' }, { endpoint: 'https://other.example.test' }, { prefix: '../shared' },
    { bucket: '' }, { accessKeyId: '' }, { secretAccessKey: '' }]) {
    expect(() => s3Storage({ ...config, ...patch })).toThrow()
  }
  const storage = s3Storage(config)
  try {
    expect(storage.capabilities).toMatchObject({ directUpload: true, directUploadProtocols: ['s3-multipart-v1'], signedDelivery: false, imageTransformations: false, videoTransformations: false })
    expect(storage.multipart).toBeDefined()
    expect(JSON.stringify(storage)).not.toContain(config.secretAccessKey)
  } finally { await storage.close?.() }
})

test('multipart recovery follows advancing provider pages and rejects ambiguous progress', async () => {
  const client: { send(command: unknown): Promise<unknown> } = S3Client.prototype
  const send = vi.spyOn(client, 'send')
  const storage = s3Storage({ ...options, endpoint: 'http://127.0.0.1:1' })
  const input = { key: crypto.randomUUID(), uploadId: 'fixture' }
  const first = { IsTruncated: true, NextPartNumberMarker: '1', Parts: [{ PartNumber: 1, Size: 4, ETag: 'a' }] }
  try {
    send.mockResolvedValueOnce(first).mockResolvedValueOnce({ Parts: [{ PartNumber: 2, Size: 1, ETag: 'b' }] })
    await expect(storage.multipart!.listParts(input)).resolves.toEqual([
      { partNumber: 1, size: 4, etag: 'a' }, { partNumber: 2, size: 1, etag: 'b' },
    ])
    expect(send.mock.calls[1]?.[0]).toMatchObject({ input: { PartNumberMarker: '1' } })
    for (const page of [{ ...first, Parts: [] }, { Parts: first.Parts }]) {
      send.mockResolvedValueOnce(first).mockResolvedValueOnce(page)
      await expect(storage.multipart!.listParts(input)).rejects.toMatchObject({ code: 'PROVIDER_FAILED' })
    }
    send.mockRejectedValueOnce(Object.assign(new Error(), { name: 'NoSuchUpload' }))
    await expect(storage.multipart!.abort(input)).resolves.toBeUndefined()
    send.mockRejectedValueOnce(new Error('unavailable'))
    await expect(storage.multipart!.abort(input)).rejects.toMatchObject({ code: 'PROVIDER_FAILED' })
  } finally { send.mockRestore(); await storage.close?.() }
})

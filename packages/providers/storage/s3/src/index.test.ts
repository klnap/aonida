import { expect, test } from 'vite-plus/test'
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
    expect(storage.capabilities).toMatchObject({ directUpload: false, signedDelivery: false, imageTransformations: false, videoTransformations: false })
    expect(JSON.stringify(storage)).not.toContain(config.secretAccessKey)
  } finally { await storage.close?.() }
})

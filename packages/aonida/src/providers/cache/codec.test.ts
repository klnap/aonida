import { createHmac, randomBytes } from 'node:crypto'
import zlib from 'node:zlib'
import { expect, test, vi } from 'vite-plus/test'
import { algorithms, cacheCodec, storedValue, type Stored } from './codec.js'
import { memoryCache } from './memory.js'
import { redisCache } from './redis.js'

const secret = randomBytes(32)
const sign = (raw: Stored) => createHmac('sha256', secret).update(raw).digest('base64url')
const native = algorithms(zlib)
const gzip = { ...native, zstd: undefined }
const none = { zstd: undefined, gzip: undefined }

test('signed UTF-8 envelope threshold, legacy reads and exact retained sizes', () => {
  const codec = cacheCodec(true, 4096)
  const disabled = cacheCodec(false, 4096)
  for (const body of ['""', '0', 'false', 'null', 'é'.repeat(490), 'é'.repeat(490) + 'a', '字'.repeat(600)]) {
    const raw = codec.encode(body, sign)
    const legacy = sign(body) + body
    expect(disabled.encode(body, sign)).toBe(legacy)
    expect(codec.decode(legacy, sign)).toBe(body)
    expect(Buffer.isBuffer(raw)).toBe(Buffer.byteLength(legacy) >= 1024)
    if (Buffer.isBuffer(raw)) expect(raw.buffer.byteLength).toBe(raw.length)
    expect(disabled.decode(storedValue(Buffer.from(raw))!, sign)).toBe(body)
  }
  expect(codec.metrics).toMatchObject({ belowThreshold: 5, compressed: 2, zstd: 1 })
  expect(() => codec.encode('x'.repeat(4096), sign)).toThrow()
  expect(() => memoryCache({ compression: 1 as never })).toThrow()
  expect(() => redisCache({ compression: null as never, url: 'redis://localhost', namespace: 'test', secret: secret.toString('hex') })).toThrow()
})

test('fallback, unsupported frames, failed and ineffective compression', () => {
  const body = 'a'.repeat(2000)
  const plain = sign(body) + body
  const fallback = cacheCodec(true, 4096, gzip)
  const unavailable = cacheCodec(true, 4096, none)
  expect(unavailable.encode(body, sign)).toBe(plain)
  const raw = fallback.encode(body, sign)
  expect(Buffer.isBuffer(raw)).toBe(true)
  expect(cacheCodec(false, 4096).decode(raw, sign)).toBe(body)
  expect(unavailable.decode(raw, sign)).toBeNull()
  expect(fallback.decode(cacheCodec(true, 4096).encode(body, sign), sign)).toBeNull()
  for (const encode of [() => Buffer.alloc(body.length - 1), () => Buffer.alloc(3000), () => { throw Error() }]) {
    expect(cacheCodec(true, 4096, { ...gzip, gzip: { ...gzip.gzip!, encode } }).encode(body, sign)).toBe(plain)
  }
  expect(algorithms({ ...zlib, zstdCompressSync: undefined as never }).gzip).toBeDefined()
})

test('authenticate framing before native decode and cap expansion for both codecs', () => {
  for (const kind of ['zstd', 'gzip'] as const) {
    const decode = vi.fn(native[kind]!.decode)
    const available = { ...none, [kind]: { ...native[kind]!, decode } }
    const codec = cacheCodec(true, 8192, available)
    const raw = codec.encode('x'.repeat(4096), sign) as Buffer
    const altered = Buffer.from(raw)
    altered[44] = 0
    expect(codec.decode(altered, sign)).toBeUndefined()
    expect(decode).not.toHaveBeenCalled()
    const frame = raw.subarray(43, raw.length - 4)
    expect(codec.decode(Buffer.concat([Buffer.from(sign(frame)), frame]), sign)).toBeUndefined()
    expect(cacheCodec(true, 1024, available).decode(raw, sign)).toBeUndefined()
    expect(decode).toHaveBeenLastCalledWith(raw.subarray(44), 981)
    const unknown = Buffer.from([0xfd, 0])
    expect(codec.decode(Buffer.concat([Buffer.from(sign(unknown)), unknown]), sign)).toBeNull()
  }
})

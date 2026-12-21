import zlib from 'node:zlib'
import { timingSafeEqual } from 'node:crypto'
import { OperationError } from '../../errors.js'
import type { CacheStore } from './coordinator.js'

export type Stored = string | Buffer
type Native = Pick<typeof zlib, 'zstdCompressSync' | 'zstdDecompressSync' | 'gzipSync' | 'gunzipSync' | 'constants'>

export function algorithms(z: Native) {
  const candidates = {
    zstd: {
      encode: (text: string) => z.zstdCompressSync(text, { params: { [z.constants.ZSTD_c_compressionLevel]: 1 } }),
      decode: (data: Buffer, maxOutputLength: number) => z.zstdDecompressSync(data, { maxOutputLength }),
    },
    gzip: {
      encode: (text: string) => z.gzipSync(text),
      decode: (data: Buffer, maxOutputLength: number) => z.gunzipSync(data, { maxOutputLength }),
    },
  }
  function probe(codec: typeof candidates.gzip) {
    try {
      const sample = 'cache'.repeat(32)
      const frame = codec.encode(sample)
      if (codec.decode(frame, sample.length).toString() !== sample) return
      try { codec.decode(frame, 32) } catch { return codec }
    } catch { /* Missing or incomplete runtime API. */ }
  }
  return { zstd: probe(candidates.zstd), gzip: probe(candidates.gzip) }
}

let native: ReturnType<typeof algorithms> | undefined
const signature = 43
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function storedValue(bytes: Buffer) {
  if (!bytes.length) return
  return bytes[signature] === 0xfd || bytes[signature] === 0xff || bytes[signature] === 0xfe ? bytes : utf8.decode(bytes)
}

// A signed envelope begins with its ASCII signature, then JSON or a
// non-UTF8 format byte followed by the native frame.
export function cacheCodec(enabled: boolean, limit: number, available = native ??= algorithms(zlib)) {
  const algorithm = !enabled ? undefined : available.zstd ? 'zstd' : available.gzip ? 'gzip' : undefined
  const metrics = { zstd: Number(algorithm === 'zstd'), gzip: Number(algorithm === 'gzip'),
    compressionAttempts: 0, compressed: 0, belowThreshold: 0, ineffective: 0, compressionErrors: 0,
    decompressionErrors: 0, unsupportedCodec: 0, originalBytes: 0, encodedBytes: 0 }
  type Sign = (body: Stored) => string
  return {
    metrics,
    encode(body: string, sign: Sign): Stored {
      const size = Buffer.byteLength(body) + signature
      if (size > limit) throw RangeError('Oversized cache envelope')
      metrics.originalBytes += size
      if (enabled && size < 1024) metrics.belowThreshold++
      else if (enabled && !algorithm) metrics.unsupportedCodec++
      else if (algorithm) {
        metrics.compressionAttempts++
        try {
          const frame = available[algorithm]!.encode(body)
          if (frame.length + signature + 1 < size) {
            const result = Buffer.alloc(signature + 1 + frame.length)
            result[signature] = algorithm === 'zstd' ? 0xff : 0xfe
            frame.copy(result, signature + 1)
            result.write(sign(result.subarray(signature)), 0, signature, 'ascii')
            metrics.compressed++
            metrics.encodedBytes += result.length
            return result
          }
          metrics.ineffective++
        } catch { metrics.compressionErrors++ }
      }
      metrics.encodedBytes += size
      return sign(body) + body
    },
    // null means authenticated but unsupported. Never replace that shared slot.
    decode(raw: Stored, sign: Sign): string | null | undefined {
      if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) return
      if (Buffer.byteLength(raw) > limit || raw.length <= signature) return
      if (typeof raw === 'string') {
        if (!/^[\w-]{43}/.test(raw)) return
        const body = raw.slice(signature)
        if (timingSafeEqual(Buffer.from(raw.slice(0, signature)), Buffer.from(sign(body)))) return body
        return
      }
      const payload = raw.subarray(signature)
      if (!timingSafeEqual(raw.subarray(0, signature), Buffer.from(sign(payload)))) return
      const codec = payload[0] === 0xff ? available.zstd : payload[0] === 0xfe ? available.gzip : undefined
      if (!codec) { metrics.unsupportedCodec++; return null }
      try {
        const bytes = codec.decode(payload.subarray(1), limit - signature)
        if (bytes.length <= limit - signature) return utf8.decode(bytes)
      } catch { /* Fail closed on malformed or oversized output. */ }
      metrics.decompressionErrors++
    },
  }
}

// Keep third-party stores and direct provider.open() calls on the text contract.
const binary = Symbol.for('aonida.cache.binary.v1')
type Binding = { localSecret?: () => string; enabled: boolean; text: () => CacheStore; open(): CacheStore<Stored> }
export function binaryBinding(open: (() => CacheStore) & { [binary]?: Binding }) {
  // A decorator of the public open function must still receive its calls.
  const binding = open[binary]
  return binding?.text === open ? binding : undefined
}
export function binaryStore(compression: boolean | undefined, open: () => CacheStore<Stored>, localSecret?: () => string) {
  if (compression !== undefined && typeof compression !== 'boolean')
    throw new OperationError('INVALID_CONFIG', 'Cache compression must be a boolean.')
  const text = (): CacheStore => {
    const store = open()
    const plain = (value?: Stored) => typeof value === 'string' ? value : undefined
    return { ...store, async get(key, max) { return plain(await store.get(key, max)) },
      async pair(key, journal, max) {
        const [a, b] = store.pair ? await store.pair(key, journal, max)
          : [await store.get(key, max), await store.get(journal, max)]
        return [plain(a), plain(b)]
      } }
  }
  Object.defineProperty(text, binary, { value: { enabled: compression !== false, text, open, localSecret } })
  return text
}

// Keep the existing provider MAC inside the authenticated frame. Its slot-specific
// signer also binds the outer envelope to the deployment and physical key.
export function encryptedCodec(codec: ReturnType<typeof cacheCodec>, keys: import('../../encryption.js').Protection, binary: boolean, limit: number): ReturnType<typeof cacheCodec> {
  const marker = Buffer.from([0xfd])
  return {
    metrics: codec.metrics,
    encode(body, sign) {
      const inner = codec.encode(body, sign)
      const frame = keys.seal('cache', [sign('cache:v1')], Buffer.from(inner))
      if (!binary) return 'e1.' + frame.toString('base64url')
      // Preserve the binary discriminator at the offset used by Redis and SQLite.
      return Buffer.concat([frame.subarray(0, signature), marker, frame.subarray(signature)])
    },
    decode(raw, sign) {
      try {
        if (Buffer.byteLength(raw) > encodedLimit(limit, binary)) return null
        let frame: Buffer
        if (typeof raw === 'string') {
          if (!raw.startsWith('e1.')) return null
          frame = Buffer.from(raw.slice(3), 'base64url')
          if (frame.toString('base64url') !== raw.slice(3)) return null
        } else {
          if (raw[signature] !== 0xfd) return null
          frame = Buffer.concat([raw.subarray(0, signature), raw.subarray(signature + 1)])
        }
        const { bytes } = keys.open('cache', [sign('cache:v1')], frame)
        const inner = storedValue(bytes)
        return inner && codec.decode(inner, sign)
      } catch { return null }
    },
  }
}

export function encodedLimit(limit: number, binary: boolean) {
  return binary ? limit + 79 : 3 + Math.ceil((limit + 78) * 4 / 3)
}

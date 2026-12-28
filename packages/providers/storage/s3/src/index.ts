import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListPartsCommand, ListObjectsV2Command, PutObjectCommand, S3Client, UploadPartCommand } from '@aws-sdk/client-s3'
import type { HeadObjectCommandOutput } from '@aws-sdk/client-s3'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { OperationError } from 'aonida/errors'
import type { StorageAdapter, StorageMultipartPart, StorageObjectMetadata, StoragePutInput } from 'aonida/storage'

const KEY = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[a-z](?:[a-z_]{0,61}[a-z])?_[0-9a-hjkmnp-tv-z]{26})$/i
const MIME = /^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+(?:\s*;[^\r\n]*)?$/

export interface S3StorageOptions {
  readonly id?: string
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly prefix: string
  readonly compatibility?: 'r2'
  readonly durable?: boolean
}

/** S3-compatible private object storage. Managed and raw keys use separate prefixes. */
export function s3Storage(options: S3StorageOptions): StorageAdapter {
  const id = options.id ?? 's3'
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(id)) throw new TypeError('Storage adapter id must be a lowercase identifier.')
  const bucket = options.bucket
  if (typeof bucket !== 'string' || bucket.length < 3 || bucket.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/.test(bucket) || /\.\.|[.-]{2}|\d+\.\d+\.\d+\.\d+/.test(bucket))
    throw new TypeError('S3 bucket must be a valid DNS-compatible bucket name.')
  if (typeof options.region !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.region))
    throw new TypeError('S3 region is invalid.')
  if (typeof options.accessKeyId !== 'string' || !options.accessKeyId.trim() ||
      typeof options.secretAccessKey !== 'string' || !options.secretAccessKey.trim())
    throw new TypeError('S3 access key and secret key are required.')
  const prefix = validatePrefix(options.prefix)
  const endpoint = validateEndpoint(options.endpoint, options.compatibility)
  if (options.compatibility === 'r2' && options.region !== 'auto')
    throw new TypeError('Cloudflare R2 requires region "auto".')

  const client = new S3Client({
    endpoint, region: options.region, forcePathStyle: true, maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
  })

  function objectKey(key: string, raw: boolean): string {
    if (raw) validateRawKey(key)
    else if (!KEY.test(key)) throw new TypeError('Storage key is invalid.')
    const physical = prefix + '/' + (raw ? 'raw/' : 'managed/') + key
    if (Buffer.byteLength(physical) > 1024) throw new TypeError('Storage key exceeds the S3 object key limit.')
    return physical
  }
  function metadata(output: HeadObjectCommandOutput, key: string): StorageObjectMetadata | null {
    const size = output.ContentLength
    const contentType = output.ContentType
    if (!Number.isSafeInteger(size) || size! < 0 || !validMime(contentType)) return null
    const values = output.Metadata ?? {}
    return {
      key, size: size!, contentType,
      filename: safeFilename(decodeFilename(values.filename) ?? 'object.bin'),
      createdAt: validDate(values['created-at']) ?? validDate(output.LastModified?.toISOString()) ?? new Date(0).toISOString(),
      ...(validDimension(values.width) ? { width: Number(values.width) } : {}),
      ...(validDimension(values.height) ? { height: Number(values.height) } : {}),
    }
  }
  function providerFailure(): OperationError {
    return new OperationError('PROVIDER_FAILED', 'The configured S3-compatible storage service is unavailable.')
  }
  function missing(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    const value = error as { name?: unknown }
    return value.name === 'NoSuchKey' || value.name === 'NotFound'
  }
  async function head(key: string, raw: boolean): Promise<StorageObjectMetadata | null> {
    try {
      const output = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey(key, raw) }))
      const result = metadata(output, key)
      if (!result) throw providerFailure()
      return result
    }
    catch (error) { if (missing(error)) return null; throw providerFailure() }
  }
  function store(raw: boolean): StorageAdapter {
    return {
      id: raw ? id + '-raw' : id,
      durable: options.durable === true,
      capabilities: { rangeReads: true, directUpload: true, directUploadProtocols: ['s3-multipart-v1'], imageTransformations: false, videoTransformations: false, signedDelivery: false },
      multipart: {
        async create(input) {
          try {
            const result = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: objectKey(input.key, raw), ContentType: input.contentType, Metadata: { filename: encodeURIComponent(safeFilename(input.filename)), 'created-at': new Date().toISOString() } }))
            if (typeof result.UploadId !== 'string' || !result.UploadId) throw providerFailure()
            return result.UploadId
          } catch { throw providerFailure() }
        },
        async uploadPart(input) {
          if (!Number.isSafeInteger(input.partNumber) || input.partNumber < 1 || input.partNumber > 10_000 || !Number.isSafeInteger(input.size) || input.size < 1) throw new RangeError('Multipart part bounds are invalid.')
          try {
            const Body = Readable.fromWeb(input.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>)
            const result = await client.send(new UploadPartCommand({ Bucket: bucket, Key: objectKey(input.key, raw), UploadId: input.uploadId, PartNumber: input.partNumber, Body, ContentLength: input.size }))
            if (!result.ETag) throw providerFailure()
            return { partNumber: input.partNumber, size: input.size, etag: result.ETag }
          } catch { throw providerFailure() }
        },
        async listParts(input) {
          const parts: StorageMultipartPart[] = []
          const seen = new Set<number>()
          let marker: string | undefined
          try {
            do {
              const result = await client.send(new ListPartsCommand({ Bucket: bucket, Key: objectKey(input.key, raw), UploadId: input.uploadId, MaxParts: 1000, ...(marker === undefined ? {} : { PartNumberMarker: marker }) }))
              for (const part of result.Parts ?? []) {
                if (!Number.isSafeInteger(part.PartNumber) || part.PartNumber! < 1 || part.PartNumber! > 10_000 || !Number.isSafeInteger(part.Size) || part.Size! < 1 || typeof part.ETag !== 'string' || !part.ETag || seen.has(part.PartNumber!)) throw providerFailure()
                seen.add(part.PartNumber!)
                parts.push({ partNumber: part.PartNumber!, size: part.Size!, etag: part.ETag })
              }
              const next = result.NextPartNumberMarker
              if (result.IsTruncated && (!next || !/^\d+$/.test(next) || Number(next) <= Number(marker ?? 0) || Number(next) > 10_000))
                throw providerFailure()
              marker = result.IsTruncated ? next : undefined
            } while (marker !== undefined)
            return parts.sort((left, right) => left.partNumber - right.partNumber)
          } catch { throw providerFailure() }
        },
        async complete(input) {
          try { await client.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: objectKey(input.key, raw), UploadId: input.uploadId, MultipartUpload: { Parts: input.parts.map(part => ({ PartNumber: part.partNumber, ETag: part.etag })) } })) }
          catch { throw providerFailure() }
        },
        async abort(input) {
          try { await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: objectKey(input.key, raw), UploadId: input.uploadId })) }
          catch (error) {
            // A previous abort may have succeeded before its response was lost.
            if (!(error instanceof Error && error.name === 'NoSuchUpload')) throw providerFailure()
          }
        },
      },
      ...(!raw ? { raw: store(true) } : {}),
      async put(input: StoragePutInput): Promise<StorageObjectMetadata> {
        if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1) throw new RangeError('maxBytes must be a positive safe integer.')
        if (!validMime(input.contentType)) throw new TypeError('Storage content type is invalid.')
        const key = objectKey(input.key, raw)
        const createdAt = new Date().toISOString()
        let total = 0
        let streamFailure: OperationError | undefined
        let directory: string
        try { directory = await mkdtemp(join(tmpdir(), 'aonida-s3-')) }
        catch { throw new OperationError('UPLOAD_FAILED', 'Cannot stage the storage upload.') }
        const path = join(directory, 'upload')
        const bounded = input.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            total += chunk.byteLength
            if (total > input.maxBytes) {
              streamFailure = new OperationError('UPLOAD_TOO_LARGE', 'Upload exceeds the configured byte limit.', {
                errorReason: 'uploadTooLarge', params: { limit: input.maxBytes },
              })
              throw streamFailure
            }
            controller.enqueue(chunk)
          },
          flush() {
            if (total === 0) {
              streamFailure = new OperationError('UPLOAD_FAILED', 'Empty uploads are not allowed.', { errorReason: 'emptyUpload' })
              throw streamFailure
            }
          },
        }))
        let requestStarted = false
        try {
          try {
            await pipeline(
              Readable.fromWeb(bounded as unknown as import('node:stream/web').ReadableStream<Uint8Array>),
              createWriteStream(path, { flags: 'wx', mode: 0o600 }),
            )
          } catch {
            if (streamFailure) throw streamFailure
            throw new OperationError('UPLOAD_FAILED', 'Cannot read the storage upload stream.')
          }
          if (streamFailure) throw streamFailure
          const body = createReadStream(path)
          const controller = new AbortController()
          body.on('error', () => controller.abort())
          requestStarted = true
          await client.send(new PutObjectCommand({
            Bucket: bucket, Key: key, Body: body, ContentLength: total, ContentType: input.contentType,
            Metadata: {
              filename: encodeURIComponent(safeFilename(input.filename)), 'created-at': createdAt,
              ...(validDimension(input.width) ? { width: String(input.width) } : {}),
              ...(validDimension(input.height) ? { height: String(input.height) } : {}),
            },
          }), { abortSignal: controller.signal })
          return {
            key: input.key, contentType: input.contentType, filename: safeFilename(input.filename), size: total, createdAt,
            ...(validDimension(input.width) ? { width: input.width } : {}),
            ...(validDimension(input.height) ? { height: input.height } : {}),
          }
        } catch {
          if (streamFailure) throw streamFailure
          if (!requestStarted) throw new OperationError('UPLOAD_FAILED', 'Cannot stage the storage upload.')
          throw providerFailure()
        } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined) }
      },
      async stat(key) { return head(key, raw) },
      async get({ key, start = 0, end }) {
        const current = await head(key, raw)
        if (!current) return null
        if (!Number.isSafeInteger(start) || start < 0 || start >= current.size) return null
        const last = end ?? current.size - 1
        if (!Number.isSafeInteger(last) || last < start || last >= current.size) return null
        try {
          const output = await client.send(new GetObjectCommand({
            Bucket: bucket, Key: objectKey(key, raw),
            ...(start === 0 && last === current.size - 1 ? {} : { Range: 'bytes=' + start + '-' + last }),
          }))
          if (!output.Body) throw new Error('Empty S3 response body')
          const isRange = start !== 0 || last !== current.size - 1
          const expectedLength = last - start + 1
          const range = typeof output.ContentRange === 'string' ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(output.ContentRange) : null
          if (isRange
            ? !range || Number(range[1]) !== start || Number(range[2]) !== last || Number(range[3]) !== current.size || output.ContentLength !== expectedLength
            : output.ContentLength !== current.size || output.ContentRange !== undefined) {
            ;(output.Body as Readable).destroy()
            throw new Error('S3 service returned an invalid object range.')
          }
          const body = Readable.toWeb(output.Body as Readable) as unknown as ReadableStream<Uint8Array>
          return { ...current, body, start, end: last }
        } catch (error) { if (missing(error)) return null; throw providerFailure() }
      },
      async delete(key) {
        try { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey(key, raw) })) }
        catch { throw providerFailure() }
      },
      async *listKeys() {
        const objectPrefix = prefix + '/' + (raw ? 'raw/' : 'managed/')
        let token: string | undefined
        try {
          do {
            const page = await client.send(new ListObjectsV2Command({
              Bucket: bucket, Prefix: objectPrefix, ...(token ? { ContinuationToken: token } : {}),
            }))
            for (const item of page.Contents ?? []) {
              if (!item.Key?.startsWith(objectPrefix)) continue
              const logical = item.Key.slice(objectPrefix.length)
              try { objectKey(logical, raw); yield logical } catch { /* Skip keys outside this adapter namespace. */ }
            }
            token = page.IsTruncated ? page.NextContinuationToken : undefined
          } while (token)
        } catch { throw providerFailure() }
      },
      close() { client.destroy() },
    }
  }
  return store(false)
}

function validateEndpoint(value: string, compatibility?: 'r2'): string {
  if (typeof value !== 'string' || !URL.canParse(value)) throw new TypeError('S3 endpoint must be an absolute URL.')
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
    throw new TypeError('S3 endpoint must use HTTPS. HTTP is allowed only for a loopback test service.')
  if (compatibility === 'r2' && (url.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(url.hostname)))
    throw new TypeError('R2 endpoint must be an HTTPS account endpoint on r2.cloudflarestorage.com.')
  return url.origin
}
function validatePrefix(value: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value) || value === 'managed' || value === 'raw')
    throw new TypeError('S3 prefix must be a safe, app-specific bucket path segment.')
  return value
}
function validateRawKey(value: string): void {
  if (typeof value !== 'string' || !value || value.includes('\0') ||
      Buffer.from(value).toString() !== value ||
      value.split('/').some(part => !part || part === '.' || part === '..' || !/^[\p{L}\p{N}_.@+-]+$/u.test(part)))
    throw new TypeError('Raw storage key is invalid.')
}
function validMime(value: unknown): value is string { return typeof value === 'string' && value.length <= 255 && MIME.test(value) }
function validDimension(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 100_000 }
function validDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)) return
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? undefined : date.toISOString()
}
function decodeFilename(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 600) return
  try { return decodeURIComponent(value) } catch { return }
}
function safeFilename(filename: string): string {
  const leaf = filename.replaceAll('\\', '/').split('/').at(-1)?.replace(/[\p{Cc}"\\/]/gu, '_').trim()
  return Array.from(leaf || 'object.bin').slice(0, 180).join('')
}

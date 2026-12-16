import { constants } from 'node:fs'
import { link, mkdir, open, opendir, rm } from 'node:fs/promises'
import { basename, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { OperationError } from 'aonida/errors'
import type { StorageAdapter, StorageObjectMetadata, StoragePutInput } from 'aonida/storage'

const KEY = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[a-z](?:[a-z_]{0,61}[a-z])?_[0-9a-hjkmnp-tv-z]{26})$/i
const META_SUFFIX = '.meta.json'

export interface LocalStorageOptions {
  readonly id?: string
  readonly directory?: string
  /** Explicitly attest that the configured filesystem is durable in this deployment. */
  readonly durable?: boolean
}

/** Local, persistent storage. The directory is created lazily and is never exposed as a static root. */
export function localStorage(options: LocalStorageOptions = {}): StorageAdapter {
  return createStore(options, false)
}

function createStore(options: LocalStorageOptions, raw: boolean): StorageAdapter {
  const id = options.id ?? 'local'
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(id)) throw new TypeError('Storage adapter id must be a lowercase identifier.')
  const root = resolve(options.directory ?? './data/media')
  const inside = (name: string): string => {
    const target = resolve(root, name)
    if (!target.startsWith(`${root}${sep}`)) throw new TypeError('Invalid storage key.')
    return target
  }
  function physicalKey(key: string) {
    if (!raw) { assertKey(key); return key }
    if (typeof key !== 'string' || !key || Buffer.byteLength(key) > 140 || key.includes('\0') ||
        Buffer.from(key).toString() !== key || key.split('/').some(part => !part || part === '.' || part === '..'))
      throw new TypeError('Invalid raw object key.')
    return 'raw-' + Buffer.from(key).toString('base64url')
  }
  const metadataPath = (key: string): string => {
    return inside(`${physicalKey(key)}${META_SUFFIX}`)
  }
  const filePath = (key: string): string => {
    return inside(physicalKey(key))
  }
  const readMetadata = async (key: string): Promise<StorageObjectMetadata | null> => {
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      handle = await open(metadataPath(key), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const value = JSON.parse(await handle.readFile('utf8')) as StorageObjectMetadata
      if (value.key !== key || !Number.isSafeInteger(value.size) || value.size < 0) return null
      return value
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    } finally { await handle?.close().catch(() => undefined) }
  }
  return {
    id,
    ...(!raw && { raw: createStore(options, true) }),
    durable: options.durable === true,
    capabilities: { rangeReads: true, directUpload: false, imageTransformations: false, videoTransformations: false, signedDelivery: false, publiclyReadable: false },
    async put(input: StoragePutInput): Promise<StorageObjectMetadata> {
      const object = physicalKey(input.key)
      if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1) throw new RangeError('maxBytes must be a positive safe integer.')
      const preparationFailed = (cause: unknown): never => {
        if (raw) throw cause
        throw new OperationError('PROVIDER_FAILED', 'Cannot prepare local Media storage. Check the directory and write permissions.', { cause })
      }
      await mkdir(root, { recursive: true, mode: 0o700 }).catch(preparationFailed)
      const uploadTempName = `.upload-${object}-${randomUUID()}.tmp`
      const tempPath = inside(uploadTempName)
      let total = 0
      let finalized = false
      try {
        const counting = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            total += chunk.byteLength
            if (total > input.maxBytes) throw new OperationError('UPLOAD_TOO_LARGE', `Upload exceeds the configured limit of ${input.maxBytes} bytes.`, { errorReason: 'uploadTooLarge', params: { limit: input.maxBytes } })
            controller.enqueue(chunk)
          },
        })
        const handle = await open(tempPath, 'wx', 0o600).catch(preparationFailed)
        try {
          // A locked body can throw before pipeline takes ownership of the file.
          const chunks = input.body.pipeThrough(counting) as unknown as import('node:stream/web').ReadableStream<Uint8Array>
          await pipeline(Readable.fromWeb(chunks), handle.createWriteStream({ autoClose: true }))
        } finally { await handle.close() }
        const durable = await open(tempPath, 'r+')
        try { await durable.sync() } finally { await durable.close() }
        if (total === 0) throw new OperationError('UPLOAD_FAILED', 'Empty uploads are not allowed.', { errorReason: 'emptyUpload' })
        // A hard link provides no-overwrite finalization on the same filesystem.
        await link(tempPath, filePath(input.key))
        finalized = true
        await rm(tempPath, { force: true })
        const metadata: StorageObjectMetadata = {
          key: input.key,
          contentType: input.contentType,
          filename: sanitizeFilename(input.filename),
          size: total,
          createdAt: new Date().toISOString(),
          ...(input.width ? { width: input.width } : {}),
          ...(input.height ? { height: input.height } : {}),
        }
        const metaTemp = inside(`.meta-${object}-${randomUUID()}.tmp`)
        await writeExclusive(metaTemp, JSON.stringify(metadata))
        try { await link(metaTemp, metadataPath(input.key)) } finally { await rm(metaTemp, { force: true }) }
        return metadata
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => undefined)
        if (finalized) {
          await rm(filePath(input.key), { force: true }).catch(() => undefined)
          await rm(metadataPath(input.key), { force: true }).catch(() => undefined)
        }
        throw error
      }
    },
    async get({ key, start = 0, end }: { key: string; start?: number; end?: number }) {
      const metadata = await readMetadata(key)
      if (!metadata) return null
      const size = metadata.size
      if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null
      const last = end ?? size - 1
      if (!Number.isSafeInteger(last) || last < start || last >= size) return null
      const handle = await open(filePath(key), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(error => {
        if (isMissing(error)) return null
        throw error
      })
      if (!handle) return null
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size !== size) { await handle.close(); return null }
      } catch (error) { await handle.close().catch(() => undefined); if (isMissing(error)) return null; throw error }
      const body = Readable.toWeb(handle.createReadStream({ start, end: last, autoClose: true })) as unknown as ReadableStream<Uint8Array>
      return { ...metadata, body, start, end: last }
    },
    async stat(key) {
      const metadata = await readMetadata(key)
      if (!metadata) return null
      try {
        const handle = await open(filePath(key), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        try { const info = await handle.stat(); return info.isFile() && info.size === metadata.size ? metadata : null } finally { await handle.close() }
      } catch (error) { if (isMissing(error)) return null; throw error }
    },
    async *listKeys() {
      const directory = await opendir(root).catch(error => { if (!isMissing(error)) throw error; return null })
      if (!directory) return
      for await (const entry of directory) {
        const key = entry.name.replace(/\.meta\.json$/, '').replace(/^\.(?:upload|meta)-(.+)\.tmp$/, '$1')
        if (raw) {
          if (!entry.name.endsWith(META_SUFFIX) || !/^raw-[A-Za-z0-9_-]+$/.test(key)) continue
          const logical = Buffer.from(key.slice(4), 'base64url').toString()
          if (physicalKey(logical) === key && await readMetadata(logical)) yield logical
        } else if (KEY.test(key)) yield key
      }
    },
    async delete(key) {
      const object = physicalKey(key)
      const paths = [filePath(key), metadataPath(key), inside(`.upload-${object}.tmp`), inside(`.meta-${object}.tmp`)]
      await Promise.all(paths.map(path => rm(path, { force: true })))
      const directory = await opendir(root).catch(error => { if (!isMissing(error)) throw error; return null })
      if (!directory) return
      for await (const entry of directory) {
        if (entry.name.startsWith(`.upload-${object}-`) || entry.name.startsWith(`.meta-${object}-`)) {
          await rm(inside(entry.name), { force: true })
        }
      }
    },
  }
}

function assertKey(key: string): void { if (!KEY.test(key)) throw new TypeError('Storage key is invalid.') }
function sanitizeFilename(filename: string): string {
  const leaf = basename(filename.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f"\\/]/g, '_').trim()
  return [...leaf || 'upload.bin'].slice(0, 180).join('')
}
function isMissing(error: unknown): boolean { return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT' }
async function writeExclusive(path: string, value: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600)
  try { await handle.writeFile(value); await handle.sync() } finally { await handle.close() }
}

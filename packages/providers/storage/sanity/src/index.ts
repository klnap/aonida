import { Readable } from 'node:stream'
import { mediaCropPixels, resolveMediaCrop, type MediaFraming } from 'aonida/media'
import type { ContentAPIOptions } from 'aonida/internal'
import type { StorageAdapter, StorageObjectMetadata } from 'aonida/storage'

export interface SanityAssetDocument {
  readonly _id: string
  readonly _type: 'sanity.imageAsset' | 'sanity.fileAsset'
  readonly _createdAt?: string
  readonly url: string
  readonly originalFilename?: string
  readonly mimeType?: string
  readonly size: number
}

/** Minimal server-side shape of the supported @sanity/client asset methods. */
export interface SanityStorageClient {
  readonly assets: {
    upload(type: 'image' | 'file', body: NodeJS.ReadableStream, options: {
      readonly filename: string
      readonly contentType: string
    }): Promise<unknown>
  }
  getDocument(id: string): Promise<unknown>
}

export interface SanityStorageOptions {
  readonly id?: string
  readonly projectId: string
  readonly dataset: string
  /** Keep the credentialed Sanity client in server-only application code. */
  readonly client: SanityStorageClient
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
  pdf: 'application/pdf', txt: 'text/plain', json: 'application/json', zip: 'application/zip',
}

/** Sanity Content Lake storage. Remote assets are content-addressed and shared, so delete is intentionally non-destructive. */
export function sanityStorage(options: SanityStorageOptions): StorageAdapter {
  const projectId = requiredName(options.projectId, 'projectId', /^[a-z0-9]{1,32}$/)
  const dataset = requiredName(options.dataset, 'dataset', /^[a-z0-9][a-z0-9_-]{0,63}$/)
  const id = options.id ?? 'sanity'
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(id)) throw new TypeError('Storage adapter id must be a lowercase identifier.')
  const fetcher = options.fetch ?? globalThis.fetch

  const document = async (key: string) => {
    if (!isSanityAssetId(key)) return null
    const asset = parseAssetDocument(await options.client.getDocument(key))
    if (!asset || asset._id !== key || !validAssetUrl(asset.url, projectId, dataset) || !validAsset(asset)) return null
    return asset
  }
  const metadata = (asset: SanityAssetDocument): StorageObjectMetadata => ({
    key: asset._id,
    contentType: validMime(asset.mimeType) ? asset.mimeType : mimeFromAssetId(asset._id),
    filename: safeFilename(asset.originalFilename ?? asset._id),
    size: asset.size,
    createdAt: validDate(asset._createdAt) ?? new Date(0).toISOString(),
  })

  return {
    id,
    directUploadContext: { projectId, dataset },
    durable: true,
    capabilities: { rangeReads: true, directUpload: true, directUploadProtocols: ['sanity-assets-v1'], imageTransformations: true, videoTransformations: false, signedDelivery: false, publiclyReadable: true },
    async put(input) {
      if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1) throw new RangeError('maxBytes must be a positive safe integer.')
      let total = 0
      const bounded = input.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          total += chunk.byteLength
          if (total > input.maxBytes) throw new RangeError(`Upload exceeds the configured limit of ${input.maxBytes} bytes.`)
          controller.enqueue(chunk)
        },
      }))
      const uploaded = parseAssetDocument(await options.client.assets.upload(input.contentType.startsWith('image/') ? 'image' : 'file',
        Readable.fromWeb(bounded as unknown as import('node:stream/web').ReadableStream<Uint8Array>), {
          filename: safeFilename(input.filename), contentType: input.contentType,
        }))
      if (!uploaded || !validAsset(uploaded) || !isSanityAssetId(uploaded._id) || uploaded.size !== total || !validAssetUrl(uploaded.url, projectId, dataset)) {
        throw new Error('Sanity did not return a verifiable asset matching the uploaded bytes.')
      }
      return { ...metadata(uploaded), size: total, ...(input.width ? { width: input.width } : {}), ...(input.height ? { height: input.height } : {}) }
    },
    async stat(key) {
      const asset = await document(key)
      return asset ? metadata(asset) : null
    },
    async get({ key, start = 0, end }) {
      const asset = await document(key)
      if (!asset || !Number.isSafeInteger(start) || start < 0 || start >= asset.size) return null
      const last = end ?? asset.size - 1
      if (!Number.isSafeInteger(last) || last < start || last >= asset.size) return null
      const partial = start !== 0 || last !== asset.size - 1
      const response = await fetcher(asset.url, {
        redirect: 'error',
        ...(partial ? { headers: { Range: `bytes=${start}-${last}` } } : {}),
      })
      if (response.status !== (partial ? 206 : 200) || !response.body) {
        await response.body?.cancel().catch(() => undefined)
        return null
      }
      const expectedBytes = last - start + 1
      const contentLength = response.headers.get('content-length')
      if (contentLength !== null && Number(contentLength) !== expectedBytes ||
        partial && response.headers.get('content-range') !== `bytes ${start}-${last}/${asset.size}`) {
        await response.body.cancel().catch(() => undefined)
        return null
      }
      let transferred = 0
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          transferred += chunk.byteLength
          if (transferred > expectedBytes) throw new RangeError('Sanity returned more bytes than requested.')
          controller.enqueue(chunk)
        },
        flush() {
          if (transferred !== expectedBytes) throw new Error('Sanity returned a truncated asset response.')
        },
      }))
      const result = {
        ...metadata(asset), body, start, end: last,
      }
      return result
    },
    async delete(_key) {
      // Content Lake can deduplicate asset IDs and assets can also be referenced outside aonida.
      // Deleting an aonida reference therefore never proves ownership of the Sanity object.
    },
  }
}

type Delivery = NonNullable<ContentAPIOptions['publicMediaUrl']>
type SanityPublicMediaUrl = (resource: Parameters<Delivery>[0], asset?: Parameters<Delivery>[1], framing?: MediaFraming) => string | undefined

/** Build a public URL resolver for explicitly public Sanity-backed assets. Dataset CDN URLs are public even for private datasets. */
export function createSanityPublicMediaUrl(options: {
  readonly storageId: string
  readonly projectId: string
  readonly dataset: string
  readonly imageWidth?: number
  readonly imageQuality?: number
}): SanityPublicMediaUrl {
  const projectId = requiredName(options.projectId, 'projectId', /^[a-z0-9]{1,32}$/)
  const dataset = requiredName(options.dataset, 'dataset', /^[a-z0-9][a-z0-9_-]{0,63}$/)
  if (options.imageWidth !== undefined && (!Number.isSafeInteger(options.imageWidth) || options.imageWidth < 1 || options.imageWidth > 4096)) throw new RangeError('imageWidth must be from 1 to 4096.')
  if (options.imageQuality !== undefined && (!Number.isSafeInteger(options.imageQuality) || options.imageQuality < 1 || options.imageQuality > 100)) throw new RangeError('imageQuality must be from 1 to 100.')
  return (_resource, asset, framing) => {
    if (!asset || asset.storage !== options.storageId || !isSanityAssetId(asset.objectKey)) return undefined
    const match = /^(image|file)-([a-zA-Z0-9]+)-(.+)$/.exec(asset.objectKey)
    if (!match) return undefined
    const [, kind, assetHash, imageTail] = match
    if (kind === 'image') {
      const dimensions = /^(\d+x\d+)-([a-z0-9]+)$/i.exec(imageTail!)
      if (!dimensions) return undefined
      const url = new URL(`https://cdn.sanity.io/images/${projectId}/${dataset}/${assetHash}-${dimensions[1]}.${dimensions[2]}`)
      if (framing) {
        const [width, height] = dimensions[1]!.split('x').map(Number)
        if (!width || !height || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return undefined
        const rect = mediaCropPixels(width, height, resolveMediaCrop(width, height, framing))
        url.searchParams.set('rect', [rect.left, rect.top, rect.width, rect.height].join(','))
      }
      if (options.imageWidth) url.searchParams.set('w', String(options.imageWidth))
      if (options.imageQuality) url.searchParams.set('q', String(options.imageQuality))
      return url.href
    }
    if (!/^[a-z0-9]+$/i.test(imageTail!)) return undefined
    return `https://cdn.sanity.io/files/${projectId}/${dataset}/${assetHash}.${imageTail}`
  }
}

function validAsset(value: SanityAssetDocument): boolean {
  return (value._type === 'sanity.imageAsset' || value._type === 'sanity.fileAsset') && Number.isSafeInteger(value.size) && value.size > 0
}
function parseAssetDocument(value: unknown): SanityAssetDocument | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const asset = value as Record<string, unknown>
  if (typeof asset._id !== 'string' || (asset._type !== 'sanity.imageAsset' && asset._type !== 'sanity.fileAsset') ||
    typeof asset.url !== 'string' || typeof asset.size !== 'number' ||
    asset.originalFilename !== undefined && typeof asset.originalFilename !== 'string' ||
    asset.mimeType !== undefined && typeof asset.mimeType !== 'string' ||
    asset._createdAt !== undefined && typeof asset._createdAt !== 'string') return null
  return {
    _id: asset._id, _type: asset._type, url: asset.url, size: asset.size,
    ...(typeof asset.originalFilename === 'string' ? { originalFilename: asset.originalFilename } : {}),
    ...(typeof asset.mimeType === 'string' ? { mimeType: asset.mimeType } : {}),
    ...(typeof asset._createdAt === 'string' ? { _createdAt: asset._createdAt } : {}),
  }
}
function validAssetUrl(value: string, projectId: string, dataset: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'cdn.sanity.io' && !url.username && !url.password && !url.search && !url.hash &&
      (url.pathname.startsWith(`/images/${projectId}/${dataset}/`) || url.pathname.startsWith(`/files/${projectId}/${dataset}/`))
  } catch { return false }
}
function isSanityAssetId(value: string): boolean { return /^(?:image-[a-zA-Z0-9]+-\d+x\d+-[a-z0-9]+|file-[a-zA-Z0-9]+-[a-z0-9]+)$/i.test(value) }
function mimeFromAssetId(key: string): string {
  const extension = key.split('-').at(-1)?.toLowerCase() ?? ''
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
}
function validMime(value: string | undefined): value is string { return typeof value === 'string' && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(value) }
function safeFilename(value: string): string {
  const leaf = value.replaceAll('\\', '/').split('/').at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return (leaf && leaf !== '.' && leaf !== '..' ? leaf : 'asset.bin').slice(0, 180)
}
function requiredName(value: string, field: string, pattern: RegExp): string {
  if (!pattern.test(value)) throw new TypeError(`Sanity ${field} is invalid.`)
  return value
}
function validDate(value?: string): string | undefined {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined
}

import { mediaSourceVersion, sameMediaSource } from './source-version.js'
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { imageMeta } from 'image-meta'
import type { StorageAdapter, StorageObjectMetadata } from 'aonida/storage'
import type { MediaFileDetails } from './catalog.js'

const MAX_IMAGE_METADATA_READ_BYTES = 2 * 1024 * 1024
const MAX_RESTRICTED_BLOCK_BYTES = 128 * 1024
const MAX_ICC_BYTES = 1024 * 1024
const EXTRACTOR_VERSION = 'aonida-media-metadata/1; image-meta/0.3.1; mediabunny/1.66.5'

export interface MediaMetadataWarning {
  readonly code: 'range-unavailable' | 'read-failed' | 'read-limit' | 'malformed' | 'unsupported' | 'source-changed'
  readonly sourceVersion: string
  readonly extractorVersion: string
}

export interface MediaFieldProvenance {
  readonly source: 'image-meta' | 'image-container' | 'mediabunny' | 'wave-header'
  readonly unit?: 'pixels' | 'seconds' | 'orientation' | 'channels' | 'tracks' | 'hertz' | 'sha256'
}

/** Private stored diagnostics. Never include this value in catalog, stat, or delivery responses. */
export interface MediaInspection {
  readonly sourceVersion: string
  readonly extractorVersion: string
  readonly fields: Readonly<Record<string, MediaFieldProvenance>>
  readonly warnings: readonly MediaMetadataWarning[]
  readonly encodedDimensions?: { readonly width: number; readonly height: number }
  readonly raw?: { readonly exifBase64?: string; readonly xmpBase64?: string }
}

export interface StoredMediaFileDetails extends MediaFileDetails {
  readonly renditionKey?: string
  readonly inspection?: MediaInspection
}

export interface MediaInspectionResult {
  readonly details: Partial<MediaFileDetails>
  readonly inspection: MediaInspection
}

export async function inspectStoredMedia(adapter: StorageAdapter, source: StorageObjectMetadata, mime: string,
  signal?: AbortSignal): Promise<MediaInspectionResult> {
  const result = mime.startsWith('image/')
    ? await inspectStoredImage(adapter, source, mime, signal)
    : await (await import('./inspect.js')).inspectStoredAudioVideo(adapter, source, signal)
  const current = await adapter.stat(source.key).catch(() => null)
  if (sameMediaSource(source, current)) return result
  return staleMediaInspection(result.inspection)
}

export function staleMediaInspection(previous: MediaInspection): MediaInspectionResult {
  return {
    details: {},
    inspection: {
      sourceVersion: previous.sourceVersion,
      extractorVersion: previous.extractorVersion,
      fields: {},
      warnings: [...previous.warnings, { code: 'source-changed', sourceVersion: previous.sourceVersion, extractorVersion: previous.extractorVersion }],
    },
  }
}

export async function inspectStoredImage(adapter: StorageAdapter, source: StorageObjectMetadata, mime: string,
  signal?: AbortSignal): Promise<MediaInspectionResult> {
  const version = mediaSourceVersion(source)
  const fields: Record<string, MediaFieldProvenance> = {}
  const warnings: MediaMetadataWarning[] = []
  const warn = (code: MediaMetadataWarning['code']) => warnings.push({ code, sourceVersion: version, extractorVersion: EXTRACTOR_VERSION })
  const empty = (): MediaInspectionResult => ({
    details: {}, inspection: { sourceVersion: version, extractorVersion: EXTRACTOR_VERSION, fields, warnings },
  })
  if (!adapter.capabilities.rangeReads) { warn('range-unavailable'); return empty() }
  if (!Number.isSafeInteger(source.size) || source.size <= 0) { warn('malformed'); return empty() }
  if (signal?.aborted) { warn('read-failed'); return empty() }

  const readSize = Math.min(source.size, MAX_IMAGE_METADATA_READ_BYTES)
  let bytes: Uint8Array
  try {
    const ranged = await adapter.get({ key: source.key, start: 0, end: readSize - 1 })
    if (!ranged || ranged.start !== 0 || ranged.end !== readSize - 1) { warn('read-failed'); return empty() }
    const reader = ranged.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    const abort = () => { void reader.cancel(signal?.reason).catch(() => undefined) }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      while (true) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Metadata extraction cancelled.', 'AbortError')
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > readSize || total > MAX_IMAGE_METADATA_READ_BYTES) { warn('read-limit'); break }
        chunks.push(value)
      }
    } finally {
      signal?.removeEventListener('abort', abort)
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
    if (total !== readSize) { warn('read-failed'); return empty() }
    bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  } catch {
    warn(signal?.aborted ? 'read-failed' : 'read-failed')
    return empty()
  }

  try {
    const metadata = imageMeta(bytes)
    if (metadata.type && !expectedImageType(mime, metadata.type)) { warn('unsupported'); return empty() }
    const orientation = metadata.orientation !== undefined && metadata.orientation >= 1 && metadata.orientation <= 8
      ? metadata.orientation : undefined
    const encodedWidth = positiveInteger(metadata.width)
    const encodedHeight = positiveInteger(metadata.height)
    const swapsAxes = orientation !== undefined && orientation >= 5 && orientation <= 8
    const width = swapsAxes ? encodedHeight : encodedWidth
    const height = swapsAxes ? encodedWidth : encodedHeight
    const blocks = extractContainerMetadata(bytes, mime)
    for (const code of blocks.warnings) warn(code)
    const profileId = blocks.icc ? createHash('sha256').update(blocks.icc).digest('hex') : undefined
    if (width !== undefined) fields.width = { source: 'image-meta', unit: 'pixels' }
    if (height !== undefined) fields.height = { source: 'image-meta', unit: 'pixels' }
    if (orientation !== undefined) fields.orientation = { source: 'image-meta', unit: 'orientation' }
    if (metadata.type) fields.format = { source: 'image-meta' }
    if (profileId) fields.colorProfileId = { source: 'image-container', unit: 'sha256' }
    const details = {
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(orientation !== undefined ? { orientation } : {}),
      ...(typeof metadata.type === 'string' ? { format: metadata.type.slice(0, 40) } : {}),
      ...(profileId ? { colorProfileId: profileId } : {}),
    } satisfies Partial<MediaFileDetails>
    return {
      details,
      inspection: {
        sourceVersion: version,
        extractorVersion: EXTRACTOR_VERSION,
        fields,
        warnings,
        ...(encodedWidth !== undefined && encodedHeight !== undefined ? { encodedDimensions: { width: encodedWidth, height: encodedHeight } } : {}),
        ...(blocks.exif || blocks.xmp ? { raw: {
          ...(blocks.exif ? { exifBase64: blocks.exif.toString('base64') } : {}),
          ...(blocks.xmp ? { xmpBase64: blocks.xmp.toString('base64') } : {}),
        } } : {}),
      },
    }
  } catch {
    warn('malformed')
    return empty()
  }
}

export function withInspection(details: MediaFileDetails, inspection: MediaInspection): StoredMediaFileDetails {
  return Object.freeze({ ...details, inspection })
}

export function publicMediaFile(details: StoredMediaFileDetails | MediaFileDetails | null | undefined): MediaFileDetails | null {
  if (!details) return null
  const { inspection: _inspection, renditionKey: _renditionKey, ...safe } = details as StoredMediaFileDetails
  return safe
}

export function mediaInspection(details: StoredMediaFileDetails | MediaFileDetails | null | undefined): MediaInspection | null {
  return details && 'inspection' in details ? details.inspection ?? null : null
}

function expectedImageType(mime: string, type: string): boolean {
  if (mime === 'image/jpeg') return type === 'jpeg' || type === 'jpg'
  return type === mime.slice('image/'.length)
}

function positiveInteger(value: number | undefined): number | undefined {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : undefined
}

function extractContainerMetadata(bytes: Uint8Array, mime: string) {
  if (mime === 'image/jpeg') return extractJpegMetadata(bytes)
  if (mime === 'image/png') return extractPngMetadata(bytes)
  if (mime === 'image/webp') return extractWebpMetadata(bytes)
  return { exif: undefined, xmp: undefined, icc: undefined, warnings: ['unsupported'] as MediaMetadataWarning['code'][] }
}

function extractJpegMetadata(bytes: Uint8Array) {
  let exif: Buffer | undefined, xmp: Buffer | undefined
  const profiles: Array<{ index: number; count: number; data: Buffer }> = []
  const warnings: MediaMetadataWarning['code'][] = []
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (marker === undefined || marker === 0xda || marker === 0xd9) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) { warnings.push('malformed'); break }
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!
    if (length < 2 || offset + length > bytes.length) { warnings.push('malformed'); break }
    const data = Buffer.from(bytes.subarray(offset + 2, offset + length))
    if (marker === 0xe1 && data.subarray(0, 6).equals(Buffer.from('Exif\0\0'))) exif = data.subarray(6)
    if (marker === 0xe1 && data.subarray(0, 29).equals(Buffer.from('http://ns.adobe.com/xap/1.0/\0'))) xmp = data.subarray(29)
    if (marker === 0xe2 && data.subarray(0, 12).equals(Buffer.from('ICC_PROFILE\0')) && data.length >= 14)
      profiles.push({ index: data[12]!, count: data[13]!, data: data.subarray(14) })
    offset += length
  }
  const icc = joinProfiles(profiles, warnings)
  return { exif: bounded(exif, warnings), xmp: bounded(xmp, warnings), icc, warnings }
}

function extractPngMetadata(bytes: Uint8Array) {
  let exif: Buffer | undefined, xmp: Buffer | undefined, icc: Buffer | undefined
  const warnings: MediaMetadataWarning['code'][] = []
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset)
    const type = ascii(bytes, offset + 4, 4)
    if (length === undefined || offset + 12 + length > bytes.length) { warnings.push('malformed'); break }
    const data = Buffer.from(bytes.subarray(offset + 8, offset + 8 + length))
    if (type === 'eXIf') exif = data
    if (type === 'iCCP') {
      const separator = data.indexOf(0)
      if (separator > 0 && data[separator + 1] === 0) {
        try { icc = inflateSync(data.subarray(separator + 2), { maxOutputLength: MAX_ICC_BYTES }) }
        catch { warnings.push('read-limit') }
      } else warnings.push('malformed')
    }
    if (type === 'iTXt' && data.subarray(0, 21).equals(Buffer.from('XML:com.adobe.xmp\0\0\0\0\0\0\0'))) xmp = data.subarray(21)
    offset += 12 + length
    if (type === 'IDAT' || type === 'IEND') break
  }
  return { exif: bounded(exif, warnings), xmp: bounded(xmp, warnings), icc, warnings }
}

function extractWebpMetadata(bytes: Uint8Array) {
  let exif: Buffer | undefined, xmp: Buffer | undefined, icc: Buffer | undefined
  const warnings: MediaMetadataWarning['code'][] = []
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const type = ascii(bytes, offset, 4)
    const length = readU32LE(bytes, offset + 4)
    if (length === undefined || offset + 8 + length > bytes.length) { warnings.push('malformed'); break }
    const data = Buffer.from(bytes.subarray(offset + 8, offset + 8 + length))
    if (type === 'EXIF') exif = data
    if (type === 'XMP ') xmp = data
    if (type === 'ICCP') icc = data.length <= MAX_ICC_BYTES ? data : undefined
    offset += 8 + length + (length % 2)
  }
  return { exif: bounded(exif, warnings), xmp: bounded(xmp, warnings), icc, warnings }
}

function joinProfiles(parts: readonly { index: number; count: number; data: Buffer }[], warnings: MediaMetadataWarning['code'][]): Buffer | undefined {
  if (!parts.length) return
  const count = parts[0]!.count
  if (!count || count > 64 || parts.length !== count || parts.some(part => part.count !== count) || new Set(parts.map(part => part.index)).size !== count) {
    warnings.push('malformed'); return
  }
  const ordered = [...parts].sort((a, b) => a.index - b.index)
  if (ordered.some((part, index) => part.index !== index + 1)) { warnings.push('malformed'); return }
  const size = ordered.reduce((total, part) => total + part.data.length, 0)
  if (size > MAX_ICC_BYTES) { warnings.push('read-limit'); return }
  return Buffer.concat(ordered.map(part => part.data))
}

function bounded(value: Buffer | undefined, warnings: MediaMetadataWarning['code'][]): Buffer | undefined {
  if (!value) return
  if (value.length > MAX_RESTRICTED_BLOCK_BYTES) { warnings.push('read-limit'); return }
  return value
}

function readU32BE(bytes: Uint8Array, offset: number): number | undefined {
  if (offset + 4 > bytes.length) return
  return bytes[offset]! * 0x1000000 + (bytes[offset + 1]! << 16) + (bytes[offset + 2]! << 8) + bytes[offset + 3]!
}
function readU32LE(bytes: Uint8Array, offset: number): number | undefined {
  if (offset + 4 > bytes.length) return
  return bytes[offset]! + (bytes[offset + 1]! << 8) + (bytes[offset + 2]! << 16) + bytes[offset + 3]! * 0x1000000
}
function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + length)))
}

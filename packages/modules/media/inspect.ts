import type { StorageAdapter, StorageObjectMetadata } from 'aonida/storage'
import type { MediaFileDetails } from './catalog.js'
import type { MediaFieldProvenance, MediaInspectionResult, MediaMetadataWarning } from './metadata.js'
import { mediaSourceVersion } from './source-version.js'

const MAX_METADATA_READ_BYTES = 2 * 1024 * 1024
const MAX_METADATA_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_METADATA_READS = 64
const EXTRACTOR_VERSION = 'aonida-media-metadata/1; mediabunny/1.66.5'

/** Reads bounded ranges through storage and keeps parser failures as structured diagnostics. */
export async function inspectStoredAudioVideo(adapter: StorageAdapter, source: StorageObjectMetadata,
  signal?: AbortSignal): Promise<MediaInspectionResult> {
  const version = mediaSourceVersion(source)
  const fields: Record<string, MediaFieldProvenance> = {}
  const warnings: MediaMetadataWarning[] = []
  const warn = (code: MediaMetadataWarning['code']) => {
    if (!warnings.some(warning => warning.code === code)) warnings.push({ code, sourceVersion: version, extractorVersion: EXTRACTOR_VERSION })
  }
  const empty = (): MediaInspectionResult => ({
    details: {}, inspection: { sourceVersion: version, extractorVersion: EXTRACTOR_VERSION, fields, warnings },
  })
  if (!adapter.capabilities.rangeReads) { warn('range-unavailable'); return empty() }
  if (!Number.isSafeInteger(source.size) || source.size <= 0) { warn('malformed'); return empty() }
  if (signal?.aborted) { warn('read-failed'); return empty() }
  const { Input, CustomSource, ALL_FORMATS } = await import('mediabunny')
  let totalRead = 0
  let reads = 0
  let prefix = new Uint8Array(0)
  const details: { -readonly [K in keyof MediaFileDetails]?: MediaFileDetails[K] } = {}
  const prefixRanges = new Map<number, Uint8Array>()
  const input = new Input({
    formats: ALL_FORMATS,
    source: new CustomSource({
      getSize: () => source.size,
      maxCacheSize: MAX_METADATA_READ_BYTES,
      prefetchProfile: 'none',
      read: async (start, end) => {
        const length = end - start
        if (++reads > MAX_METADATA_READS || length > MAX_METADATA_READ_BYTES || totalRead + length > MAX_METADATA_TOTAL_BYTES) {
          warn('read-limit')
          throw new Error('Media metadata inspection read limit reached.')
        }
        totalRead += length
        const ranged = await adapter.get({ key: source.key, start, end: end - 1 })
        if (!ranged || ranged.start !== start || ranged.end !== end - 1) {
          warn('read-failed')
          throw new Error('Media object changed or disappeared during metadata inspection.')
        }
        const reader = ranged.body.getReader()
        const result = new Uint8Array(length)
        let offset = 0
        const abort = () => { void reader.cancel(signal?.reason).catch(() => undefined) }
        signal?.addEventListener('abort', abort, { once: true })
        try {
          while (offset < length) {
            if (signal?.aborted) { warn('read-failed'); throw signal.reason ?? new DOMException('Metadata extraction cancelled.', 'AbortError') }
            const part = await reader.read()
            if (part.done) break
            if (offset + part.value.byteLength > length) { warn('malformed'); throw new Error('Storage returned an oversized byte range.') }
            result.set(part.value, offset)
            offset += part.value.byteLength
          }
        } finally {
          signal?.removeEventListener('abort', abort)
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
        if (offset !== length) { warn('read-failed'); throw new Error('Storage returned an incomplete byte range.') }
        if (start < 64 * 1024) {
          prefixRanges.set(start, result.subarray(0, Math.min(result.length, 64 * 1024 - start)).slice())
          const chunks: Uint8Array[] = []
          let cursor = 0
          for (const [rangeStart, chunk] of [...prefixRanges].sort(([a], [b]) => a - b)) {
            if (rangeStart > cursor) break
            const skip = Math.max(0, cursor - rangeStart)
            if (skip < chunk.length) { chunks.push(chunk.subarray(skip)); cursor += chunk.length - skip }
            if (cursor >= 64 * 1024) break
          }
          prefix = new Uint8Array(cursor)
          let prefixOffset = 0
          for (const chunk of chunks) { prefix.set(chunk, prefixOffset); prefixOffset += chunk.length }
        }
        return result
      },
    }),
  })
  try {
    if (signal?.aborted) { warn('read-failed'); return empty() }
    if (!await input.canRead()) { warn('unsupported'); return empty() }
    const format = (await input.getFormat()).name
    const video = await input.getPrimaryVideoTrack().catch(() => null)
    const audio = await input.getPrimaryAudioTrack().catch(() => null)
    const tracks = await input.getTracks().catch(() => { warn('malformed'); return [] })
    let duration = await input.getDurationFromMetadata().catch(() => { warn('malformed'); return null })
    const [rawWidth, rawHeight, rotation, videoCodec, audioCodec, channels, sampleRate] = await Promise.all([
      video?.getDisplayWidth().catch(() => undefined), video?.getDisplayHeight().catch(() => undefined),
      video?.getRotation().catch(() => undefined), video?.getCodec().catch(() => null), audio?.getCodec().catch(() => null),
      audio?.getNumberOfChannels().catch(() => undefined), audio?.getSampleRate().catch(() => undefined),
    ])
    const pcmDuration = audio && format.toLowerCase().includes('wav') ? wavePcmDuration(prefix, source.size) : undefined
    if (pcmDuration !== undefined) duration = pcmDuration
    const width = positiveInteger(rawWidth)
    const height = positiveInteger(rawHeight)
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
      details.duration = duration
      fields.duration = { source: pcmDuration === undefined ? 'mediabunny' : 'wave-header', unit: 'seconds' }
    }
    if (typeof format === 'string' && format) { details.format = format.slice(0, 100); fields.format = { source: 'mediabunny' } }
    if (width !== undefined) { details.width = width; fields.width = { source: 'mediabunny', unit: 'pixels' } }
    if (height !== undefined) { details.height = height; fields.height = { source: 'mediabunny', unit: 'pixels' } }
    if (typeof rotation === 'number' && [0, 90, 180, 270].includes(rotation)) { details.rotation = rotation; fields.rotation = { source: 'mediabunny', unit: 'orientation' } }
    if (videoCodec) { details.videoCodec = String(videoCodec).slice(0, 100); fields.videoCodec = { source: 'mediabunny' } }
    if (audioCodec) { details.audioCodec = String(audioCodec).slice(0, 100); fields.audioCodec = { source: 'mediabunny' } }
    if (typeof channels === 'number' && Number.isSafeInteger(channels) && channels > 0) { details.channels = channels; fields.channels = { source: 'mediabunny', unit: 'channels' } }
    if (typeof sampleRate === 'number' && Number.isSafeInteger(sampleRate) && sampleRate > 0) { details.sampleRate = sampleRate; fields.sampleRate = { source: 'mediabunny', unit: 'hertz' } }
    if (tracks.length > 0) { details.trackCount = tracks.length; fields.trackCount = { source: 'mediabunny', unit: 'tracks' } }
  } catch (error) {
    warn(error instanceof Error && error.message.includes('read limit') ? 'read-limit' : 'malformed')
  } finally {
    input.dispose()
  }
  return {
    details,
    inspection: { sourceVersion: version, extractorVersion: EXTRACTOR_VERSION, fields, warnings },
  }
}

function positiveInteger(value: number | undefined): number | undefined {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : undefined
}

function wavePcmDuration(bytes: Uint8Array, sourceSize: number): number | undefined {
  if (bytes.length < 44 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let format: number | undefined, blockAlign: number | undefined, sampleRate: number | undefined
  while (offset + 8 <= bytes.length) {
    const chunk = ascii(bytes, offset, 4)
    const length = view.getUint32(offset + 4, true)
    if (chunk === 'fmt ' && length >= 16 && offset + 24 <= bytes.length) {
      format = view.getUint16(offset + 8, true)
      blockAlign = view.getUint16(offset + 20, true)
      sampleRate = view.getUint32(offset + 12, true)
    }
    if (chunk === 'data') {
      const dataOffset = offset + 8
      if (format !== 1 || !blockAlign || !sampleRate || length % blockAlign !== 0 || dataOffset + length > sourceSize) return
      const frames = length / blockAlign
      const duration = frames / sampleRate
      return Number.isFinite(duration) && duration > 0 ? duration : undefined
    }
    offset += 8 + length + (length % 2)
  }
  return
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + length)))
}

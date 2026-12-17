import type { StorageAdapter } from "aonida/storage"
import type { MediaFileDetails } from './catalog.js'

const MAX_METADATA_READ_BYTES = 2 * 1024 * 1024
const MAX_METADATA_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_METADATA_READS = 64

/** Reads only bounded ranges through the adapter contract. Unsupported containers simply have unknown metadata. */
export async function inspectStoredAudioVideo(adapter: StorageAdapter, key: string, size: number): Promise<Pick<MediaFileDetails,
  'duration' | 'format' | 'rotation' | 'width' | 'height' | 'videoCodec' | 'audioCodec' | 'trackCount'>> {
  if (!adapter.capabilities.rangeReads || !Number.isSafeInteger(size) || size <= 0) return {}
  const { Input, CustomSource, ALL_FORMATS } = await import('mediabunny')
  let totalRead = 0
  let reads = 0
  const input = new Input({
    formats: ALL_FORMATS,
    source: new CustomSource({
      getSize: () => size,
      maxCacheSize: MAX_METADATA_READ_BYTES,
      prefetchProfile: 'none',
      read: async (start, end) => {
        const length = end - start
        if (++reads > MAX_METADATA_READS || length > MAX_METADATA_READ_BYTES || totalRead + length > MAX_METADATA_TOTAL_BYTES) {
          throw new Error('Media metadata inspection read limit reached.')
        }
        totalRead += length
        const ranged = await adapter.get({ key, start, end: end - 1 })
        if (!ranged) throw new Error('Media object disappeared during metadata inspection.')
        const reader = ranged.body.getReader()
        const result = new Uint8Array(length)
        let offset = 0
        try {
          while (offset < length) {
            const part = await reader.read()
            if (part.done) break
            const count = Math.min(part.value.byteLength, length - offset)
            result.set(part.value.subarray(0, count), offset)
            offset += count
          }
        } finally {
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
        if (offset !== length) throw new Error('Storage returned an incomplete byte range.')
        return result
      },
    }),
  })
  try {
    if (!await input.canRead()) return {}
    const format = (await input.getFormat()).name
    const [duration, tracks, video, audio] = await Promise.all([
      input.getDurationFromMetadata().catch(() => null),
      input.getTracks().catch(() => []),
      input.getPrimaryVideoTrack().catch(() => null),
      input.getPrimaryAudioTrack().catch(() => null),
    ])
    const [rawWidth, rawHeight, rotation, videoCodec, audioCodec] = await Promise.all([
      video?.getDisplayWidth().catch(() => undefined), video?.getDisplayHeight().catch(() => undefined),
      video?.getRotation().catch(() => undefined), video?.getCodec().catch(() => null), audio?.getCodec().catch(() => null),
    ])
    const width = typeof rawWidth === 'number' && Number.isSafeInteger(rawWidth) && rawWidth > 0 ? rawWidth : undefined
    const height = typeof rawHeight === 'number' && Number.isSafeInteger(rawHeight) && rawHeight > 0 ? rawHeight : undefined
    return {
      ...(typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? { duration } : {}),
      ...(typeof format === 'string' && format ? { format: format.slice(0, 100) } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(typeof rotation === 'number' && [0, 90, 180, 270].includes(rotation) ? { rotation } : {}),
      ...(videoCodec ? { videoCodec: String(videoCodec).slice(0, 100) } : {}),
      ...(audioCodec ? { audioCodec: String(audioCodec).slice(0, 100) } : {}),
      ...(tracks.length ? { trackCount: tracks.length } : {}),
    }
  } catch {
    // Container metadata is advisory. A valid uploaded original remains usable by the browser player.
    return {}
  } finally {
    input.dispose()
  }
}

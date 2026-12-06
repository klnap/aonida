import { OperationError } from '../errors.js'
import { imageMeta } from 'image-meta'
import { normalizeMediaFraming, resolveMediaCrop } from './framing.js'
import type { MediaFraming } from './framing.js'

const MAX_INPUT_BYTES = 25 * 1024 * 1024
const MAX_PIXELS = 20_000_000
const MAX_OUTPUT_EDGE = 4096
let processing = false

/** Explicit, non-destructive image export. The source bytes and asset record are never changed. */
export async function exportFramedImage(source: Blob, framing: MediaFraming, format: 'image/png' | 'image/jpeg' = 'image/png'): Promise<Blob> {
  if (processing) throw new OperationError('INVALID_OPERATION', 'Another image export is already running. Try again when it finishes.', { errorReason: 'imageExportBusy' })
  processing = true
  try { return await exportFramedImageLocked(source, framing, format) }
  finally { processing = false }
}

async function exportFramedImageLocked(source: Blob, framing: MediaFraming, format: 'image/png' | 'image/jpeg'): Promise<Blob> {
  if (source.size < 1 || source.size > MAX_INPUT_BYTES) throw new OperationError('INVALID_OPERATION', 'Image export accepts source files up to 25 MB.', { errorReason: 'imageExportSourceSize' })
  const bytes = new Uint8Array(await source.arrayBuffer())
  let metadata: ReturnType<typeof imageMeta>
  try { metadata = imageMeta(bytes) } catch { throw new OperationError('INVALID_OPERATION', 'The original image metadata is invalid or truncated.', { errorReason: 'imageExportInvalidSource' }) }
  if (!['jpeg', 'jpg', 'png'].includes(metadata.type ?? '')) throw new OperationError('INVALID_OPERATION', 'Framed export currently supports JPEG and PNG originals.', { errorReason: 'imageExportUnsupportedType' })
  const swapsAxes = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8
  const width = swapsAxes ? metadata.height : metadata.width
  const height = swapsAxes ? metadata.width : metadata.height
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
    throw new OperationError('INVALID_OPERATION', 'Image dimensions exceed the safe 20 megapixel processing limit.', { errorReason: 'imageExportPixelLimit' })
  }
  const [{ createJimp }, { default: jpeg }, { default: png }, cropPlugin, resizePlugin, buffer] = await Promise.all([
    import('@jimp/core'),
    import('@jimp/js-jpeg'),
    import('@jimp/js-png'),
    import('@jimp/plugin-crop'),
    import('@jimp/plugin-resize'),
    import('buffer'),
  ])
  const browserGlobals = globalThis as typeof globalThis & { Buffer?: typeof buffer.Buffer }
  browserGlobals.Buffer ??= buffer.Buffer
  const Jimp = createJimp({
    formats: [jpeg, png] as never,
    plugins: [cropPlugin.methods, resizePlugin.methods],
  })
  const image = await Jimp.fromBuffer(bytes, { exifRotate: true })
  const crop = resolveMediaCrop(image.bitmap.width, image.bitmap.height, normalizeMediaFraming(framing))
  const x = Math.max(0, Math.min(image.bitmap.width - 1, Math.round(crop.x * image.bitmap.width)))
  const y = Math.max(0, Math.min(image.bitmap.height - 1, Math.round(crop.y * image.bitmap.height)))
  const w = Math.max(1, Math.min(image.bitmap.width - x, Math.round(crop.width * image.bitmap.width)))
  const h = Math.max(1, Math.min(image.bitmap.height - y, Math.round(crop.height * image.bitmap.height)))
  image.crop({ x, y, w, h })
  const scale = Math.min(1, MAX_OUTPUT_EDGE / image.bitmap.width, MAX_OUTPUT_EDGE / image.bitmap.height)
  if (scale < 1) image.resize({ w: Math.max(1, Math.round(image.bitmap.width * scale)), h: Math.max(1, Math.round(image.bitmap.height * scale)) })
  const encode = image.getBuffer.bind(image) as (mime: string, options?: { quality: number }) => Promise<Uint8Array>
  const result = format === 'image/jpeg' ? await encode(format, { quality: 85 }) : await encode(format)
  return new Blob([new Uint8Array(result)], { type: format })
}

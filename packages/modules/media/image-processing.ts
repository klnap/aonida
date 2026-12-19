import { OperationError } from "aonida/errors"
import { imageMeta } from 'image-meta'
import { normalizeMediaFraming, resolveMediaCrop } from './framing.js'
import type { MediaFraming } from './framing.js'
import { applyMediaImageAdjustments, validateMediaRecipe } from './recipe.js'
import type { MediaImageRecipe } from './recipe.js'

const MAX_INPUT_BYTES = 25 * 1024 * 1024
const MAX_PIXELS = 20_000_000
const MAX_OUTPUT_EDGE = 4096
const THUMBNAIL_EDGE = 64
let processing = false

/** Explicit, non-destructive image export. The source bytes and asset record are never changed. */
export async function exportFramedImage(source: Blob, framing: MediaFraming, format: 'image/png' | 'image/jpeg' = 'image/png'): Promise<Blob> {
  if (processing) throw new OperationError('INVALID_OPERATION', 'Another image export is already running. Try again when it finishes.', { errorReason: 'imageExportBusy' })
  processing = true
  try { return await exportFramedImageLocked(source, framing, format) }
  finally { processing = false }
}

/** Re-encodes an untrusted JPEG or PNG as a 64px square around the selected focal point. */
export async function createImageThumbnail(source: Blob, focalPoint = { x: 0.5, y: 0.5 }): Promise<Blob> {
  const { bytes, metadata } = await readImageSource(source, 'thumbnail')
  const image = await decodeImage(bytes)
  const edge = Math.min(image.bitmap.width, image.bitmap.height)
  const crop = resolveMediaCrop(image.bitmap.width, image.bitmap.height, { aspectRatio: 1, focalPoint })
  image.crop({ x: Math.round(crop.x * image.bitmap.width), y: Math.round(crop.y * image.bitmap.height), w: edge, h: edge })
  image.resize({ w: THUMBNAIL_EDGE, h: THUMBNAIL_EDGE })
  const format = metadata.type === 'png' ? 'image/png' : 'image/jpeg'
  return encodeImage(image, format, format === 'image/jpeg' ? 78 : undefined)
}

export interface MediaProcessingOptions {
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: number) => void
}

/** Process an image in the browser with bounded decoded dimensions and explicit cancellation. */
export async function processImageInBrowser(source: Blob, recipeInput: MediaImageRecipe, options: MediaProcessingOptions = {}): Promise<Blob> {
  const recipe = validateMediaRecipe(recipeInput)
  if (recipe.kind !== 'image') throw new TypeError('An image recipe is required.')
  if (source.size < 1 || source.size > MAX_INPUT_BYTES) throw new OperationError('INVALID_OPERATION', 'Image processing accepts source files up to 25 MB.', { errorReason: 'imageExportSourceSize' })
  throwIfAborted(options.signal)
  options.onProgress?.(.05)
  throwIfAborted(options.signal)
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' }).catch(error => {
    throwIfAborted(options.signal)
    throw error
  })
  try {
    throwIfAborted(options.signal)
    const orientedWidth = recipe.rotation === 1 || recipe.rotation === 3 ? bitmap.height : bitmap.width
    const orientedHeight = recipe.rotation === 1 || recipe.rotation === 3 ? bitmap.width : bitmap.height
    if (orientedWidth * orientedHeight > MAX_PIXELS) throw new OperationError('INVALID_OPERATION', 'Image dimensions exceed the safe 20 megapixel processing limit.', { errorReason: 'imageExportPixelLimit' })
    const crop = recipe.crop ?? { x: 0, y: 0, width: 1, height: 1 }
    const sx = Math.min(orientedWidth - 1, Math.round(crop.x * orientedWidth))
    const sy = Math.min(orientedHeight - 1, Math.round(crop.y * orientedHeight))
    const cropWidth = Math.max(1, Math.min(orientedWidth - sx, Math.round(orientedWidth * crop.width)))
    const cropHeight = Math.max(1, Math.min(orientedHeight - sy, Math.round(orientedHeight * crop.height)))
    const requestedWidth = recipe.resize?.width ?? (recipe.resize?.height ? Math.round(cropWidth * recipe.resize.height / cropHeight) : cropWidth)
    const requestedHeight = recipe.resize?.height ?? Math.round(cropHeight * requestedWidth / cropWidth)
    const scale = Math.min(1, MAX_OUTPUT_EDGE / requestedWidth, MAX_OUTPUT_EDGE / requestedHeight)
    const outWidth = Math.max(1, Math.round(requestedWidth * scale))
    const outHeight = Math.max(1, Math.round(requestedHeight * scale))
    const oriented = makeCanvas(orientedWidth, orientedHeight)
    const orientedContext = oriented.getContext('2d')
    if (!orientedContext) throw new OperationError('INVALID_OPERATION', 'This browser cannot create a 2D image processing context.')
    orientedContext.save()
    orientedContext.translate(orientedWidth / 2, orientedHeight / 2)
    orientedContext.rotate((recipe.rotation ?? 0) * Math.PI / 2)
    orientedContext.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2)
    orientedContext.restore()
    const canvas = makeCanvas(outWidth, outHeight)
    const context = canvas.getContext('2d', { willReadFrequently: Boolean(recipe.brightness || recipe.contrast || recipe.saturation || recipe.exposure) })
    if (!context) throw new OperationError('INVALID_OPERATION', 'This browser cannot create a 2D image processing context.')
    const fitScale = recipe.resize?.width && recipe.resize.height && recipe.resize.fit !== 'contain'
      ? Math.max(outWidth / cropWidth, outHeight / cropHeight)
      : Math.min(outWidth / cropWidth, outHeight / cropHeight)
    const drawWidth = cropWidth * fitScale
    const drawHeight = cropHeight * fitScale
    // Mirror the selected region in output coordinates, after orientation and crop.
    context.translate(outWidth / 2, outHeight / 2)
    context.scale(recipe.flipHorizontal ? -1 : 1, recipe.flipVertical ? -1 : 1)
    context.drawImage(oriented, sx, sy, cropWidth, cropHeight, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight)
    throwIfAborted(options.signal)
    options.onProgress?.(.55)
    throwIfAborted(options.signal)
    applyColorAdjustments(context, outWidth, outHeight, recipe)
    throwIfAborted(options.signal)
    options.onProgress?.(.8)
    const result = await canvasBlob(canvas, recipe.output.format, recipe.output.quality, options.signal)
    throwIfAborted(options.signal)
    if (!result.size || result.type !== recipe.output.format) {
      throw new OperationError('INVALID_OPERATION', 'The browser could not encode the requested image format.')
    }
    options.onProgress?.(1)
    return result
  } catch (error) {
    throwIfAborted(options.signal)
    throw error
  } finally { bitmap.close() }
}

function makeCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  return canvas
}
function applyColorAdjustments(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, width: number, height: number, recipe: MediaImageRecipe) {
  if (recipe.brightness === undefined && recipe.contrast === undefined && recipe.saturation === undefined && recipe.exposure === undefined) return
  const image = context.getImageData(0, 0, width, height)
  applyMediaImageAdjustments(image.data, recipe)
  context.putImageData(image, 0, 0)
}
function throwIfAborted(signal?: AbortSignal): void { if (signal?.aborted) throw signal.reason ?? new DOMException('Processing cancelled.', 'AbortError') }
function canvasBlob(canvas: OffscreenCanvas | HTMLCanvasElement, type: string, quality?: number, signal?: AbortSignal): Promise<Blob> {
  throwIfAborted(signal)
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, ...(quality === undefined ? {} : { quality }) })
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new OperationError('INVALID_OPERATION', 'The browser could not encode the processed image.')), type, quality))
}

async function exportFramedImageLocked(source: Blob, framing: MediaFraming, format: 'image/png' | 'image/jpeg'): Promise<Blob> {
  const { bytes } = await readImageSource(source, 'framed')
  const image = await decodeImage(bytes)
  const crop = resolveMediaCrop(image.bitmap.width, image.bitmap.height, normalizeMediaFraming(framing))
  const x = Math.max(0, Math.min(image.bitmap.width - 1, Math.round(crop.x * image.bitmap.width)))
  const y = Math.max(0, Math.min(image.bitmap.height - 1, Math.round(crop.y * image.bitmap.height)))
  const w = Math.max(1, Math.min(image.bitmap.width - x, Math.round(crop.width * image.bitmap.width)))
  const h = Math.max(1, Math.min(image.bitmap.height - y, Math.round(crop.height * image.bitmap.height)))
  image.crop({ x, y, w, h })
  const scale = Math.min(1, MAX_OUTPUT_EDGE / image.bitmap.width, MAX_OUTPUT_EDGE / image.bitmap.height)
  if (scale < 1) image.resize({ w: Math.max(1, Math.round(image.bitmap.width * scale)), h: Math.max(1, Math.round(image.bitmap.height * scale)) })
  return encodeImage(image, format, format === 'image/jpeg' ? 85 : undefined)
}

async function readImageSource(source: Blob, operation: 'framed' | 'thumbnail') {
  if (source.size < 1 || source.size > MAX_INPUT_BYTES) throw new OperationError('INVALID_OPERATION', `${operation === 'framed' ? 'Image export' : 'Image processing'} accepts source files up to 25 MB.`, { errorReason: 'imageExportSourceSize' })
  const bytes = new Uint8Array(await source.arrayBuffer())
  let metadata: ReturnType<typeof imageMeta>
  try { metadata = imageMeta(bytes) } catch { throw new OperationError('INVALID_OPERATION', 'The original image metadata is invalid or truncated.', { errorReason: 'imageExportInvalidSource' }) }
  if (!['jpeg', 'jpg', 'png'].includes(metadata.type ?? '')) throw new OperationError('INVALID_OPERATION', `${operation === 'framed' ? 'Framed export currently' : 'Image processing'} supports JPEG and PNG originals.`, { errorReason: 'imageExportUnsupportedType' })
  const swapsAxes = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8
  const width = swapsAxes ? metadata.height : metadata.width
  const height = swapsAxes ? metadata.width : metadata.height
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
    throw new OperationError('INVALID_OPERATION', 'Image dimensions exceed the safe 20 megapixel processing limit.', { errorReason: 'imageExportPixelLimit' })
  }
  return { bytes, metadata }
}

async function decodeImage(bytes: Uint8Array) {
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
  return Jimp.fromBuffer(bytes, { exifRotate: true })
}

async function encodeImage(image: Awaited<ReturnType<typeof decodeImage>>,
  format: 'image/png' | 'image/jpeg', quality?: number) {
  const encode = image.getBuffer.bind(image) as (mime: string, options?: { quality: number }) => Promise<Uint8Array>
  const result = quality === undefined ? await encode(format) : await encode(format, { quality })
  return new Blob([new Uint8Array(result)], { type: format })
}

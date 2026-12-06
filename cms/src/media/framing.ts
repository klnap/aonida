export interface MediaCrop { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface MediaFocalPoint { readonly x: number; readonly y: number }
export interface MediaFraming { readonly crop?: MediaCrop; readonly focalPoint?: MediaFocalPoint; readonly aspectRatio?: number | null }

/** Coordinates are normalized to the oriented source: origin is top-left, and values are in [0, 1]. */
export function normalizeMediaFraming(value: unknown): MediaFraming {
  if (!isRecord(value)) throw new TypeError('Framing must be an object.')
  assertKeys(value, ['crop', 'focalPoint', 'aspectRatio'], 'framing')
  const result: { crop?: MediaCrop; focalPoint?: MediaFocalPoint; aspectRatio?: number | null } = {}
  if (Object.hasOwn(value, 'crop')) {
    const crop = value.crop
    if (!isRecord(crop)) throw new TypeError('Crop must be an object.')
    assertKeys(crop, ['x', 'y', 'width', 'height'], 'crop')
    const x = unit(crop.x, 'crop.x'), y = unit(crop.y, 'crop.y'), width = unit(crop.width, 'crop.width'), height = unit(crop.height, 'crop.height')
    if (width < 1e-6 || height < 1e-6 || x + width > 1 || y + height > 1) throw new TypeError('Crop dimensions must be at least one millionth of the source and remain inside it.')
    result.crop = { x, y, width, height }
  }
  if (Object.hasOwn(value, 'focalPoint')) {
    if (!isRecord(value.focalPoint)) throw new TypeError('Focal point must be an object.')
    assertKeys(value.focalPoint, ['x', 'y'], 'focalPoint')
    result.focalPoint = { x: unit(value.focalPoint.x, 'focalPoint.x'), y: unit(value.focalPoint.y, 'focalPoint.y') }
    if (result.crop && (result.focalPoint.x < result.crop.x || result.focalPoint.x > result.crop.x + result.crop.width || result.focalPoint.y < result.crop.y || result.focalPoint.y > result.crop.y + result.crop.height)) throw new TypeError('Focal point must remain inside the crop region.')
  }
  if (Object.hasOwn(value, 'aspectRatio')) {
    const ratio = value.aspectRatio
    if (ratio !== null && (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0.01 || ratio > 100)) throw new TypeError('Aspect ratio must be null or a finite number between 0.01 and 100.')
    result.aspectRatio = ratio as number | null
  }
  return result
}

/** Resolves the source rectangle shared by image and video previews without modifying the source. */
export function resolveMediaCrop(sourceWidth: number, sourceHeight: number, framing: MediaFraming = {}): MediaCrop {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) throw new TypeError('Source dimensions must be positive finite numbers.')
  const normalized = normalizeMediaFraming(framing)
  if (normalized.crop) return normalized.crop
  if (!normalized.aspectRatio) return { x: 0, y: 0, width: 1, height: 1 }
  const sourceRatio = sourceWidth / sourceHeight
  const width = sourceRatio > normalized.aspectRatio ? normalized.aspectRatio / sourceRatio : 1
  const height = sourceRatio > normalized.aspectRatio ? 1 : sourceRatio / normalized.aspectRatio
  const focal = normalized.focalPoint ?? { x: 0.5, y: 0.5 }
  return {
    x: clampToRange(focal.x - width / 2, 1 - width),
    y: clampToRange(focal.y - height / 2, 1 - height),
    width,
    height,
  }
}

/** CSS percentages for positioning a full source within a wrapper clipped to a resolved crop. */
export function mediaCropStyle(crop: MediaCrop): { readonly left: string; readonly top: string; readonly width: string; readonly height: string } {
  const normalized = normalizeMediaFraming({ crop }).crop!
  return {
    left: `${(-normalized.x / normalized.width * 100).toFixed(4)}%`,
    top: `${(-normalized.y / normalized.height * 100).toFixed(4)}%`,
    width: `${(100 / normalized.width).toFixed(4)}%`,
    height: `${(100 / normalized.height).toFixed(4)}%`,
  }
}

function unit(value: unknown, name: string): number { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new TypeError(`${name} must be a finite number between 0 and 1.`); return value }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function clampToRange(value: number, max: number): number { return Math.min(max, Math.max(0, value)) }
function assertKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void { for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new TypeError(`${label} contains unsupported key "${key}".`) }

/** Shared, provider-independent description of a non-destructive media export. */
export type MediaOutputFormat = 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm' | 'audio/mpeg' | 'audio/mp4' | 'audio/webm' | 'audio/wav'

/** A crop in normalized coordinates after source orientation has been applied. */
export interface MediaRecipeCrop {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MediaImageRecipe {
  readonly kind: 'image'
  readonly crop?: MediaRecipeCrop
  /** Clockwise quarter turns, normalized to 0–3. */
  readonly rotation?: 0 | 1 | 2 | 3
  readonly flipHorizontal?: boolean
  readonly flipVertical?: boolean
  readonly resize?: { readonly width?: number; readonly height?: number; readonly fit: 'contain' | 'cover' }
  /** Neutral value is 1. Supported range is 0–2. */
  readonly brightness?: number
  /** Neutral value is 1. Supported range is 0–2. */
  readonly contrast?: number
  /** Neutral value is 1. Supported range is 0–2. */
  readonly saturation?: number
  /** Exposure adjustment in stops, supported range is -5–5. */
  readonly exposure?: number
  readonly output: { readonly format: 'image/jpeg' | 'image/png' | 'image/webp'; readonly quality?: number }
}

export interface MediaVideoRecipe {
  readonly kind: 'video'
  /** Start-inclusive, end-exclusive time range in seconds on the presentation timeline. */
  readonly trim?: { readonly start: number; readonly end: number }
  readonly crop?: MediaRecipeCrop
  readonly rotation?: 0 | 1 | 2 | 3
  readonly flipHorizontal?: boolean
  readonly flipVertical?: boolean
  readonly resize?: { readonly width?: number; readonly height?: number; readonly fit: 'contain' | 'cover' }
  readonly brightness?: number
  readonly contrast?: number
  readonly saturation?: number
  readonly exposure?: number
  readonly mute?: boolean
  /** Linear gain multiplier. Neutral value is 1; supported range is 0–8. */
  readonly gain?: number
  readonly fadeIn?: number
  readonly fadeOut?: number
  readonly output: {
    readonly format: 'video/mp4' | 'video/webm'
    readonly quality?: number
    readonly bitrate?: number
    readonly frameRate?: number
    readonly width?: number
    readonly height?: number
  }
}

export interface MediaAudioRecipe {
  readonly kind: 'audio'
  /** Start-inclusive, end-exclusive time range in seconds on the presentation timeline. */
  readonly trim?: { readonly start: number; readonly end: number }
  readonly mute?: boolean
  /** Linear gain multiplier. Neutral value is 1; supported range is 0–8. */
  readonly gain?: number
  readonly fadeIn?: number
  readonly fadeOut?: number
  /** Target integrated loudness in LUFS. */
  readonly normalizeLoudness?: number
  readonly output: {
    readonly format: 'audio/mpeg' | 'audio/mp4' | 'audio/webm' | 'audio/wav'
    readonly quality?: number
    readonly bitrate?: number
    readonly sampleRate?: number
    readonly channels?: number
  }
}

export type MediaRecipe = MediaImageRecipe | MediaVideoRecipe | MediaAudioRecipe

export interface MediaRecipeOutputMetadata {
  readonly kind: MediaRecipe['kind']
  readonly contentType: MediaOutputFormat
  readonly size: number
  readonly width?: number
  readonly height?: number
  readonly duration?: number
  readonly videoCodec?: string
  readonly audioCodec?: string
  readonly sampleRate?: number
  readonly channels?: number
}

/**
 * Validates untrusted recipe data and returns a fresh, canonical recipe.
 * Processing order is fixed across engines: trim, orient, crop, flip, resize,
 * color adjustments, then audio operations and output encoding. Exposure is
 * applied in linear light before contrast and saturation; UI previews must
 * follow that ordering. Crop coordinates are normalized to the oriented frame.
 */
export function validateMediaRecipe(value: unknown): MediaRecipe {
  const input = record(value, 'recipe')
  const kind = input.kind
  const output = record(input.output, 'output')
  if (kind === 'image') {
    keys(input, ['kind', 'crop', 'rotation', 'flipHorizontal', 'flipVertical', 'resize', 'brightness', 'contrast', 'saturation', 'exposure', 'output'], 'image recipe')
    keys(output, ['format', 'quality'], 'image output')
    const format = choice(output.format, ['image/jpeg', 'image/png', 'image/webp'] as const, 'output.format')
    return {
      kind,
      ...(input.crop !== undefined ? { crop: crop(input.crop) } : {}),
      ...(input.rotation !== undefined ? { rotation: integer(input.rotation, 0, 3, 'rotation') as 0 | 1 | 2 | 3 } : {}),
      ...bools(input),
      ...(input.resize !== undefined ? { resize: resize(input.resize) } : {}),
      ...adjustments(input),
      output: { format, ...(output.quality !== undefined ? { quality: number(output.quality, 0, 1, 'output.quality') } : {}) },
    }
  }
  if (kind === 'video' || kind === 'audio') {
    keys(input, kind === 'video'
      ? ['kind', 'trim', 'crop', 'rotation', 'flipHorizontal', 'flipVertical', 'resize', 'brightness', 'contrast', 'saturation', 'exposure', 'mute', 'gain', 'fadeIn', 'fadeOut', 'output']
      : ['kind', 'trim', 'mute', 'gain', 'fadeIn', 'fadeOut', 'normalizeLoudness', 'output'], `${kind} recipe`)
    keys(output, kind === 'video' ? ['format', 'quality', 'bitrate', 'frameRate', 'width', 'height'] : ['format', 'quality', 'bitrate', 'sampleRate', 'channels'], `${kind} output`)
    const trimValue = input.trim === undefined ? undefined : trim(input.trim)
    const gainValue = input.gain === undefined ? undefined : number(input.gain, 0, 8, 'gain')
    const fadeIn = input.fadeIn === undefined ? undefined : number(input.fadeIn, 0, 3600, 'fadeIn')
    const fadeOut = input.fadeOut === undefined ? undefined : number(input.fadeOut, 0, 3600, 'fadeOut')
    if (trimValue && fadeIn !== undefined && fadeIn > trimValue.end - trimValue.start || trimValue && fadeOut !== undefined && fadeOut > trimValue.end - trimValue.start) {
      throw new TypeError('Fade duration cannot exceed the selected trim duration.')
    }
    const base = {
      ...(trimValue ? { trim: trimValue } : {}),
      ...(input.mute !== undefined ? { mute: boolean(input.mute, 'mute') } : {}),
      ...(gainValue !== undefined ? { gain: gainValue } : {}),
      ...(fadeIn !== undefined ? { fadeIn } : {}),
      ...(fadeOut !== undefined ? { fadeOut } : {}),
      ...(output.quality !== undefined ? { quality: number(output.quality, 0, 1, 'output.quality') } : {}),
      ...(output.bitrate !== undefined ? { bitrate: integer(output.bitrate, 8_000, 100_000_000, 'output.bitrate') } : {}),
    }
    if (kind === 'audio') {
      const format = choice(output.format, ['audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/wav'] as const, 'output.format')
      return {
        kind,
        ...base,
        ...(input.normalizeLoudness !== undefined ? { normalizeLoudness: number(input.normalizeLoudness, -36, -5, 'normalizeLoudness') } : {}),
        output: {
          format,
          ...(base.quality !== undefined ? { quality: base.quality } : {}),
          ...(base.bitrate !== undefined ? { bitrate: base.bitrate } : {}),
          ...(output.sampleRate !== undefined ? { sampleRate: integer(output.sampleRate, 8_000, 384_000, 'output.sampleRate') } : {}),
          ...(output.channels !== undefined ? { channels: integer(output.channels, 1, 32, 'output.channels') } : {}),
        },
      }
    }
    const format = choice(output.format, ['video/mp4', 'video/webm'] as const, 'output.format')
    return {
      kind,
      ...base,
      ...(input.crop !== undefined ? { crop: crop(input.crop) } : {}),
      ...(input.rotation !== undefined ? { rotation: integer(input.rotation, 0, 3, 'rotation') as 0 | 1 | 2 | 3 } : {}),
      ...bools(input),
      ...(input.resize !== undefined ? { resize: resize(input.resize) } : {}),
      ...adjustments(input),
      output: {
        format,
        ...(base.quality !== undefined ? { quality: base.quality } : {}),
        ...(base.bitrate !== undefined ? { bitrate: base.bitrate } : {}),
        ...(output.frameRate !== undefined ? { frameRate: number(output.frameRate, 1, 240, 'output.frameRate') } : {}),
        ...(output.width !== undefined ? { width: integer(output.width, 1, 16_384, 'output.width') } : {}),
        ...(output.height !== undefined ? { height: integer(output.height, 1, 16_384, 'output.height') } : {}),
      },
    }
  }
  throw new TypeError('recipe.kind must be image, video or audio.')
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${name} must be an object.`)
  return value as Record<string, unknown>
}
function keys(value: Record<string, unknown>, allowed: readonly string[], name: string): void {
  const unexpected = Object.keys(value).find(key => !allowed.includes(key))
  if (unexpected) throw new TypeError(`${name} does not support "${unexpected}".`)
}
function number(value: unknown, min: number, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new TypeError(`${name} must be a finite number from ${min} to ${max}.`)
  return value
}
function integer(value: unknown, min: number, max: number, name: string): number {
  const parsed = number(value, min, max, name)
  if (!Number.isSafeInteger(parsed)) throw new TypeError(`${name} must be an integer.`)
  return parsed
}
function boolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean.`)
  return value
}
function choice<const T extends readonly string[]>(value: unknown, choices: T, name: string): T[number] {
  if (typeof value !== 'string' || !choices.includes(value)) throw new TypeError(`${name} is unsupported.`)
  return value as T[number]
}
function crop(value: unknown): MediaRecipeCrop {
  const input = record(value, 'crop')
  const x = number(input.x, 0, 1, 'crop.x')
  const y = number(input.y, 0, 1, 'crop.y')
  const width = number(input.width, Number.EPSILON, 1, 'crop.width')
  const height = number(input.height, Number.EPSILON, 1, 'crop.height')
  if (x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) throw new TypeError('Crop must remain inside the oriented source frame.')
  return { x, y, width, height }
}
function trim(value: unknown) {
  const input = record(value, 'trim')
  const start = number(input.start, 0, 86_400, 'trim.start')
  const end = number(input.end, 0, 86_400, 'trim.end')
  if (end <= start) throw new TypeError('trim.end must be greater than trim.start.')
  return { start, end }
}
function resize(value: unknown) {
  const input = record(value, 'resize')
  keys(input, ['width', 'height', 'fit'], 'resize')
  const fit = choice(input.fit, ['contain', 'cover'] as const, 'resize.fit')
  const width = input.width === undefined ? undefined : integer(input.width, 1, 16_384, 'resize.width')
  const height = input.height === undefined ? undefined : integer(input.height, 1, 16_384, 'resize.height')
  if (width === undefined && height === undefined) throw new TypeError('resize requires width or height.')
  return { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}), fit }
}
function bools(input: Record<string, unknown>) {
  return {
    ...(input.flipHorizontal !== undefined ? { flipHorizontal: boolean(input.flipHorizontal, 'flipHorizontal') } : {}),
    ...(input.flipVertical !== undefined ? { flipVertical: boolean(input.flipVertical, 'flipVertical') } : {}),
  }
}
function adjustments(input: Record<string, unknown>) {
  return {
    ...(input.brightness !== undefined ? { brightness: number(input.brightness, 0, 2, 'brightness') } : {}),
    ...(input.contrast !== undefined ? { contrast: number(input.contrast, 0, 2, 'contrast') } : {}),
    ...(input.saturation !== undefined ? { saturation: number(input.saturation, 0, 2, 'saturation') } : {}),
    ...(input.exposure !== undefined ? { exposure: number(input.exposure, -5, 5, 'exposure') } : {}),
  }
}

/** Apply the shared image color operations to decoded RGBA pixels in linear-light order. */
export function applyMediaImageAdjustments(data: Uint8ClampedArray, recipe: Pick<MediaImageRecipe, 'brightness' | 'contrast' | 'saturation' | 'exposure'>): void {
  if (recipe.brightness === undefined && recipe.contrast === undefined && recipe.saturation === undefined && recipe.exposure === undefined) return
  const exposure = 2 ** (recipe.exposure ?? 0)
  const brightness = recipe.brightness ?? 1
  const contrast = recipe.contrast ?? 1
  const saturation = recipe.saturation ?? 1
  for (let i = 0; i + 3 < data.length; i += 4) {
    let r = srgbToLinear(data[i]! / 255) * exposure
    let g = srgbToLinear(data[i + 1]! / 255) * exposure
    let b = srgbToLinear(data[i + 2]! / 255) * exposure
    r = (r * brightness - .5) * contrast + .5
    g = (g * brightness - .5) * contrast + .5
    b = (b * brightness - .5) * contrast + .5
    const luma = .2126 * r + .7152 * g + .0722 * b
    data[i] = Math.round(linearToSrgb(luma + (r - luma) * saturation) * 255)
    data[i + 1] = Math.round(linearToSrgb(luma + (g - luma) * saturation) * 255)
    data[i + 2] = Math.round(linearToSrgb(luma + (b - luma) * saturation) * 255)
  }
}

const srgbToLinear = (value: number) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
const linearToSrgb = (value: number) => { const v = Math.max(0, Math.min(1, value)); return v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055 }

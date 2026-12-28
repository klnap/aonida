import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMediaImageAdjustments, validateMediaRecipe } from '../../../modules/media/recipe.js'
import type { MediaRecipe } from '../../../modules/media/recipe.js'
import type { ServerMediaProcessControl, ServerMediaProcessor } from '../../../modules/media/processor.js'

export type { ServerMediaProcessControl, ServerMediaProcessor } from '../../../modules/media/processor.js'

const MAX_IMAGE_BYTES = 25 * 1024 * 1024
const MAX_AV_BYTES = 100 * 1024 * 1024
const MAX_OUTPUT_BYTES = 500 * 1024 * 1024
const MAX_IMAGE_PIXELS = 20_000_000
const MAX_VIDEO_PIXELS = 40_000_000
const PROCESS_TIMEOUT_MS = 5 * 60_000

export interface ServerMediaProcessingOptions {
  /** Absolute path to an administrator-provisioned FFmpeg executable. */
  readonly ffmpegPath: string
  /** Absolute path to its matching administrator-provisioned ffprobe executable. */
  readonly ffprobePath: string
}

/** Create an explicit server processor. Sharp is loaded only when an image is processed. */
export function createServerMediaProcessor(options: ServerMediaProcessingOptions): ServerMediaProcessor {
  const ffmpegPath = executablePath(options.ffmpegPath, 'ffmpegPath')
  const ffprobePath = executablePath(options.ffprobePath, 'ffprobePath')
  let busy = false
  const withSlot = async <T>(operation: () => Promise<T>): Promise<T> => {
    if (busy) throw new Error('The server media processor is at its single-job limit. Try again after the current job finishes.')
    busy = true
    try { return await operation() } finally { busy = false }
  }
  return {
    identity: 'aonida-sharp-ffmpeg-v1',
    async process(source, recipeInput, control = {}) {
      const recipe = validateMediaRecipe(recipeInput)
      if (!source.size) throw new RangeError('Media processing does not accept an empty source.')
      throwIfAborted(control.signal)
      control.onProgress?.(.02)
      return withSlot(() => recipe.kind === 'image' ? processImage(source, recipe, control) : processAudioVideo(source, recipe, { ffmpegPath, ffprobePath }, control))
    },
    async captureVideoPoster(source, time, control = {}) {
      if (!Number.isFinite(time) || time < 0 || time > 600) throw new RangeError('Poster capture time must be between 0 and 600 seconds.')
      if (!source.size || source.size > MAX_AV_BYTES) throw new RangeError('Poster capture accepts video files up to 100 MB.')
      throwIfAborted(control.signal)
      return withSlot(async () => {
        const directory = await mkdtemp(join(tmpdir(), 'aonida-media-'))
        try {
        const input = join(directory, 'source.bin'), output = join(directory, 'poster.jpg')
        await writeFile(input, new Uint8Array(await source.arrayBuffer()), { flag: 'wx', mode: 0o600 })
        const probe = parseProbe(await run(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height:stream_tags=rotate:stream_side_data=rotation', '-of', 'json', input], control.signal))
        if (!probe.hasVideo || !Number.isFinite(probe.duration) || time > probe.duration) throw new RangeError('Poster capture time exceeds the supported video source.')
        await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(time), '-i', input, '-frames:v', '1', '-vf', "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease", '-fs', '50000000', output], control.signal)
        return await readBoundedOutput(output, 'image/jpeg')
        } finally { await rm(directory, { recursive: true, force: true }) }
      })
    },
  }
}

async function processImage(source: Blob, recipe: Extract<MediaRecipe, { kind: 'image' }>, control: ServerMediaProcessControl): Promise<Blob> {
  if (source.size > MAX_IMAGE_BYTES) throw new RangeError('Image processing accepts source files up to 25 MB.')
  const { default: sharp } = await import('sharp')
  throwIfAborted(control.signal)
  const input = Buffer.from(await source.arrayBuffer())
  const options = { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error' as const }
  let pipeline = sharp(input, options)
  const metadata = await pipeline.metadata()
  if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_IMAGE_PIXELS) throw new RangeError('Image dimensions exceed the safe 20 megapixel processing limit.')
  control.onProgress?.(.12)

  throwIfAborted(control.signal)
  let region: { left: number; top: number; width: number; height: number } | undefined
  let width = metadata.width, height = metadata.height
  if (metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8) [width, height] = [height, width]
  if (recipe.rotation === 1 || recipe.rotation === 3) [width, height] = [height, width]
  if (recipe.crop) {
    const left = Math.min(width - 1, Math.round(recipe.crop.x * width))
    const top = Math.min(height - 1, Math.round(recipe.crop.y * height))
    const cropWidth = Math.max(1, Math.min(width - left, Math.round(recipe.crop.width * width)))
    const cropHeight = Math.max(1, Math.min(height - top, Math.round(recipe.crop.height * height)))
    region = { left, top, width: cropWidth, height: cropHeight }
    width = cropWidth; height = cropHeight
  }
  const targetWidth = recipe.resize?.width ?? (recipe.resize?.height ? Math.max(1, Math.round(width * recipe.resize.height / height)) : width)
  const targetHeight = recipe.resize?.height ?? (recipe.resize?.width ? Math.max(1, Math.round(height * recipe.resize.width / width)) : height)
  if (targetWidth * targetHeight > MAX_IMAGE_PIXELS) throw new RangeError('Image output exceeds the safe 20 megapixel processing limit.')

  // Separate encodes preserve the shared recipe order: orientation, rotation, crop, flips, resize, adjustments.
  let bytes = await pipeline.rotate().toBuffer()
  if (recipe.rotation) bytes = await sharp(bytes, options).rotate(recipe.rotation * 90).toBuffer()
  throwIfAborted(control.signal)
  if (region) bytes = await sharp(bytes, options).extract(region).toBuffer()
  if (recipe.flipHorizontal || recipe.flipVertical) {
    let flips = sharp(bytes, options)
    if (recipe.flipVertical) flips = flips.flip()
    if (recipe.flipHorizontal) flips = flips.flop()
    bytes = await flips.toBuffer()
  }
  if (recipe.resize) {
    bytes = await sharp(bytes, options).resize(targetWidth, targetHeight, {
      fit: recipe.resize.fit === 'cover' ? 'cover' : 'contain',
    }).toBuffer()
  }
  throwIfAborted(control.signal)
  control.onProgress?.(.65)
  if (recipe.brightness !== undefined || recipe.contrast !== undefined || recipe.saturation !== undefined || recipe.exposure !== undefined) {
    const raw = await sharp(bytes, options).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const pixels = new Uint8ClampedArray(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength)
    applyMediaImageAdjustments(pixels, recipe)
    bytes = await sharp(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), {
      raw: { width: raw.info.width, height: raw.info.height, channels: 4 },
    }).png().toBuffer()
  }
  let output = sharp(bytes, options)
  if (recipe.output.format === 'image/jpeg') output = output.jpeg({ quality: Math.round((recipe.output.quality ?? .85) * 100), mozjpeg: false })
  else if (recipe.output.format === 'image/webp') output = output.webp({ quality: Math.round((recipe.output.quality ?? .85) * 100) })
  else output = output.png()
  const result = await output.toBuffer()
  if (result.byteLength > MAX_OUTPUT_BYTES) throw new RangeError('The processed image exceeds the 500 MB output limit.')
  throwIfAborted(control.signal)
  control.onProgress?.(1)
  return new Blob([new Uint8Array(result)], { type: recipe.output.format })
}

async function processAudioVideo(source: Blob, recipe: Extract<MediaRecipe, { kind: 'audio' | 'video' }>, executables: ServerMediaProcessingOptions, control: ServerMediaProcessControl): Promise<Blob> {
  if (source.size > MAX_AV_BYTES) throw new RangeError(`${recipe.kind === 'video' ? 'Video' : 'Audio'} processing accepts source files up to 100 MB.`)
  const durationLimit = recipe.kind === 'video' ? 600 : 3600
  const directory = await mkdtemp(join(tmpdir(), 'aonida-media-'))
  try {
    const input = join(directory, 'source.bin')
    const extension = extensionFor(recipe.output.format)
    const output = join(directory, `rendition.${extension}`)
    await writeFile(input, new Uint8Array(await source.arrayBuffer()), { flag: 'wx', mode: 0o600 })
    const probeText = await run(executables.ffprobePath, [
      '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height:stream_tags=rotate:stream_side_data=rotation', '-of', 'json', input,
    ], control.signal)
    const probe = parseProbe(probeText)
    if (!Number.isFinite(probe.duration) || probe.duration <= 0 || probe.duration > durationLimit) throw new RangeError(`${recipe.kind} duration is unsupported.`)
    if (recipe.kind === 'video' && (!probe.hasVideo || !probe.width || !probe.height || probe.width * probe.height > MAX_VIDEO_PIXELS)) throw new RangeError('Video input dimensions exceed the safe 40 megapixel processing limit.')
    if (recipe.kind === 'audio' && !probe.hasAudio) throw new RangeError('The source has no audio stream.')
    if (recipe.kind === 'video' && !probe.hasAudio && (recipe.gain !== undefined || recipe.fadeIn !== undefined || recipe.fadeOut !== undefined)) throw new RangeError('The selected audio effect requires an audio stream.')
    const start = recipe.trim?.start ?? 0
    const end = recipe.trim?.end ?? probe.duration
    if (end > probe.duration + .05) throw new RangeError('The selected trim range exceeds the source duration.')
    control.onProgress?.(.12)
    // Input-side accurate seeking resets the selected segment's timeline to zero,
    // so trim-relative fades have the same meaning for audio and muxed video.
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y']
    if (start > 0) args.push('-ss', String(start))
    args.push('-i', input, '-t', String(end - start))
    let expectedVideo: { width: number; height: number } | undefined
    if (recipe.kind === 'video') {
      const filters = videoFilters(recipe, probe.width, probe.height)
      const sourceWidth = probe.width ?? 0, sourceHeight = probe.height ?? 0
      let outputSourceWidth = recipe.rotation === 1 || recipe.rotation === 3 ? sourceHeight : sourceWidth
      let outputSourceHeight = recipe.rotation === 1 || recipe.rotation === 3 ? sourceWidth : sourceHeight
      if (recipe.crop && outputSourceWidth && outputSourceHeight) {
        outputSourceWidth = Math.max(1, Math.round(outputSourceWidth * recipe.crop.width))
        outputSourceHeight = Math.max(1, Math.round(outputSourceHeight * recipe.crop.height))
      }
      expectedVideo = { width: outputSourceWidth, height: outputSourceHeight }
      if ((recipe.output.width || recipe.output.height || recipe.resize) && outputSourceWidth > 0 && outputSourceHeight > 0) {
        const targetWidth = recipe.output.width ?? recipe.resize?.width
        const targetHeight = recipe.output.height ?? recipe.resize?.height
        // Preserve explicit dimensions and round only the inferred axis to a chroma pair.
        const nearestEven = (pixels: number) => Math.max(2, 2 * Math.round(pixels / 2))
        const width = targetWidth ?? nearestEven(outputSourceWidth * (targetHeight ?? outputSourceHeight) / outputSourceHeight)
        const height = targetHeight ?? nearestEven(outputSourceHeight * (targetWidth ?? outputSourceWidth) / outputSourceWidth)
        if (width && height) {
          expectedVideo = { width, height }
          if (width * height > MAX_VIDEO_PIXELS) throw new RangeError('Video output dimensions exceed the safe 40 megapixel processing limit.')
          const fit = recipe.resize?.fit ?? 'contain'
          const mode = fit === 'cover' ? 'increase' : 'decrease'
          const resizeFilter = `scale=${width}:${height}:force_original_aspect_ratio=${mode}:force_divisible_by=2`
          const finish = fit === 'cover' ? `crop=${width}:${height}` : `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
          filters.push(resizeFilter, finish)
        }
      }
      if (expectedVideo.width % 2 !== 0 || expectedVideo.height % 2 !== 0) {
        throw new RangeError('Video output dimensions must be even.')
      }
      if (filters.length) args.push('-vf', filters.join(','))
      args.push('-map', '0:v:0')
      if (recipe.mute) args.push('-an')
      else if (probe.hasAudio) {
        args.push('-map', '0:a:0?')
        const audioFilters = audioFiltersFor(recipe, end - start)
        if (audioFilters.length) args.push('-af', audioFilters.join(','))
      }
      args.push('-c:v', recipe.output.format === 'video/mp4' ? 'libx264' : 'libvpx-vp9')
      if (!recipe.mute) args.push('-c:a', recipe.output.format === 'video/mp4' ? 'aac' : 'libopus')
      if (recipe.output.bitrate) args.push('-b:v', String(recipe.output.bitrate))
      else if (recipe.output.quality !== undefined) {
        args.push('-crf', String(Math.round((1 - recipe.output.quality) * 51)))
        if (recipe.output.format === 'video/webm') args.push('-b:v', '0')
      }
      if (recipe.output.frameRate) args.push('-r', String(recipe.output.frameRate))
      if (recipe.output.format === 'video/mp4') args.push('-movflags', '+faststart')
    } else {
      const audioFilters = audioFiltersFor(recipe, end - start)
      if (audioFilters.length) args.push('-af', audioFilters.join(','))
      args.push('-vn', '-map', recipe.mute ? '0:a:0?' : '0:a:0', '-c:a', audioCodec(recipe.output.format))
      if (recipe.output.bitrate) args.push('-b:a', String(recipe.output.bitrate))
      if (recipe.output.sampleRate) args.push('-ar', String(recipe.output.sampleRate))
      if (recipe.output.channels) args.push('-ac', String(recipe.output.channels))
    }
    args.push('-fs', String(MAX_OUTPUT_BYTES), output)
    await run(executables.ffmpegPath, args, control.signal)
    throwIfAborted(control.signal)
    control.onProgress?.(.9)
    const outputProbe = parseProbe(await run(executables.ffprobePath, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,sample_rate,channels', '-of', 'json', output], control.signal))
    if (!Number.isFinite(outputProbe.duration) || outputProbe.duration <= 0 || outputProbe.duration > end - start + .1) throw new Error('The encoded media output failed duration verification.')
    if (recipe.kind === 'video') {
      if (!outputProbe.hasVideo || outputProbe.videoCodec !== (recipe.output.format === 'video/mp4' ? 'h264' : 'vp9')) throw new Error('FFmpeg produced a video stream with an unexpected codec.')
      if (!expectedVideo || !expectedVideo.width || !expectedVideo.height ||
        outputProbe.width !== expectedVideo.width || outputProbe.height !== expectedVideo.height) {
        throw new Error('FFmpeg produced unexpected video dimensions.')
      }
      const expectedAudio = !recipe.mute && probe.hasAudio
      if (outputProbe.hasAudio !== expectedAudio || expectedAudio && outputProbe.audioCodec !== (recipe.output.format === 'video/mp4' ? 'aac' : 'opus')) throw new Error('FFmpeg produced an audio stream with an unexpected codec.')
    }
    if (recipe.kind === 'audio' && (!outputProbe.hasAudio || outputProbe.audioCodec !== codecName(audioCodec(recipe.output.format)))) throw new Error('FFmpeg produced an audio stream with an unexpected codec.')
    const result = await readBoundedOutput(output, recipe.output.format)
    control.onProgress?.(1)
    return result
  } finally { await rm(directory, { recursive: true, force: true }) }
}

function videoFilters(recipe: Extract<MediaRecipe, { kind: 'video' }>, width?: number, height?: number): string[] {
  const filters: string[] = []
  const quarterTurns = recipe.rotation ?? 0
  for (let turn = 0; turn < quarterTurns; turn++) filters.push('transpose=clock')
  const orientedWidth = width && height && quarterTurns % 2 ? height : width
  const orientedHeight = width && height && quarterTurns % 2 ? width : height
  if (recipe.crop && orientedWidth && orientedHeight) {
    const cropWidth = Math.min(orientedWidth, Math.max(1, Math.round(orientedWidth * recipe.crop.width)))
    const cropHeight = Math.min(orientedHeight, Math.max(1, Math.round(orientedHeight * recipe.crop.height)))
    const left = Math.min(orientedWidth - cropWidth, Math.round(orientedWidth * recipe.crop.x))
    const top = Math.min(orientedHeight - cropHeight, Math.round(orientedHeight * recipe.crop.y))
    filters.push(`crop=${cropWidth}:${cropHeight}:${left}:${top}`)
  }
  if (recipe.flipHorizontal) filters.push('hflip')
  if (recipe.flipVertical) filters.push('vflip')
  if (recipe.brightness !== undefined || recipe.contrast !== undefined || recipe.saturation !== undefined || recipe.exposure !== undefined) {
    const brightness = (recipe.brightness ?? 1) - 1
    const contrast = recipe.contrast ?? 1
    const saturation = recipe.saturation ?? 1
    filters.push(`eq=brightness=${brightness}:contrast=${contrast}:saturation=${saturation}`)
    if (recipe.exposure) filters.push(`eq=gamma=${2 ** -recipe.exposure}`)
  }
  return filters
}

function audioFiltersFor(recipe: Extract<MediaRecipe, { kind: 'audio' | 'video' }>, duration: number): string[] {
  const filters: string[] = []
  if (recipe.kind === 'video' && (recipe.gain === undefined || recipe.gain === 1) && recipe.fadeIn === undefined && recipe.fadeOut === undefined) return filters
  if (recipe.mute) filters.push('volume=0')
  else if (recipe.gain !== undefined && recipe.gain !== 1) filters.push(`volume=${recipe.gain}`)
  if (recipe.kind === 'audio' && recipe.normalizeLoudness !== undefined) filters.push(`loudnorm=I=${recipe.normalizeLoudness}`)
  if (recipe.fadeIn) filters.push(`afade=t=in:st=0:d=${recipe.fadeIn}`)
  if (recipe.fadeOut) filters.push(`afade=t=out:st=${Math.max(0, duration - (recipe.fadeOut ?? 0))}:d=${recipe.fadeOut}`)
  return filters
}

function audioCodec(format: Extract<MediaRecipe, { kind: 'audio' }>['output']['format']): string {
  if (format === 'audio/wav') return 'pcm_s16le'
  if (format === 'audio/mpeg') return 'libmp3lame'
  if (format === 'audio/mp4') return 'aac'
  return 'libopus'
}
function codecName(encoder: string): string {
  return ({ libx264: 'h264', 'libvpx-vp9': 'vp9', libopus: 'opus', aac: 'aac', libmp3lame: 'mp3', pcm_s16le: 'pcm_s16le' })[encoder] ?? encoder
}

function extensionFor(format: MediaRecipe['output']['format']): string {
  return ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/wav': 'wav' })[format]
}

async function readBoundedOutput(path: string, type: string): Promise<Blob> {
  const info = await stat(path)
  if (!info.isFile() || info.size < 1 || info.size > MAX_OUTPUT_BYTES) throw new RangeError('The processed output is empty or exceeds the 500 MB output limit.')
  return new Blob([new Uint8Array(await readFile(path))], { type })
}

function parseProbe(value: string): { duration: number; width?: number; height?: number; hasAudio: boolean; hasVideo: boolean; videoCodec?: string; audioCodec?: string } {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw new Error('ffprobe returned invalid metadata.') }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('ffprobe returned invalid metadata.')
  const root = parsed as { format?: { duration?: string }; streams?: readonly { codec_type?: string; codec_name?: string; width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: readonly { rotation?: number }[] }[] }
  const duration = Number(root.format?.duration)
  const video = root.streams?.find(stream => stream.codec_type === 'video')
  const audio = root.streams?.find(stream => stream.codec_type === 'audio')
  const sourceRotation = Number(video?.side_data_list?.find(entry => typeof entry.rotation === 'number')?.rotation ?? video?.tags?.rotate ?? 0)
  const rotation = Number.isFinite(sourceRotation) ? (Math.round(sourceRotation / 90) * 90 % 360 + 360) % 360 : 0
  const swapped = rotation === 90 || rotation === 270
  return {
    duration,
    hasAudio: Boolean(root.streams?.some(stream => stream.codec_type === 'audio')),
    hasVideo: Boolean(video),
    ...(video?.codec_name ? { videoCodec: video.codec_name } : {}),
    ...(audio?.codec_name ? { audioCodec: audio.codec_name } : {}),
    ...(video?.width ? { width: swapped ? video.height : video.width } : {}),
    ...(video?.height ? { height: swapped ? video.width : video.height } : {}),
  }
}

function executablePath(value: string, name: string): string {
  if (typeof value !== 'string' || value.length < 1 || !value.startsWith('/')) throw new TypeError(`${name} must be an absolute executable path.`)
  return value
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Processing cancelled.', 'AbortError')
}

function run(executable: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    let stdoutBytes = 0, stderrBytes = 0, settled = false, terminationError: Error | undefined
    const finish = (error?: Error, value = '') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value)
    }
    const terminate = (error: Error) => {
      if (settled || terminationError) return
      terminationError = error
      child.kill('SIGKILL')
    }
    const abort = () => terminate(signal?.reason instanceof Error ? signal.reason : new DOMException('Processing cancelled.', 'AbortError'))
    const timer = setTimeout(() => terminate(new Error('Media processing exceeded the five minute limit.')), PROCESS_TIMEOUT_MS)
    child.stdout.on('data', chunk => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > 1024 * 1024) { terminate(new Error('Media tool output exceeded its metadata limit.')); return }
      stdout.push(Buffer.from(chunk))
    })
    child.stderr.on('data', chunk => { if (stderrBytes < 64 * 1024) { const limited = Buffer.from(chunk).subarray(0, 64 * 1024 - stderrBytes); stderr.push(limited); stderrBytes += limited.byteLength } })
    child.once('error', error => finish(error))
    child.once('close', code => {
      const error = terminationError ?? (code === 0 ? undefined : new Error(Buffer.concat(stderr).toString('utf8').trim() || `${executable} exited with code ${code}.`))
      finish(error, Buffer.concat(stdout).toString('utf8'))
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

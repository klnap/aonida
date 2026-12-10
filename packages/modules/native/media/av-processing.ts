import type { MediaAudioRecipe, MediaVideoRecipe } from './recipe.js'
import { validateMediaRecipe } from './recipe.js'
import type { MediaProcessingOptions } from './image-processing.js'

const MAX_SOURCE_BYTES = 100 * 1024 * 1024
const MAX_VIDEO_SECONDS = 10 * 60
const MAX_OUTPUT_BYTES = 500 * 1024 * 1024

/** Transcode a browser-supported video rendition with Mediabunny and WebCodecs. */
export async function processVideoInBrowser(source: Blob, recipeInput: MediaVideoRecipe, options: MediaProcessingOptions = {}): Promise<Blob> {
  const recipe = validateMediaRecipe(recipeInput)
  if (recipe.kind !== 'video') throw new TypeError('A video recipe is required.')
  if (!source.size || source.size > MAX_SOURCE_BYTES) throw new RangeError('Video processing accepts source files up to 100 MB.')
  throwIfAborted(options.signal)
  options.onProgress?.(.02)
  const media = await import('mediabunny')
  const input = new media.Input({ source: new media.BlobSource(source), formats: media.ALL_FORMATS })
  let conversion: import('mediabunny').Conversion | undefined
  const abort = () => { void conversion?.cancel() }
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const video = await input.getPrimaryVideoTrack()
    if (!video) throw new Error('The selected file has no supported video track.')
    const audio = recipe.mute ? null : await input.getPrimaryAudioTrack()
    const inputDuration = await input.computeDuration(await input.getTracks())
    const start = recipe.trim?.start ?? 0
    const end = recipe.trim?.end ?? inputDuration
    if (!Number.isFinite(inputDuration) || inputDuration <= 0 || inputDuration > MAX_VIDEO_SECONDS || end > inputDuration + .05) throw new RangeError('Video duration is unsupported or the selected trim range exceeds it.')
    const rotation = ((recipe.rotation ?? 0) * 90) as 0 | 90 | 180 | 270
    if (recipe.flipVertical || recipe.brightness !== undefined || recipe.contrast !== undefined || recipe.saturation !== undefined || recipe.exposure !== undefined || recipe.gain !== undefined || recipe.fadeIn !== undefined || recipe.fadeOut !== undefined) {
      throw new Error('This browser processor supports trim, crop, rotate, resize and horizontal flip. The selected video effects are not available in this browser engine.')
    }
    const displayWidth = await video.getDisplayWidth()
    const displayHeight = await video.getDisplayHeight()
    const rotatedWidth = rotation % 180 ? displayHeight : displayWidth
    const rotatedHeight = rotation % 180 ? displayWidth : displayHeight
    const crop = recipe.crop
    const target = new media.BufferTarget()
    const format = recipe.output.format === 'video/mp4' ? new media.Mp4OutputFormat() : new media.WebMOutputFormat()
    const codec = recipe.output.format === 'video/mp4' ? 'avc' as const : 'vp9' as const
    const audioCodec = recipe.output.format === 'video/mp4' ? 'aac' as const : 'opus' as const
    const outputWidth = recipe.output.width ?? recipe.resize?.width ?? (crop ? Math.max(1, Math.round(rotatedWidth * crop.width)) : rotatedWidth)
    const outputHeight = recipe.output.height ?? recipe.resize?.height ?? (crop ? Math.max(1, Math.round(rotatedHeight * crop.height)) : rotatedHeight)
    if (outputWidth * outputHeight > 40_000_000) throw new RangeError('Video output exceeds the 40 megapixel safety limit.')
    const quality = new media.Quality({ quality: recipe.output.quality ?? .8, ...(recipe.output.bitrate ? { bitrate: recipe.output.bitrate } : {}) })
    if (!await media.canEncodeVideo(codec, { width: outputWidth, height: outputHeight, quality, ...(recipe.output.frameRate ? { frameRate: recipe.output.frameRate } : {}) })) throw new Error(`This browser cannot encode ${codec} at the selected output settings.`)
    if (audio && !await media.canEncodeAudio(audioCodec)) throw new Error(`This browser cannot encode ${audioCodec} audio.`)
    conversion = await media.Conversion.init({
      input,
      output: new media.Output({ format, target }),
      tracks: 'primary',
      trim: { start, end },
      copy: false,
      video: {
        codec, quality, width: outputWidth, height: outputHeight,
        fit: recipe.resize?.fit ?? 'contain', rotate: rotation,
        ...(recipe.flipHorizontal ? { flip: true } : {}),
        ...(crop ? { crop: { left: Math.round((recipe.flipHorizontal ? 1 - crop.x - crop.width : crop.x) * rotatedWidth), top: Math.round(crop.y * rotatedHeight), width: Math.max(1, Math.round(crop.width * rotatedWidth)), height: Math.max(1, Math.round(crop.height * rotatedHeight)) } } : {}),
        ...(recipe.output.frameRate ? { frameRate: recipe.output.frameRate } : {}),
      },
      ...(recipe.mute ? { audio: { discard: true } } : audio ? { audio: { codec: audioCodec, ...(recipe.gain === undefined || recipe.gain === 1 ? {} : { process: (sample: import('mediabunny').AudioSample) => applyAudioGain(sample, recipe.gain!, media.AudioSample) }) } } : {}),
      showWarnings: false,
    })
    if (!conversion.isValid) throw new Error(`This browser cannot process the selected video tracks: ${conversion.discardedTracks.map(track => track.reason).join(', ')}`)
    conversion.onProgress = progress => options.onProgress?.(.05 + Math.min(1, progress) * .9)
    throwIfAborted(options.signal)
    await conversion.execute()
    throwIfAborted(options.signal)
    const buffer = target.buffer
    if (!buffer || buffer.byteLength < 1 || buffer.byteLength > MAX_OUTPUT_BYTES) throw new RangeError('The processed video is empty or exceeds the 500 MB output limit.')
    options.onProgress?.(1)
    return new Blob([buffer], { type: recipe.output.format })
  } finally {
    options.signal?.removeEventListener('abort', abort)
    input.dispose()
  }
}

/** Transcode or trim a browser-supported audio rendition with Mediabunny and WebCodecs. */
export async function processAudioInBrowser(source: Blob, recipeInput: MediaAudioRecipe, options: MediaProcessingOptions = {}): Promise<Blob> {
  const recipe = validateMediaRecipe(recipeInput)
  if (recipe.kind !== 'audio') throw new TypeError('An audio recipe is required.')
  if (!source.size || source.size > MAX_SOURCE_BYTES) throw new RangeError('Audio processing accepts source files up to 100 MB.')
  throwIfAborted(options.signal)
  options.onProgress?.(.02)
  const media = await import('mediabunny')
  const input = new media.Input({ source: new media.BlobSource(source), formats: media.ALL_FORMATS })
  let conversion: import('mediabunny').Conversion | undefined
  const abort = () => { void conversion?.cancel() }
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const audio = await input.getPrimaryAudioTrack()
    if (!audio) throw new Error('The selected file has no supported audio track.')
    const inputDuration = await input.computeDuration(await input.getTracks())
    const start = recipe.trim?.start ?? 0
    const end = recipe.trim?.end ?? inputDuration
    if (!Number.isFinite(inputDuration) || inputDuration <= 0 || inputDuration > 60 * 60 || end > inputDuration + .05) throw new RangeError('Audio duration is unsupported or the selected trim range exceeds it.')
    const target = new media.BufferTarget()
    const format = recipe.output.format === 'audio/wav' ? new media.WavOutputFormat()
      : recipe.output.format === 'audio/mpeg' ? new media.Mp3OutputFormat()
        : recipe.output.format === 'audio/mp4' ? new media.Mp4OutputFormat() : new media.WebMOutputFormat()
    const codec = recipe.output.format === 'audio/wav' ? 'pcm-s16' as const
      : recipe.output.format === 'audio/mpeg' ? 'mp3' as const
        : recipe.output.format === 'audio/mp4' ? 'aac' as const : 'opus' as const
    if (!await media.canEncodeAudio(codec)) throw new Error(`This browser cannot encode ${codec} audio.`)
    if (recipe.fadeIn || recipe.fadeOut || recipe.normalizeLoudness) throw new Error('Fades and loudness normalization are not available in the browser processor.')
    const quality = new media.Quality({ quality: recipe.output.quality ?? .8, ...(recipe.output.bitrate ? { bitrate: recipe.output.bitrate } : {}) })
    conversion = await media.Conversion.init({
      input, output: new media.Output({ format, target }), tracks: 'primary', trim: { start, end }, copy: false,
      audio: {
        codec, quality,
        ...(recipe.output.channels ? { numberOfChannels: recipe.output.channels } : {}),
        ...(recipe.output.sampleRate ? { sampleRate: recipe.output.sampleRate } : {}),
        ...(recipe.mute || recipe.gain !== undefined && recipe.gain !== 1 ? { process: (sample: import('mediabunny').AudioSample) => applyAudioGain(sample, recipe.mute ? 0 : recipe.gain!, media.AudioSample) } : {}),
      }, showWarnings: false,
    })
    if (!conversion.isValid) throw new Error(`This browser cannot process the selected audio track: ${conversion.discardedTracks.map(track => track.reason).join(', ')}`)
    conversion.onProgress = progress => options.onProgress?.(.05 + Math.min(1, progress) * .9)
    throwIfAborted(options.signal)
    await conversion.execute()
    throwIfAborted(options.signal)
    const buffer = target.buffer
    if (!buffer || buffer.byteLength < 1 || buffer.byteLength > MAX_OUTPUT_BYTES) throw new RangeError('The processed audio is empty or exceeds the 500 MB output limit.')
    options.onProgress?.(1)
    return new Blob([buffer], { type: recipe.output.format })
  } finally {
    options.signal?.removeEventListener('abort', abort)
    input.dispose()
  }
}

function applyAudioGain(sample: import('mediabunny').AudioSample, gain: number, AudioSample: typeof import('mediabunny').AudioSample) {
  const buffer = sample.toAudioBuffer()
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => {
    const data = buffer.getChannelData(index).slice()
    for (let frame = 0; frame < data.length; frame++) data[frame] = Math.max(-1, Math.min(1, data[frame]! * gain))
    return data
  })
  const output = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate })
  channels.forEach((channel, index) => output.copyToChannel(channel, index))
  return AudioSample.fromAudioBuffer(output, sample.timestamp)
}

function throwIfAborted(signal?: AbortSignal): void { if (signal?.aborted) throw signal.reason ?? new DOMException('Processing cancelled.', 'AbortError') }

/** Extract a small, bounded video filmstrip using range reads and a single reusable canvas. */
export async function extractMediaFilmstrip(url: string, duration: number, count = 12, signal?: AbortSignal): Promise<readonly { time: number; image: Blob }[]> {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 600) throw new RangeError('Video preview duration must be from 0 to 600 seconds.')
  if (!Number.isInteger(count) || count < 2 || count > 16) throw new RangeError('Video preview count must be from 2 to 16.')
  throwIfAborted(signal)
  const media = await import('mediabunny')
  const input = new media.Input({ source: source(url, media.UrlSource), formats: media.ALL_FORMATS })
  const abort = () => input.dispose()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) return []
    const sink = new media.CanvasSink(track, { width: 128, height: 72, fit: 'cover', poolSize: 1 })
    const result: { time: number; image: Blob }[] = []
    for (let index = 0; index < count; index++) {
      throwIfAborted(signal)
      const time = duration * (index + .5) / count
      const frame = await sink.getCanvas(time)
      if (!frame) continue
      result.push({ time, image: await canvasBlob(frame.canvas) })
    }
    return result
  } finally {
    signal?.removeEventListener('abort', abort)
    input.dispose()
  }
}

/** Build a normalized waveform for short PCM/WAVE files with strict encoded memory bounds. */
export async function extractMediaWaveform(url: string, duration: number, bins = 144, signal?: AbortSignal, sourceSize?: number): Promise<readonly number[]> {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 30) return []
  if (!Number.isInteger(bins) || bins < 16 || bins > 288) throw new RangeError('Waveform bins must be from 16 to 288.')
  if (sourceSize !== undefined && (!Number.isSafeInteger(sourceSize) || sourceSize <= 0 || sourceSize > 8 * 1024 * 1024)) throw new Error('Waveform preview is limited to audio files smaller than 8 MB.')
  throwIfAborted(signal)
  const parsed = new URL(url, globalThis.location?.href)
  if (typeof location !== 'undefined' && parsed.origin !== location.origin) throw new Error('Media preview extraction is restricted to this Dashboard origin.')
  const response = await fetch(parsed, { ...(signal ? { signal } : {}), credentials: 'same-origin' })
  if (!response.ok || response.body === null) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('The audio preview source could not be read.')
  }
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > 8 * 1024 * 1024) {
    await response.body.cancel()
    throw new Error('Waveform preview is limited to audio files smaller than 8 MB.')
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      throwIfAborted(signal)
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 8 * 1024 * 1024) throw new Error('Waveform preview is limited to audio files smaller than 8 MB.')
      chunks.push(value)
    }
    const data = new Uint8Array(length)
    let cursor = 0
    for (const chunk of chunks) { data.set(chunk, cursor); cursor += chunk.byteLength }
    return waveformFromWave(data.buffer, bins, signal)
  } catch (error) {
    await reader.cancel(error).catch(() => undefined)
    throw error
  } finally { reader.releaseLock() }
}

function waveformFromWave(bytes: ArrayBuffer, bins: number, signal?: AbortSignal): readonly number[] {
  const view = new DataView(bytes)
  if (bytes.byteLength < 12) throw new Error('Waveform preview currently supports PCM and float WAV files.')
  const text = (offset: number) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
  if (bytes.byteLength < 44 || text(0) !== 'RIFF' || text(8) !== 'WAVE') throw new Error('Waveform preview currently supports PCM and float WAV files.')
  let format = 0, channels = 0, bits = 0, blockAlign = 0, dataOffset = -1, dataSize = 0
  const riffEnd = Math.min(view.byteLength, view.getUint32(4, true) + 8)
  for (let offset = 12; offset + 8 <= riffEnd;) {
    const id = text(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (body + size > riffEnd) throw new Error('The WAV waveform source is truncated.')
    if (id === 'fmt ' && size >= 16) {
      format = view.getUint16(body, true); channels = view.getUint16(body + 2, true)
      blockAlign = view.getUint16(body + 12, true); bits = view.getUint16(body + 14, true)
    } else if (id === 'data') { dataOffset = body; dataSize = size; break }
    offset = body + size + (size & 1)
  }
  if ((format !== 1 && format !== 3) || channels < 1 || channels > 8 || ![8, 16, 24, 32].includes(bits) || (format === 3 && bits !== 32) || blockAlign < channels * bits / 8 || dataOffset < 0 || dataOffset + dataSize > view.byteLength) throw new Error('The WAV format is unsupported for waveform preview.')
  const bytesPerSample = bits / 8
  const frames = Math.floor(dataSize / blockAlign)
  if (!frames) return []
  const amplitudes = new Float32Array(bins)
  for (let frame = 0; frame < frames; frame++) {
    if ((frame & 0x3fff) === 0) throwIfAborted(signal)
    let amplitude = 0
    for (let channel = 0; channel < channels; channel++) {
      const offset = dataOffset + frame * blockAlign + channel * bytesPerSample
      let sample = 0
      if (format === 3) sample = view.getFloat32(offset, true)
      else if (bits === 8) sample = (view.getUint8(offset) - 128) / 128
      else if (bits === 16) sample = view.getInt16(offset, true) / 32768
      else if (bits === 24) { let value = view.getUint8(offset) | view.getUint8(offset + 1)! << 8 | view.getUint8(offset + 2)! << 16; if (value & 0x800000) value |= 0xff000000; sample = value / 8388608 }
      else sample = view.getInt32(offset, true) / 2147483648
      amplitude = Math.max(amplitude, Math.abs(Number.isFinite(sample) ? sample : 0))
    }
    const index = Math.min(bins - 1, Math.floor(frame / frames * bins))
    amplitudes[index] = Math.max(amplitudes[index]!, amplitude)
  }
  const peak = amplitudes.reduce((maximum, value) => Math.max(maximum, value), 0)
  return Array.from(amplitudes, value => peak > 0 ? value / peak : 0)
}

function source(url: string, UrlSource: typeof import('mediabunny').UrlSource): import('mediabunny').UrlSource {
  const parsed = new URL(url, globalThis.location?.href)
  if (typeof location !== 'undefined' && parsed.origin !== location.origin) throw new Error('Media preview extraction is restricted to this Dashboard origin.')
  return new UrlSource(parsed, { maxCacheSize: 2 * 1024 * 1024, parallelism: 1, getRetryDelay: () => null })
}

function canvasBlob(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality: .65 })
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The preview frame could not be encoded.')), 'image/jpeg', .65))
}

function throwIfAborted(signal?: AbortSignal): void { if (signal?.aborted) throw signal.reason ?? new DOMException('Preview extraction cancelled.', 'AbortError') }

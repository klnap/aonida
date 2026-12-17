import { afterEach, expect, test, vi } from 'vite-plus/test'
import { extractMediaFilmstrip, extractMediaWaveform } from './previews.js'
import { exportFramedImage } from './image-processing.js'
import { processAudioInBrowser, processVideoInBrowser } from './av-processing.js'

afterEach(() => vi.unstubAllGlobals())
const url = 'https://dashboard.example.test/audio'
function wave(bits, float = false) {
  const step = bits / 8,
    align = 2 * step
  const data = Buffer.alloc(44 + 16 * align, bits === 8 ? 128 : 0)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(float ? 3 : 1, 20)
  data.writeUInt16LE(2, 22)
  data.writeUInt32LE(8000, 24)
  data.writeUInt32LE(8000 * align, 28)
  data.writeUInt16LE(align, 32)
  data.writeUInt16LE(bits, 34)
  data.write('data', 36)
  data.writeUInt32LE(16 * align, 40)
  if (float) {
    data.writeFloatLE(-1, 44 + step)
    data.writeFloatLE(0.5, 44 + align)
    data.writeFloatLE(NaN, 44 + align * 2)
  } else if (bits === 8) {
    data[45] = 0
    data[46] = 192
  } else {
    data.writeIntLE(-(2 ** (bits - 1)), 44 + step, step)
    data.writeIntLE(2 ** (bits - 2), 44 + align, step)
  }
  return data
}

test('PCM and float WAV normalize absolute stereo peaks across chunk boundaries', async () => {
  for (const data of [wave(8), wave(16), wave(24), wave(32), wave(32, true)]) {
    vi.stubGlobal('fetch', (_url, init) => {
      expect(init.credentials).toBe('same-origin')
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(data.subarray(0, 39))
            c.enqueue(data.subarray(39))
            c.close()
          },
        }),
      )
    })
    expect(await extractMediaWaveform(url, 1, 16)).toEqual([1, 0.5, ...Array(14).fill(0)])
  }
})

test('unsupported formats, truncated data and invalid preview budgets are rejected', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('location', new URL(url))
  expect(await extractMediaWaveform(url, 31)).toEqual([])
  await expect(extractMediaWaveform(url, 1, 15)).rejects.toThrow(RangeError)
  await expect(extractMediaWaveform(url, 1, 16, undefined, 8388609)).rejects.toThrow(/8 MB/)
  await expect(extractMediaWaveform('https://other.example.test/', 1)).rejects.toThrow(/origin/)
  await expect(extractMediaFilmstrip(url, 601)).rejects.toThrow(RangeError)
  await expect(extractMediaFilmstrip(url, 1, 17)).rejects.toThrow(RangeError)
  const signal = AbortSignal.abort(Error('cancelled'))
  await expect(extractMediaFilmstrip(url, 1, 3, signal)).rejects.toThrow('cancelled')
  await expect(extractMediaWaveform(url, 1, 16, signal)).rejects.toThrow('cancelled')
  expect(fetch).not.toHaveBeenCalled()
  for (const [bytes, reason] of [
    [wave(16).subarray(0, 50), /truncated/],
    [wave(16, true), /unsupported/],
    [Buffer.alloc(48), /WAV/],
  ]) {
    fetch.mockResolvedValueOnce(new Response(bytes))
    await expect(extractMediaWaveform(url, 1)).rejects.toThrow(reason)
  }
})

test('unreadable and oversized preview streams are cancelled at the earliest known boundary', async () => {
  for (const [init, reason] of [
    [{ headers: { 'content-length': '8388609' } }, /8 MB/],
    [{}, /8 MB/],
    [{ status: 503 }, /could not be read/],
  ]) {
    let cancelled = false
    const stream = new ReadableStream({
      start(c) {
        if (!init.headers && !init.status) c.enqueue(new Uint8Array(8388609))
      },
      cancel() {
        cancelled = true
      },
    })
    vi.stubGlobal('fetch', async () => new Response(stream, init))
    await expect(extractMediaWaveform(url, 1)).rejects.toThrow(reason)
    expect(cancelled).toBe(true)
  }
})

test('image export rejects simultaneous decoding and frees the slot after invalid input', async () => {
  const source = new Blob([
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  ])
  const first = exportFramedImage(source, {}, 'image/jpeg')
  await expect(exportFramedImage(source, {})).rejects.toMatchObject({
    errorReason: 'imageExportBusy',
  })
  const jpeg = await first
  expect([...new Uint8Array(await jpeg.slice(0, 2).arrayBuffer())]).toEqual([255, 216])
  await expect(exportFramedImage(new Blob(), {})).rejects.toMatchObject({
    errorReason: 'imageExportSourceSize',
  })
  const png = await exportFramedImage(jpeg, { aspectRatio: 1 })
  expect(png.type).toBe('image/png')
  expect([...new Uint8Array(await png.slice(0, 4).arrayBuffer())]).toEqual([137, 80, 78, 71])
})

test('browser processing preserves stereo PCM samples and rejects video conversion of audio-only input', async () => {
  const pcm = wave(16)
  const source = new Blob([pcm], { type: 'audio/wav' })
  const progress = []
  const recipe = { kind: 'audio', output: { format: 'audio/wav' } }
  const result = await processAudioInBrowser(source, recipe, {
    onProgress: (value) => progress.push(value),
  })
  const encoded = Buffer.from(await result.arrayBuffer())
  expect(result.type).toBe('audio/wav')
  expect(encoded.toString('ascii', 0, 4)).toBe('RIFF')
  const start = encoded.indexOf('data')
  expect(start).toBeGreaterThan(0)
  expect(encoded.subarray(start + 8)).toEqual(pcm.subarray(44))
  expect(progress.at(-1)).toBe(1)
  await expect(
    processVideoInBrowser(source, { kind: 'video', output: { format: 'video/mp4' } }),
  ).rejects.toThrow(/no supported video track/)
  await expect(
    processAudioInBrowser(source, { ...recipe, trim: { start: 0, end: 1 } }),
  ).rejects.toThrow(/duration/)
})

test('cancelled media never reports completion and subsequent audio conversion remains usable', async () => {
  const recipe = { kind: 'audio', output: { format: 'audio/wav' } }
  const source = new Blob([wave(16)])
  const controller = new AbortController()
  const reason = new DOMException('Editor closed', 'AbortError')
  const progress = []
  await expect(
    processAudioInBrowser(source, recipe, {
      signal: controller.signal,
      onProgress: (fraction) => {
        progress.push(fraction)
        if (fraction < 1) controller.abort(reason)
      },
    }),
  ).rejects.toBe(reason)
  expect(progress).not.toContain(1)
  for (const [process, input] of [
    [processAudioInBrowser, recipe],
    [processVideoInBrowser, { kind: 'video', output: { format: 'video/webm' } }],
  ]) {
    const report = vi.fn()
    await expect(
      process(source, input, { signal: controller.signal, onProgress: report }),
    ).rejects.toBe(reason)
    await expect(process(new Blob(), input, { onProgress: report })).rejects.toThrow(RangeError)
    expect(report).not.toHaveBeenCalled()
  }
  expect((await processAudioInBrowser(source, recipe)).size).toBeGreaterThan(44)
})

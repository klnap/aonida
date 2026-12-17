import { afterEach, expect, test, vi } from 'vite-plus/test'
import { processImageInBrowser as processImage } from './image-processing.js'

afterEach(() => vi.unstubAllGlobals())
const source = new Blob(['fixture'])
const recipe = { kind: 'image', output: { format: 'image/webp', quality: 0.8 } }
const control = () => {
  const abort = new AbortController()
  const progress = []
  return {
    abort,
    progress,
    options: { signal: abort.signal, onProgress: (value) => progress.push(value) },
  }
}

function pipeline({
  width = 80,
  height = 40,
  encode = () => new Blob(['encoded'], { type: recipe.output.format }),
  fallback = false,
} = {}) {
  const close = vi.fn()
  const decode = vi.fn(async () => ({ width, height, close }))
  const canvases = []
  class Canvas {
    constructor(w, h) {
      this.width = w
      this.height = h
      canvases.push(this)
    }
    getContext() {
      return {
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        drawImage() {},
        getImageData() {
          throw Error('pixel processing started')
        },
      }
    }
  }
  class Offscreen extends Canvas {
    convertToBlob(options) {
      return encode(options)
    }
  }
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('OffscreenCanvas', fallback ? undefined : Offscreen)
  if (fallback)
    vi.stubGlobal('document', {
      createElement() {
        const canvas = new Canvas()
        canvas.toBlob = (callback, type, quality) => callback(encode({ type, quality }))
        return canvas
      },
    })
  return { close, decode, canvases }
}

test('cancellation before work or during decode releases acquired bitmaps without allocating canvases', async () => {
  const { decode, close, canvases } = pipeline()
  const { abort, options, progress } = control()
  const reason = Error('closed')
  const pending = processImage(source, recipe, options)
  abort.abort(reason)
  await expect(pending).rejects.toBe(reason)
  expect(close).toHaveBeenCalledTimes(1)
  expect(canvases).toHaveLength(0)
  await expect(processImage(source, recipe, options)).rejects.toBe(reason)
  expect(decode).toHaveBeenCalledTimes(1)
  expect(progress).not.toContain(1)
})

test('a progress callback can stop before decode and expensive pixel work', async () => {
  const { decode, close } = pipeline()
  for (const stop of [0.05, 0.55]) {
    const { abort, options } = control()
    const reason = Error('cancelled')
    options.onProgress = (value) => {
      if (value >= stop) abort.abort(reason)
    }
    await expect(processImage(source, { ...recipe, brightness: 0.5 }, options)).rejects.toBe(reason)
  }
  expect(decode).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})

for (const fallback of [false, true]) {
  test(
    'an unavailable encoder cannot report a successful WebP export via ' +
      (fallback ? 'DOM canvas' : 'OffscreenCanvas'),
    async () => {
      const { options, progress } = control()
      const { close } = pipeline({
        fallback,
        encode: () => new Blob(['fallback'], { type: 'image/png' }),
      })
      await expect(processImage(source, recipe, options)).rejects.toMatchObject({
        code: 'INVALID_OPERATION',
      })
      expect(progress).not.toContain(1)
      expect(close).toHaveBeenCalledTimes(1)
    },
  )
}

test('aborting during encoding discards the result and releases the bitmap once', async () => {
  const { options, abort, progress } = control()
  const reason = Error('changed document')
  const { close } = pipeline({
    encode: () => {
      abort.abort(reason)
      return new Blob(['encoded'], { type: recipe.output.format })
    },
  })
  await expect(processImage(source, recipe, options)).rejects.toBe(reason)
  expect(progress).not.toContain(1)
  expect(close).toHaveBeenCalledTimes(1)
})

test('size guards avoid decoding empty sources and drawing oversized decoded images', async () => {
  const { decode, close, canvases } = pipeline({ width: 5001, height: 4000 })
  await expect(processImage(new Blob(), recipe)).rejects.toMatchObject({
    code: 'INVALID_OPERATION',
  })
  expect(decode).not.toHaveBeenCalled()
  await expect(processImage(source, recipe)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  expect(close).toHaveBeenCalledTimes(1)
  expect(canvases).toHaveLength(0)
})

test('late decode and encode failures preserve the cancellation reason', async () => {
  for (const phase of ['decode', 'encode']) {
    const { abort, options } = control()
    const reason = Error('editor closed')
    const fail = async () => {
      abort.abort(reason)
      throw Error('codec failed')
    }
    const { close } = pipeline({ encode: fail })
    if (phase === 'decode') vi.stubGlobal('createImageBitmap', fail)
    await expect(processImage(source, recipe, options)).rejects.toBe(reason)
    expect(close).toHaveBeenCalledTimes(phase === 'decode' ? 0 : 1)
  }
})

test('fallback encoding rejects missing or empty data and releases resources after each attempt', async () => {
  for (const result of [null, new Blob([], { type: 'image/webp' })]) {
    const { close } = pipeline({ fallback: true, encode: () => result })
    await expect(processImage(source, recipe)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(close).toHaveBeenCalledTimes(1)
  }
})

test('a successful fallback preserves format and quality and bounds proportional resize', async () => {
  const output = new Blob(['encoded'], { type: 'image/webp' })
  const encode = vi.fn(() => output)
  const { close, canvases } = pipeline({ fallback: true, encode, width: 4000, height: 1000 })
  const { progress, options } = control()
  const result = await processImage(
    source,
    { ...recipe, resize: { height: 2000, fit: 'contain' } },
    options,
  )
  expect(result).toBe(output)
  expect(encode).toHaveBeenCalledWith({
    type: recipe.output.format,
    quality: recipe.output.quality,
  })
  expect(canvases.at(-1)).toMatchObject({ width: 4096, height: 1024 })
  expect(progress.at(-1)).toBe(1)
  expect(close).toHaveBeenCalledTimes(1)
})

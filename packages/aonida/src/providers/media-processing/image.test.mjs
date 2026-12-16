import { expect, test } from 'vite-plus/test'
import sharp from 'sharp'
import { createServerMediaProcessor } from 'aonida/media/server-processing'

const processor = () =>
  createServerMediaProcessor({ ffmpegPath: '/unused', ffprobePath: '/unused' })
const png = { kind: 'image', output: { format: 'image/png' } }

async function fixture() {
  const pixels = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120])
  const bytes = await sharp(pixels, { raw: { width: 2, height: 2, channels: 3 } })
    .png()
    .toBuffer()
  return new Blob([bytes], { type: 'image/png' })
}

test('rotation precedes normalized crop and flips apply to the cropped pixels', async () => {
  const source = await fixture()
  const progress = []
  const result = await processor().process(
    source,
    {
      ...png,
      rotation: 1,
      crop: { x: 0, y: 0, width: 1, height: 0.5 },
      flipHorizontal: true,
    },
    { onProgress: (value) => progress.push(value) },
  )
  const { data, info } = await sharp(await result.arrayBuffer())
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: 2, height: 1 })
  expect([...data]).toEqual([10, 20, 30, 70, 80, 90])
  expect(progress.at(-1)).toBe(1)
  expect(progress).toEqual([...progress].sort((a, b) => a - b))
  expect(await sharp(await source.arrayBuffer()).metadata()).toMatchObject({ width: 2, height: 2 })
})

test.each(['jpeg', 'webp'])(
  'resize preserves aspect ratio and outputs the requested %s encoding',
  async (format) => {
    const result = await processor().process(await fixture(), {
      kind: 'image',
      resize: { width: 8, fit: 'contain' },
      brightness: 0,
      flipVertical: true,
      output: { format: 'image/' + format, quality: 0.9 },
    })
    expect(result.type).toBe('image/' + format)
    const decoded = sharp(await result.arrayBuffer())
    expect(await decoded.metadata()).toMatchObject({ width: 8, height: 8, format })
    expect(Math.max(...(await decoded.removeAlpha().raw().toBuffer()))).toBeLessThan(4)
  },
)

test('failed decoding and cancellation both release the processor for a later export', async () => {
  const service = processor()
  const source = await fixture()
  await expect(service.process(new Blob(), png)).rejects.toThrow(RangeError)
  await expect(service.process(new Blob(['invalid']), png)).rejects.toThrow()
  const stop = new AbortController()
  const reason = new Error('editor cancelled')
  await expect(
    service.process(source, png, {
      signal: stop.signal,
      onProgress: (value) => {
        if (value > 0.1) stop.abort(reason)
      },
    }),
  ).rejects.toBe(reason)
  expect((await service.process(source, png)).type).toBe('image/png')
})

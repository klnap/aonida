import { expect, test } from 'vite-plus/test'
import sharp from 'sharp'
import { resolveMediaCrop } from 'aonida/media'
import { createSanityPublicMediaUrl } from 'aonida/storage/sanity'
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

test('explicit and inferred image output budgets reject before resize and release the slot', async () => {
  const service = processor()
  const source = await fixture()
  for (const resize of [{ width: 5000, height: 5000 }, { width: 5000 }, { height: 5000 }]) {
    await expect(service.process(source, { ...png, resize: { ...resize, fit: 'contain' } }))
      .rejects.toThrow(/20 megapixel/)
  }
  expect((await service.process(source, png)).type).toBe('image/png')
})

test('orientation precedes framing and the sRGB output preserves the marked edge', async () => {
  const pixels = Buffer.alloc(80 * 40 * 3)
  for (let y = 0; y < 40; y++) {
    for (let x = 0; x < 80; x++) {
      const offset = (y * 80 + x) * 3
      pixels[offset + (x < 20 ? 0 : y < 20 ? 1 : 2)] = 255
    }
  }
  const bytes = await sharp(pixels, { raw: { width: 80, height: 40, channels: 3 } })
    .withMetadata({ orientation: 6 }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer()
  const source = new Blob([bytes], { type: 'image/jpeg' })
  const preview = createSanityPublicMediaUrl({ projectId: 'demo', dataset: 'public', storageId: 'images' })
  const asset = { storage: 'images', objectKey: 'image-grid-40x80-jpg' }
  const framing = { aspectRatio: 1, focalPoint: { x: 0.5, y: 0.1 } }
  const resource = { model: 'media.image', id: 'grid' }
  const rectangle = (usage) => new URL(preview(resource, asset, usage)).searchParams.get('rect')
  expect(rectangle(framing)).toBe('0,0,40,40')
  expect(rectangle({ aspectRatio: 2, focalPoint: { x: 0.5, y: 1 } })).toBe('0,60,40,20')
  expect(rectangle(undefined)).toBeNull()
  const output = await processor().process(source, { ...png, crop: resolveMediaCrop(40, 80, framing) })
  const result = sharp(await output.arrayBuffer())
  const metadata = await result.metadata()
  expect(metadata).toMatchObject({ width: 40, height: 40, space: 'srgb' })
  expect(metadata.orientation).toBeUndefined()
  const rgb = await result.raw().toBuffer()
  // Sample away from JPEG block boundaries. Allow 20 levels of channel error.
  for (const [x, y, dominant] of [[10, 10, 0], [10, 30, 2], [30, 30, 1]]) {
    const offset = (y * 40 + x) * 3
    for (let channel = 0; channel < 3; channel++) {
      expect(Math.abs(rgb[offset + channel] - (channel === dominant ? 255 : 0))).toBeLessThanOrEqual(20)
    }
  }
  expect(Buffer.from(await source.arrayBuffer())).toEqual(bytes)
})

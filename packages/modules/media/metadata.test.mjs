import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { expect, test } from 'vite-plus/test'
import { inspectStoredImage, inspectStoredMedia, publicMediaFile, withInspection } from './metadata.ts'

const requireAonida = createRequire(new URL('../../aonida/package.json', import.meta.url))
const sharp = requireAonida('sharp')

const GPS_SENTINEL = 'GPS_PRIVATE_SENTINEL'

function be16(value) { return Buffer.from([value >>> 8, value & 0xff]) }
function le16(value) { return Buffer.from([value & 0xff, value >>> 8]) }
function le32(value) { return Buffer.from([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24]) }
function segment(marker, data) { return Buffer.concat([Buffer.from([0xff, marker]), be16(data.length + 2), data]) }
function jpeg({ tagged = false, truncated = false } = {}) {
  const pieces = [Buffer.from([0xff, 0xd8])]
  if (tagged) {
    const tiff = Buffer.concat([
      Buffer.from('II'), le16(42), le32(8), le16(3),
      le16(0x0112), le16(3), le32(1), le16(6), le16(0),
      le16(0x0100), le16(4), le32(1), le32(1200),
      le16(0x0101), le16(4), le32(1), le32(800),
      le32(0), Buffer.from(GPS_SENTINEL),
    ])
    pieces.push(segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff])))
    pieces.push(segment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([1, 1]), Buffer.from('ICC_PROFILE_SENTINEL')])) )
  }
  const sof = Buffer.from([8, 3, 32, 4, 176, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])
  pieces.push(segment(0xc0, sof), Buffer.from([0xff, 0xd9]))
  const output = Buffer.concat(pieces)
  return truncated ? output.subarray(0, 18) : output
}

function storage(file, changeAfter = false) {
  const streams = []
  let stats = 0
  const original = { key: 'source-key', contentType: 'image/jpeg', filename: 'photo.jpg', size: file.length, createdAt: '2026-12-01T10:00:00.000Z' }
  const adapter = {
    id: 'fixture', capabilities: { rangeReads: true },
    async stat(key) { stats++; return { ...original, key, ...(changeAfter && stats > 0 ? { createdAt: '2026-12-01T10:00:01.000Z' } : {}) } },
    async get({ key, start, end }) {
      const body = new Blob([file.subarray(start, end + 1)]).stream()
      streams.push(body)
      return { key, body, start, end }
    },
  }
  return { adapter, original, streams }
}

test('extracts oriented image facts and profile identity while keeping raw GPS behind inspection', async () => {
  const originalBytes = jpeg({ tagged: true })
  const before = createHash('sha256').update(originalBytes).digest('hex')
  const { adapter, original, streams } = storage(originalBytes)
  const first = await inspectStoredImage(adapter, original, 'image/jpeg')
  const second = await inspectStoredImage(adapter, original, 'image/jpeg')
  expect(first.details).toMatchObject({ width: 800, height: 1200, orientation: 6 })
  expect(first.details.colorProfileId).toBe(createHash('sha256').update('ICC_PROFILE_SENTINEL').digest('hex'))
  expect(first.inspection.encodedDimensions).toEqual({ width: 1200, height: 800 })
  expect(first.inspection.fields.width).toEqual({ source: 'image-meta', unit: 'pixels' })
  expect(Buffer.from(first.inspection.raw.exifBase64, 'base64').toString()).toContain(GPS_SENTINEL)
  const publicFile = publicMediaFile(withInspection({ filename: 'photo.jpg', contentType: 'image/jpeg', size: originalBytes.length, ...first.details }, first.inspection))
  expect(JSON.stringify(publicFile)).not.toContain(GPS_SENTINEL)
  expect(second).toEqual(first)
  expect(createHash('sha256').update(originalBytes).digest('hex')).toBe(before)
  expect(streams.every(stream => !stream.locked)).toBe(true)
})

test('untagged image leaves absent orientation and profile fields unknown', async () => {
  const file = jpeg()
  const { adapter, original } = storage(file)
  const result = await inspectStoredImage(adapter, original, 'image/jpeg')
  expect(result.details).toMatchObject({ width: 1200, height: 800 })
  expect(result.details.orientation).toBeUndefined()
  expect(result.details.colorProfileId).toBeUndefined()
  expect(result.inspection.raw).toBeUndefined()
  expect(result.inspection.warnings).toEqual([])
})

test('truncated image headers produce a structured warning without zero dimensions', async () => {
  const file = jpeg({ tagged: true, truncated: true })
  const { adapter, original, streams } = storage(file)
  const result = await inspectStoredImage(adapter, original, 'image/jpeg')
  expect(result.details).toEqual({})
  expect(result.inspection.warnings.some(warning => warning.code === 'malformed')).toBe(true)
  expect(streams.every(stream => !stream.locked)).toBe(true)
})

test('a replaced source invalidates extracted values instead of returning stale metadata', async () => {
  const file = jpeg({ tagged: true })
  const { adapter, original } = storage(file, true)
  const result = await inspectStoredMedia(adapter, original, 'image/jpeg')
  expect(result.details).toEqual({})
  expect(result.inspection.warnings.at(-1)).toMatchObject({ code: 'source-changed' })
})


test('matches dimensions, orientation and ICC identity against independent Sharp metadata', async () => {
  const bytes = await sharp({
    create: { width: 19, height: 11, channels: 3, background: { r: 40, g: 80, b: 120 } },
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const independent = await sharp(bytes).metadata()
  expect(independent).toMatchObject({ width: 19, height: 11, orientation: 6 })
  expect(independent.icc).toBeInstanceOf(Buffer)

  const { adapter, original } = storage(bytes)
  const result = await inspectStoredImage(adapter, original, 'image/jpeg')
  expect(result.details).toMatchObject({ width: 11, height: 19, orientation: 6 })
  expect(result.details.colorProfileId).toBe(createHash('sha256').update(independent.icc).digest('hex'))
  expect(result.inspection.encodedDimensions).toEqual({ width: independent.width, height: independent.height })
})

test('reads a valid bounded MP4 fixture with distinct track and channel semantics', async () => {
  const file = await readFile(new URL('./fixtures/metadata-video.mp4', import.meta.url))
  const { adapter, original, streams } = storage(file)
  const result = await inspectStoredMedia(adapter, original, 'video/mp4')
  expect(result.details).toMatchObject({
    duration: 1,
    format: 'MP4',
    width: 32,
    height: 24,
    rotation: 0,
    videoCodec: 'avc',
    trackCount: 1,
  })
  expect(result.details.channels).toBeUndefined()
  expect(result.inspection.warnings).toEqual([])
  expect(streams.every((stream) => !stream.locked)).toBe(true)
})

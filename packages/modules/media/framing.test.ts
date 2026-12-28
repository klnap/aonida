import { expect, test } from 'vite-plus/test'
import { mediaCropPixels, mediaCropStyle, normalizeMediaFraming, resolveMediaCrop } from './framing.js'

test('keeps explicit crop and focal point at the source boundaries', () => {
  const framing = { crop: { x: 0.25, y: 0.5, width: 0.75, height: 0.5 }, focalPoint: { x: 1, y: 1 }, aspectRatio: null }
  expect(normalizeMediaFraming(framing)).toEqual(framing)
  expect(resolveMediaCrop(200, 400, framing)).toEqual(framing.crop)
  expect(resolveMediaCrop(200, 400)).toEqual({ x: 0, y: 0, width: 1, height: 1 })
})

test('places aspect-ratio crops at the focal point without leaving the source', () => {
  const left = resolveMediaCrop(400, 200, { aspectRatio: 1, focalPoint: { x: 0, y: 0 } })
  expect(left).toEqual({ x: 0, y: 0, width: 0.5, height: 1 })
  const bottom = resolveMediaCrop(200, 400, { aspectRatio: 1, focalPoint: { x: 1, y: 1 } })
  expect(bottom).toEqual({ x: 0, y: 0.5, width: 1, height: 0.5 })
  expect(mediaCropStyle(bottom)).toEqual({ left: '0.0000%', top: '-100.0000%', width: '100.0000%', height: '200.0000%' })
  expect(resolveMediaCrop(400, 200, { aspectRatio: 1 }).x).toBe(0.25)
})

test.each([
  [null, 'Framing must be an object'],
  [[], 'Framing must be an object'],
  [{ rotation: 90 }, 'unsupported key'],
  [{ crop: null }, 'Crop must be an object'],
  [{ crop: { x: 0, y: 0, width: 0, height: 1 } }, 'Crop dimensions'],
  [{ crop: { x: 0.5, y: 0, width: 0.6, height: 1 } }, 'Crop dimensions'],
  [{ focalPoint: null }, 'Focal point must be an object'],
  [{ focalPoint: { x: Number.NaN, y: 0 } }, 'focalPoint.x'],
  [{ crop: { x: 0, y: 0, width: 0.5, height: 1 }, focalPoint: { x: 0.6, y: 0 } }, 'inside the crop'],
  [{ aspectRatio: '1' }, 'Aspect ratio'],
  [{ aspectRatio: Infinity }, 'Aspect ratio'],
  [{ aspectRatio: 0.009 }, 'Aspect ratio'],
  [{ aspectRatio: 101 }, 'Aspect ratio'],
] as const)('rejects invalid framing %j', (framing, reason) => {
  expect(() => normalizeMediaFraming(framing)).toThrow(reason)
})

test.each([[0, 100], [100, -1], [Infinity, 10], [10, NaN]])('rejects invalid source dimensions %s × %s', (width, height) => {
  expect(() => resolveMediaCrop(width, height)).toThrow('Source dimensions')
})

test('rounds each oriented crop to a nonempty rectangle inside the source', () => {
  expect(mediaCropPixels(5, 3, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }))
    .toEqual({ left: 3, top: 2, width: 2, height: 1 })
  expect(mediaCropPixels(1, 1, { x: 0.99, y: 0.99, width: 0.01, height: 0.01 }))
    .toEqual({ left: 0, top: 0, width: 1, height: 1 })
  const full = { x: 0, y: 0, width: 1, height: 1 }
  for (const width of [0, NaN, 1.5]) expect(() => mediaCropPixels(width, 10, full)).toThrow()
  for (const patch of [{ width: 0 }, { x: 1 }, { y: NaN }, { height: Infinity }])
    expect(() => mediaCropPixels(10, 10, { ...full, ...patch })).toThrow()
})

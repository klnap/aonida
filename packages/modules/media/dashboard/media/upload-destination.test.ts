import { expect, test } from 'vite-plus/test'
import { resolveUploadTarget } from './upload-target.js'

const image = { mimeTypes: ['image/png'], maxSizeBytes: 1024 }
const photos = { id: 'photos', upload: { ...image, destinations: ['images', 'archive'] } }

test('a locked poster collection cannot fall through to a different writable collection', () => {
  expect(resolveUploadTarget([photos], 'private', 'images').enabled).toBe(false)
  expect(resolveUploadTarget([photos], 'photos', '').enabled).toBe(false)
  expect(resolveUploadTarget([photos], 'photos', 'archive')).toMatchObject({ enabled: true, destination: 'archive' })
  expect(resolveUploadTarget([{ id: 'photos', upload: { ...image, destinations: [] } }], '', '').enabled).toBe(false)
})

test('poster uploads and dropped files share legacy, sole and authorized default choices', () => {
  expect(resolveUploadTarget([{ id: 'legacy', upload: image }], '', '')).toMatchObject({ enabled: true, destination: undefined })
  const single = { ...photos, upload: { ...image, destinations: ['images'] } }
  expect(resolveUploadTarget([single], '', '').destination).toBe('images')
  expect(resolveUploadTarget([single], '', 'archive').enabled).toBe(false)
  const preferred = { ...photos, upload: { ...photos.upload, defaultDestination: 'archive' } }
  expect(resolveUploadTarget([preferred], '', '').destination).toBe('archive')
  expect(resolveUploadTarget([preferred], '', 'images').destination).toBe('images')
  expect(resolveUploadTarget([preferred], '', 'removed').enabled).toBe(false)
})

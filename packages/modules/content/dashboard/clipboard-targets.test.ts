import { expect, test } from 'vite-plus/test'
import { clipboardDestinations } from './clipboard-targets.js'

test('pasted images use only compatible advertised destinations', () => {
  const file = { type: 'image/png', size: 20 }
  const upload = { mimeTypes: ['image/*'], maxSizeBytes: 20 }
  const named = { ...upload, destinations: ['images', 'archive'] }
  expect(clipboardDestinations(upload, file)).toEqual([undefined])
  expect(clipboardDestinations({ ...upload, destinations: [] }, file)).toEqual([])
  expect(clipboardDestinations({ ...named, defaultDestination: 'archive' }, file)).toEqual(['archive', 'images'])
  expect(clipboardDestinations({ ...named, defaultDestination: 'private' }, file)).toEqual(named.destinations)
  expect(clipboardDestinations({ ...named, mimeTypes: ['image/jpeg'] }, file)).toEqual([])
  expect(clipboardDestinations(named, { ...file, size: 21 })).toEqual([])
})

import { expect, test, vi } from 'vite-plus/test'
import { reviewMediaVersion } from './review-media.js'

const asset = { model: 'files', id: 'a', path: 'hero' }
const revision = { model: 'posts', documentId: 'post', id: 'revision', locale: 'pl' }
const occurrence = { model: 'posts', id: 'post', recordId: 'revision', locale: 'pl', scope: 'revision' as const,
  path: 'hero', occurrenceId: 'pin', title: null, poster: false, sourceVersion: 'a'.repeat(64) }
const page = { ready: true, total: 1, documents: 1, working: 0, published: 0, historical: 1, posters: 0, docs: [occurrence] }

test('a pinned review requires the exact retained source and closes the stream', async () => {
  const cancel = vi.fn()
  const get = vi.fn(async () => ({ body: new ReadableStream<Uint8Array>({ cancel }), start: 0, end: 0,
    contentType: 'image/png', filename: 'a.png', size: 1, createdAt: '2026-01-01' }))
  const media = { inspect: async () => null, usage: async () => page, get }
  expect(await reviewMediaVersion(media, asset, revision)).toBe(occurrence.sourceVersion)
  expect(get).toHaveBeenCalledWith({ model: 'files', id: 'a', sourceVersion: occurrence.sourceVersion })
  expect(cancel).toHaveBeenCalledOnce()
  expect(await reviewMediaVersion({ ...media, get: async () => null }, asset, revision)).toBeNull()
})

test('incomplete or conflicting usage never certifies a pin', async () => {
  const get = vi.fn(async () => null)
  const docs = Array.from({ length: 50 }, (_, index) => ({ ...occurrence, occurrenceId: String(index) }))
  for (const result of [{ ...page, total: 10001, docs }, { ...page, total: 2 },
    { ...page, total: 2, docs: [occurrence, { ...occurrence, sourceVersion: 'b'.repeat(64) }] },
    { ...page, ready: false }]) {
    const media = { inspect: async () => null, get, usage: async () => result }
    expect(await reviewMediaVersion(media, asset, revision)).toBeNull()
  }
  expect(get).not.toHaveBeenCalled()
})

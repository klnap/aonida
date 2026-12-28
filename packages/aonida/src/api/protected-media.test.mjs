import { expect, test, vi } from 'vite-plus/test'
import { createMediaAPI } from '../../../modules/media/api.js'
import { protectedMedia } from './protected-media.js'

const target = { model: 'assets', id: 'item', context: { actor: 'staff' } }
function fixture() {
  const metadata = { contentType: 'video/mp4', filename: 'master.mp4', createdAt: '2026-01-01', size: 10 }
  const cancel = vi.fn()
  const provider = {
    id: 'private-store', capabilities: { signedDelivery: true, publiclyReadable: false, rangeReads: true },
    stat: vi.fn(async key => ({ ...metadata, key })),
    get: vi.fn(async ({ key, start = 0, end = 9 }) => ({
      ...metadata, key, start, end, body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('0123456789'.slice(start, end + 1)))
          if (end < 9) controller.close()
        }, cancel,
      }),
    })),
    signRead: vi.fn(async input => ({ ...input, url: 'https://storage.example/read' })),
  }
  const master = { objectKey: 'version-one', state: 'ready', storage: provider.id }
  const journal = {
    findObject: async () => master,
    findRendition: async ({ renditionId }) => renditionId === 'poster' ? { ...master, objectKey: 'poster-one' } : null,
  }
  const model = { id: 'assets', localization: 'none', upload: { storage: provider.id } }
  const access = { findById: vi.fn(async ({ context }) => context.actor === 'staff' ? {} : null) }
  const { media } = createMediaAPI({ models: [model] }, access, { media: provider }, undefined, undefined,
    { documents: { media: journal } })
  return { media, provider, master, cancel, access }
}

test('authorized HEAD and ranges stay private across a shared cache and authorization changes', async () => {
  const { media, provider, master } = fixture()
  const cache = new Map()
  const read = async (actor, range, method = 'GET') => {
    const request = new Request('https://app.example/file', { method, headers: { range, 'if-none-match': '"copied"' } })
    if (cache.has(request.url)) return cache.get(request.url)
    const result = await protectedMedia(request, media, { ...target, context: { actor } }, false)
    if (result && !result.headers.get('cache-control')?.includes('no-store')) cache.set(request.url, result)
    return result
  }
  const partial = await read('staff', 'bytes=2-5')
  expect(partial.status).toBe(206)
  expect(partial.headers.has('etag')).toBe(false)
  expect(partial.headers.has('last-modified')).toBe(false)
  expect(partial.headers.has('location')).toBe(false)
  expect(partial.headers.get('content-range')).toBe('bytes 2-5/10')
  expect(partial.headers.get('content-length')).toBe('4')
  expect(partial.headers.get('cache-control')).toBe('private, no-store')
  expect(await partial.text()).toBe('2345')
  expect((await read('staff', 'bytes=-3', 'HEAD')).headers.get('content-range')).toBe('bytes 7-9/10')
  expect((await read('staff', 'bytes=10-')).status).toBe(416)
  expect(await read('guest', 'bytes=2-5')).toBeNull()
  expect(await read('guest', 'bytes=10-', 'HEAD')).toBeNull()
  master.state = 'pending'
  expect(await read('staff', 'bytes=2-5')).toBeNull()
  expect(provider.stat).toHaveBeenCalledTimes(3)
  expect(provider.get).toHaveBeenCalledTimes(1)
})

test('aborting a request releases the provider stream', async () => {
  const { media, cancel } = fixture()
  const controller = new AbortController()
  const response = await protectedMedia(new Request('https://app.example/file', { signal: controller.signal }), media, target, false)
  const reader = response.body.getReader()
  await reader.read()
  controller.abort()
  await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' })
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))
})

test('grants bind the ready rendition and expiry and cannot be renewed after revocation', async () => {
  const { media, provider, access } = fixture()
  const input = { ...target, renditionId: 'poster', ttlSeconds: 30 }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100000)
  try {
    expect(await media.signRead(input)).toEqual({ url: 'https://storage.example/read', expiresAt: 130000 })
    expect(provider.signRead).toHaveBeenCalledWith({ key: 'poster-one', expiresAt: 130000 })
    expect(await media.signRead({ ...input, renditionId: 'missing' })).toBeNull()
    await expect(media.signRead({ ...input, ttlSeconds: 301 })).rejects.toThrow()
    provider.signRead.mockResolvedValueOnce({ key: 'version-one', url: 'https://storage.example/secret', expiresAt: 130000 })
    await expect(media.signRead(input)).rejects.toThrow('bounded read grant')
    provider.signRead.mockResolvedValueOnce({ key: 'poster-one', url: 'https://storage.example/secret', expiresAt: 130001 })
    await expect(media.signRead(input)).rejects.toThrow('bounded read grant')
    access.findById.mockResolvedValue(null)
    clock.mockReturnValue(110000)
    expect(await media.signRead(input)).toBeNull()
    expect(provider.signRead).toHaveBeenCalledTimes(3)
  } finally { clock.mockRestore() }
})

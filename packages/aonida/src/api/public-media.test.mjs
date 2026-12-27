import { expect, test, vi } from 'vite-plus/test'
import { createDocumentId } from '../models/identity.js'
import { createLocalPublicMediaAPI, localPublicMediaPolicy } from './public-media.js'

const id = createDocumentId()
const path = '/api/content/v1/media/assets/' + id
function delivery(mimeType = 'image/png') {
  const metadata = { size: 6, contentType: mimeType }
  const cancel = vi.fn()
  const resolvePublicMedia = vi.fn(async () => ({ size: 6, mimeType }))
  const stat = vi.fn(async () => metadata)
  const get = vi.fn(async ({ start = 0, end = 5 }) => ({
    ...metadata,
    start,
    end,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abcdef'.slice(start, end + 1)))
      },
      pull(controller) {
        controller.close()
      },
      cancel,
    }),
  }))
  const app = createLocalPublicMediaAPI({ content: { resolvePublicMedia }, media: { get, stat } })
  const send = (range, method = 'GET') =>
    app.request(path, { method, headers: range ? { range } : {} })
  return { app, send, cancel, stat, get, resolvePublicMedia }
}

test('local delivery discloses only explicitly selected public asset identities', async () => {
  expect(localPublicMediaPolicy(8080, ' ')).toBeUndefined()
  expect(() => localPublicMediaPolicy(8080, id + ',bad')).toThrow(/document IDs/)
  const allow = localPublicMediaPolicy(8080, ' ' + id + ' ')
  expect(allow({ model: 'assets', id })).toBe('http://127.0.0.1:8080' + path)
  expect(localPublicMediaPolicy(8080, id, '/cms/backend')({ model: 'assets', id }))
    .toBe('http://127.0.0.1:8080/cms/backend/content/v1/media/assets/' + id)
  expect(allow({ model: 'private', id })).toBeUndefined()
  expect(allow({ model: 'assets', id: createDocumentId() })).toBeUndefined()
  const { app, resolvePublicMedia, get, send } = delivery()
  expect((await app.request('/api/content/v1/media/assets/invalid')).status).toBe(404)
  expect(resolvePublicMedia).not.toHaveBeenCalled()
  for (const asset of [
    null,
    { size: null, mimeType: 'image/png' },
    { size: -1, mimeType: 'image/png' },
    { size: 6, mimeType: null },
  ]) {
    resolvePublicMedia.mockResolvedValueOnce(asset)
    expect((await send()).status).toBe(404)
  }
  expect(get).not.toHaveBeenCalled()
})

test.each([
  ['bytes=1-3', 'bcd', '1-3'],
  ['bytes=3-', 'def', '3-5'],
  ['bytes=-2', 'ef', '4-5'],
  ['bytes=-20', 'abcdef', '0-5'],
  ['bytes=5-90', 'f', '5-5'],
])('GET and HEAD agree for %s without fetching a HEAD body', async (range, text, span) => {
  const { send, stat, get } = delivery()
  const head = await send(range, 'HEAD')
  expect(get).not.toHaveBeenCalled()
  expect(stat).toHaveBeenCalledWith({ model: 'assets', id })
  expect(await head.text()).toBe('')
  const response = await send(range)
  for (const result of [head, response]) {
    expect(result.status).toBe(206)
    expect(result.headers.get('content-range')).toBe('bytes ' + span + '/6')
    expect(result.headers.get('content-length')).toBe(String(text.length))
    expect(result.headers.get('content-disposition')).toBe('inline')
  }
  expect(await response.text()).toBe(text)
})

test('unsatisfiable and multiple ranges never read storage', async () => {
  const { send, get } = delivery()
  for (const range of [
    'items=1-2',
    'bytes=-',
    'bytes=6-',
    'bytes=4-2',
    'bytes=-0',
    'bytes=0-1,4-5',
    'bytes=-9007199254740993',
  ]) {
    const response = await send(range)
    expect(response.status).toBe(416)
    expect(response.headers.get('content-range')).toBe('bytes */6')
  }
  expect(get).not.toHaveBeenCalled()
})

test('active content is an attachment and journal drift cancels the undelivered stream', async () => {
  const { send, resolvePublicMedia, cancel, get, stat } = delivery('image/svg+xml')
  const response = await send()
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/octet-stream')
  expect(response.headers.get('content-disposition')).toBe('attachment')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(await response.text()).toBe('abcdef')
  resolvePublicMedia.mockResolvedValueOnce({ size: 5, mimeType: 'image/svg+xml' })
  expect((await send()).status).toBe(404)
  expect(cancel).toHaveBeenCalledTimes(1)
  stat.mockResolvedValueOnce({ size: 6, contentType: 'text/html' })
  expect((await send(undefined, 'HEAD')).status).toBe(404)
  get.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('private storage location'))
  expect((await send()).status).toBe(404)
  const failed = await send()
  expect(failed.status).toBe(503)
  expect(await failed.text()).toBe('')
})

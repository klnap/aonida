import { afterEach, expect, test, vi } from 'vite-plus/test'
import { DashboardClient } from './client.js'

afterEach(() => vi.unstubAllGlobals())
const file = new File(['photo'], 'hero.png', { type: 'image/png' })
const transfer = {
  model: 'photos',
  id: 'doc_01ar8z5nr9rdqag8m75zcdr001',
  ticket: 'test-ticket',
  filename: file.name,
  contentType: file.type,
  size: file.size,
  expiresAt: '2099-01-01',
  endpoint: 'https://uploads.test/receive',
  protocolVersion: 1,
}
const saved = {
  document: { id: transfer.id, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  translations: [],
}
const bootstrap = {
  project: { initialized: false, locales: [], modelLocaleSelections: [] },
  projectInitialized: false,
  setupAvailable: false,
  locales: [],
  models: [],
  uploadTransport: { id: 'external' },
}
const failure = (status, code) =>
  Response.json({ error: { code, message: 'Rejected' } }, { status })
async function setup(handler) {
  const calls = []
  const client = new DashboardClient('/api/admin', async (url, init) => {
    if (url.endsWith('/bootstrap')) return Response.json(bootstrap)
    calls.push({ url, init })
    return handler(url, init)
  })
  await client.getBootstrap()
  const upload = (opts) => client.uploadAsset('photos', file, undefined, undefined, opts)
  return { calls, upload }
}

test('direct transfer sends bytes once without session credentials and retries only receipt finalization', async () => {
  let attempts = 0
  const { calls, upload } = await setup((url) => {
    if (url.endsWith('upload-intents')) return Response.json(transfer)
    if (url === transfer.endpoint) return Response.json({ receipt: 'proof' })
    if (++attempts === 1) throw Error('response lost')
    return attempts === 2 ? failure(503, 'UNAVAILABLE') : Response.json(saved)
  })
  const progress = vi.fn(),
    reserved = vi.fn()
  expect(await upload({ destination: 'images', onTransfer: reserved, onProgress: progress })).toEqual(saved)
  expect(reserved).toHaveBeenCalledWith(transfer)
  expect(progress.mock.calls).toEqual([[file.size, file.size]])
  expect(JSON.parse(calls[0].init.body)).toEqual({
    model: 'photos',
    destination: 'images',
    filename: file.name,
    contentType: file.type,
    size: file.size,
  })
  expect(calls[1].init.credentials).toBe('omit')
  expect(calls[1].init.headers.authorization).toBe('Bearer ' + transfer.ticket)
  expect(calls[1].init.body).toBe(file)
  expect(calls).toHaveLength(5)
  for (const { url, init } of calls.slice(2)) {
    expect(url).toBe('/api/admin/media/upload-intents/photos/' + transfer.id + '/finalize')
    expect(JSON.parse(init.body)).toEqual({ ticket: transfer.ticket, receipt: 'proof' })
    expect(init.headers.authorization).toBeUndefined()
  }
})

test('multipart resume reconciles confirmed provider parts and retries only completion', async () => {
  const partSize = 8 * 1024 * 1024
  const largeFile = new File([new Uint8Array(partSize * 2 + 11)], 'archive.bin', { type: 'application/octet-stream' })
  const multipartTransfer = { ...transfer, filename: largeFile.name, contentType: largeFile.type, size: largeFile.size,
    protocolVersion: 2, multipart: { partSize, partCount: 3 } }
  const calls = []
  let finalizes = 0
  const client = new DashboardClient('/api/admin', async (url, init) => {
    calls.push({ url, init })
    if (url.endsWith('/bootstrap')) return Response.json(bootstrap)
    if (url.endsWith('/resume')) return Response.json({ partSize, partCount: 3, completedParts: [1, 2] })
    if (url === '/api/admin/media/upload-intents/photos/' + transfer.id + '/parts/3') return Response.json({ partNumber: 3, size: 11 })
    if (url.endsWith('/finalize') && ++finalizes === 1) throw Error('response lost')
    if (url.endsWith('/finalize')) return Response.json(saved)
    throw Error('unexpected request ' + url)
  })
  await client.getBootstrap()
  const progress = vi.fn()
  expect(await client.uploadAsset('photos', largeFile, undefined, undefined, { transfer: multipartTransfer, onProgress: progress })).toEqual(saved)
  expect(calls.map(call => call.url)).toEqual([
    '/api/admin/bootstrap',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/resume',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/parts/3',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/finalize',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/finalize',
  ])
  expect(calls[2].init.body.size).toBe(11)
  expect(calls[2].init.credentials).toBe('same-origin')
  expect(calls[2].init.headers.authorization).toBe('Bearer ' + transfer.ticket)
  expect(JSON.parse(calls[1].init.body)).toEqual({ ticket: transfer.ticket })
  expect(JSON.parse(calls[3].init.body)).toEqual({ ticket: transfer.ticket })
  expect(progress).toHaveBeenCalledWith(largeFile.size, largeFile.size)
})

test('a saved multipart transfer reconciles finalization without sending parts again', async () => {
  const partSize = 8 * 1024 * 1024
  const largeFile = new File([new Uint8Array(partSize)], 'archive.bin', { type: 'application/octet-stream' })
  const multipartTransfer = { ...transfer, filename: largeFile.name, contentType: largeFile.type, size: largeFile.size,
    protocolVersion: 2, multipart: { partSize, partCount: 1 } }
  const calls = []
  const client = new DashboardClient('/api/admin', async (url, init) => {
    calls.push({ url, init })
    if (url.endsWith('/bootstrap')) return Response.json(bootstrap)
    if (url.endsWith('/resume')) return Response.json({ partSize, partCount: 1, completedParts: [], finalizing: true })
    if (url.endsWith('/finalize')) return Response.json(saved)
    throw Error('unexpected request ' + url)
  })
  await client.getBootstrap()
  expect(await client.uploadAsset('photos', largeFile, undefined, undefined, { transfer: multipartTransfer })).toEqual(saved)
  expect(calls.map(call => call.url)).toEqual([
    '/api/admin/bootstrap',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/resume',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/finalize',
  ])
  expect(JSON.parse(calls.at(-1).init.body)).toEqual({ ticket: transfer.ticket })
})

test('multipart resume rejects a same-sized replacement source', async () => {
  const { upload, calls } = await setup(() => { throw Error('unexpected request') })
  await expect(upload({ transfer: { ...transfer, sourceFingerprint: 'original-source' }, sourceFingerprint: 'replacement-source' }))
    .rejects.toMatchObject({ code: 'UPLOAD_SOURCE_CHANGED' })
  expect(calls).toHaveLength(0)
})

test.each([
  'http://outside.test',
  'https://uploads.test/path?secret=1',
  'https://user@uploads.test',
  'https://uploads.test/#fragment',
])('an invalid upload endpoint %s never receives file bytes', async (endpoint) => {
  const { calls, upload } = await setup(() => Response.json({ ...transfer, endpoint }))
  await expect(upload()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  expect(calls).toHaveLength(1)
})

test.each([
  [() => Response.json({ receipt: '' }), 'INVALID_RESPONSE', 1],
  [() => failure(413, 'LIMIT'), 'LIMIT', 1],
  [() => new Response('not json', { status: 502 }), 'HTTP_ERROR', 1],
])(
  'unusable worker reply rejects recovery without marking the file complete (%s)',
  async (response, code, n) => {
    const { calls, upload } = await setup(response)
    const progress = vi.fn()
    await expect(upload({ transfer, onProgress: progress })).rejects.toMatchObject({ code })
    expect(calls).toHaveLength(n)
    expect(progress).not.toHaveBeenCalled()
  },
)

test.each([
  [409, 1],
  [503, 3],
])('finalization HTTP %i honors retry boundaries', async (status, attempts) => {
  const { calls, upload } = await setup((url) =>
    url === transfer.endpoint ? Response.json({ receipt: 'proof' }) : failure(status, 'DENIED'),
  )
  await expect(upload({ transfer })).rejects.toMatchObject({ status, code: 'DENIED' })
  expect(calls).toHaveLength(1 + attempts)
})

function browserTransport() {
  const sent = Promise.withResolvers()
  class Request {
    headers = {}
    upload = {}
    open(method, url) {
      this.method = method
      this.url = url
    }
    setRequestHeader(k, v) {
      this.headers[k] = v
    }
    send(body) {
      this.body = body
      sent.resolve(this)
    }
    abort() {
      this.onabort()
    }
  }
  vi.stubGlobal('XMLHttpRequest', Request)
  return sent.promise
}

for (const mode of ['xhr', 'fetch']) {
  test.each(['cancelled', 'completed', 'offline', 'invalid'])(
    '%s cancellation via ' +
      mode +
      ' requires server confirmation and keeps the abort signal off cleanup',
    async (state) => {
      const xhr = mode === 'xhr' ? browserTransport() : null
      const started = Promise.withResolvers()
      const control = new AbortController()
      const { calls, upload } = await setup((url, init) => {
        if (url === transfer.endpoint) {
          started.resolve()
          return new Promise((_, reject) =>
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }),
          )
        }
        if (state === 'offline') throw Error('no connection')
        if (state === 'invalid') return Response.json({ ok: true })
        return Response.json({ ok: true, cancelled: state === 'cancelled' })
      })
      const result = upload({ transfer, signal: control.signal })
      await (xhr ?? started.promise)
      control.abort()
      await expect(result).rejects.toMatchObject(
        state === 'cancelled' ? { name: 'AbortError' } : { code: 'UPLOAD_OUTCOME_UNKNOWN' },
      )
      const cleanup = calls.at(-1)
      expect(cleanup.url).toBe('/api/admin/media/upload-intents/photos/' + transfer.id + '/cancel')
      expect(JSON.parse(cleanup.init.body)).toEqual({ ticket: transfer.ticket })
      expect(cleanup.init.signal).toBeUndefined()
    },
  )
}

test('XHR progress ignores indeterminate lengths and a late abort never cancels a successful upload', async () => {
  const sent = browserTransport()
  const { calls, upload } = await setup(() => Response.json(saved))
  const control = new AbortController(),
    onProgress = vi.fn()
  const result = upload({ transfer, signal: control.signal, onProgress })
  const req = await sent
  expect(req.withCredentials).toBe(false)
  expect(req.body).toBe(file)
  expect(req.headers.authorization).toBe('Bearer ' + transfer.ticket)
  req.upload.onprogress({ lengthComputable: false })
  req.upload.onprogress({ lengthComputable: true, loaded: 2, total: file.size })
  expect(onProgress.mock.calls).toEqual([[2, file.size]])
  req.status = 201
  req.responseText = JSON.stringify({ receipt: 'proof' })
  req.onload()
  expect(await result).toEqual(saved)
  control.abort()
  expect(calls.map((c) => c.url)).toEqual([
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/finalize',
  ])
})

test('a session expiry on a local upload requests sign-in and preserves the server error', async () => {
  const sent = browserTransport()
  const events = new EventTarget(),
    signIn = vi.fn()
  events.addEventListener('aonida-auth-required', signIn)
  vi.stubGlobal('window', events)
  const client = new DashboardClient()
  const result = client.uploadAsset('photos', file, 'image', ['image', 'video'], { destination: 'images' })
  const req = await sent
  expect(req.withCredentials).toBe(true)
  expect(req.headers.authorization).toBeUndefined()
  expect(new URL(req.url, 'http://localhost').searchParams.get('destination')).toBe('images')
  expect(new URL(req.url, 'http://localhost').searchParams.get('kinds')).toBe('image,video')
  req.status = 401
  req.responseText = JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Expired' } })
  req.onload()
  await expect(result).rejects.toMatchObject({
    status: 401,
    code: 'UNAUTHENTICATED',
    message: 'Expired',
  })
  expect(signIn).toHaveBeenCalledTimes(1)
})

test('cancellation synchronously requested by the reservation callback releases the intent without sending bytes', async () => {
  browserTransport()
  const control = new AbortController()
  const { calls, upload } = await setup((url) =>
    Response.json(url.endsWith('/cancel') ? { ok: true, cancelled: true } : transfer),
  )
  await expect(
    upload({ signal: control.signal, onTransfer: () => control.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls.map((c) => c.url)).toEqual([
    '/api/admin/media/upload-intents',
    '/api/admin/media/upload-intents/photos/' + transfer.id + '/cancel',
  ])
})

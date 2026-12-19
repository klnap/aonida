import { expect, test, vi } from 'vite-plus/test'
import { ContentError, CONTENT_QUERY_LIMITS } from '@aonida/modules/content'
import {
  createContentRequestHandler,
  CONTENT_QUERY_PATH,
  CONTENT_REDIRECT_PATH,
  CONTENT_LOCALIZATION_PATH,
} from './content-http.js'

const origin = 'https://cms.example'
const request = (body, signal, headers = {}) =>
  new Request(origin + CONTENT_QUERY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    signal,
    duplex: 'half',
  })
const encode = (text) => new TextEncoder().encode(text)
test('UTF-8 characters may span chunks but truncated or malformed input never reaches execution', async () => {
  const query = vi.fn(async (input) => input)
  const handler = createContentRequestHandler({ query })
  const input = { search: 'Zürich 雪' }
  const body = new ReadableStream({
    start(controller) {
      for (const byte of encode(JSON.stringify(input))) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
  const response = await handler(request(body), 'bad correlation id')
  expect(await response.json()).toEqual(input)
  expect(response.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/)
  for (const bytes of [Uint8Array.of(0xff), Uint8Array.of(0x22, 0xe2), null]) {
    const failure = await handler(request(bytes))
    expect(failure.status).toBe(400)
    expect((await failure.json()).code).toBe('INVALID_REQUEST')
  }
  expect(query).toHaveBeenCalledTimes(1)
})

test('streamed overflow cancels the reader even when no content length was declared', async () => {
  const query = vi.fn(),
    cancel = vi.fn()
  const handler = createContentRequestHandler({ query })
  const limit = CONTENT_QUERY_LIMITS.requestBytes
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encode('{}' + ' '.repeat(limit - 2)))
      controller.enqueue(encode(' '))
    },
    cancel,
  })
  const response = await handler(request(stream))
  expect(response.status).toBe(413)
  expect(await response.json()).toMatchObject({ code: 'REQUEST_TOO_LARGE', limit })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(stream.locked).toBe(false)
  expect(query).not.toHaveBeenCalled()
})

test('request cancellation interrupts both body acquisition and in-flight queries', async () => {
  const query = vi.fn(),
    cancel = vi.fn()
  const handler = createContentRequestHandler({ query })
  const controller = new AbortController()
  const stream = new ReadableStream({ cancel })
  const waiting = handler(request(stream, controller.signal))
  controller.abort()
  expect((await waiting).status).toBe(504)
  expect(cancel).toHaveBeenCalledOnce()
  expect(query).not.toHaveBeenCalled()
  const active = new AbortController()
  let observed
  query.mockImplementationOnce(async (_input, { signal }) => {
    observed = signal
    active.abort(new Error('private cancellation reason'))
    return { partial: true }
  })
  const result = await handler(request('{}', active.signal))
  expect(observed.aborted).toBe(true)
  expect(result.status).toBe(504)
  expect(await result.json()).toMatchObject({
    code: 'DATABASE_TIMEOUT',
    detail: 'The content request timed out.',
  })
})

test('partial applications report unavailable discovery separately from disabled redirects', async () => {
  const query = vi.fn()
  const handler = createContentRequestHandler({ query })
  for (const [path, status] of [
    [CONTENT_LOCALIZATION_PATH, 503],
    [CONTENT_REDIRECT_PATH + '?path=/news', 404],
  ]) {
    expect((await handler(new Request(origin + path))).status).toBe(status)
    const unsupported = await handler(new Request(origin + path, { method: 'POST' }))
    expect(unsupported.status).toBe(405)
    expect(unsupported.headers.get('allow')).toBe('GET')
  }
  expect(query).not.toHaveBeenCalled()
})

test('domain problems retain bounded client details and redact server diagnostics', async () => {
  const query = vi
    .fn()
    .mockRejectedValueOnce(
      new ContentError(400, 'INVALID_REQUEST', 'x'.repeat(700), {
        queryKey: 'q'.repeat(200),
        path: 'p'.repeat(700),
        limit: 8,
      }),
    )
    .mockRejectedValueOnce(
      new ContentError(503, 'INTERNAL_ERROR', 'provider details', { path: 'internal' }),
    )
  const handler = createContentRequestHandler({ query })
  const response = await handler(request('{}'))
  expect(await response.json()).toMatchObject({
    status: 400,
    detail: 'x'.repeat(512),
    queryKey: 'q'.repeat(128),
    path: 'p'.repeat(500),
    limit: 8,
  })
  const failed = await handler(request('{}'))
  expect(failed.status).toBe(503)
  const error = await failed.json()
  expect(error.detail).toBe('The Content API request failed.')
  expect(error).not.toHaveProperty('path')
})

test('cancellation ends locale discovery even while its provider is still pending', async () => {
  const controller = new AbortController()
  const provider = Promise.withResolvers()
  const getLocalizationConfig = vi.fn(() => provider.promise)
  const handler = createContentRequestHandler({ query: vi.fn(), getLocalizationConfig })
  const pending = handler(
    new Request(origin + CONTENT_LOCALIZATION_PATH, { signal: controller.signal }),
  )
  expect(getLocalizationConfig).toHaveBeenCalledOnce()
  controller.abort(new Error('private cancellation reason'))
  const response = await Promise.race([
    pending,
    new Promise((resolve) => setImmediate(() => resolve(null))),
  ])
  provider.reject(new Error('late private failure'))
  expect(response?.status).toBe(504)
  expect(await response.json()).toMatchObject({
    code: 'DATABASE_TIMEOUT',
    detail: 'The content request timed out.',
  })
})

test('GET and POST deliver the same multilingual query and reject ambiguous or oversized envelopes before execution', async () => {
  const query = vi.fn(async (input) => input)
  const handler = createContentRequestHandler({ query })
  const data = { model: 'news', locale: 'pl', search: 'Łódź & 東京' }
  const body = JSON.stringify(data)
  const url = origin + CONTENT_QUERY_PATH
  const get = new Request(url + '?' + new URLSearchParams({ query: body }))
  for (const input of [get, request(body)]) {
    const response = await handler(input, 'correlation-01')
    expect(response.headers.get('x-request-id')).toBe('correlation-01')
    expect(await response.json()).toEqual(data)
  }
  for (const [input, status] of [
    [new Request(url), 400],
    [new Request(get.url + '&query={}'), 400],
    [new Request(get.url + '&other=true'), 400],
    [new Request(get.url + 'x'.repeat(CONTENT_QUERY_LIMITS.getUrlBytes)), 414],
    [request(body, undefined, { 'content-type': 'text/plain' }), 415],
    [
      request(body, undefined, { 'content-length': String(CONTENT_QUERY_LIMITS.requestBytes + 1) }),
      413,
    ],
    [new Request(url, { method: 'DELETE' }), 405],
  ]) {
    const response = await handler(input)
    expect(response.status).toBe(status)
    if (status === 405) expect(response.headers.get('allow')).toBe('GET, HEAD, POST')
  }
  expect(query).toHaveBeenCalledTimes(2)
})

test('conditional requests execute authorization and bind the actual bytes and validated plan', async () => {
  let evidence = 'en-title-v1'
  let value = 'published'
  let denied = false
  const handler = createContentRequestHandler({ async query(_, context) {
    if (denied) throw new ContentError(403, 'CONTENT_KEY_FORBIDDEN', 'Forbidden')
    context.onRepresentation?.(evidence)
    return { value }
  } })
  const read = (method, headers) => handler(new Request(origin + CONTENT_QUERY_PATH + '?query={}', { method, headers }))
  const first = await read('GET')
  const tag = first.headers.get('etag')
  expect(tag).toMatch(/^W\//)
  const headers = { 'If-None-Match': '"old", ' + tag.slice(2) }
  for (const method of ['GET', 'HEAD']) {
    const response = await read(method, headers)
    expect(response.status).toBe(304)
    expect(response.headers.get('etag')).toBe(tag)
    expect(response.headers.get('cache-control')).toContain('no-cache')
    expect(await response.text()).toBe('')
  }
  expect(await (await read('HEAD')).text()).toBe('')
  value = 'changed'
  expect((await read('GET', headers)).status).toBe(200)
  value = 'published'
  evidence = 'pl-title-v1'
  expect((await read('GET', headers)).status).toBe(200)
  for (const name of ['Authorization', 'Cookie', 'X-API-Key']) {
    const response = await read('GET', { [name]: 'private', 'If-None-Match': '*' })
    expect(response.status).toBe(200)
    expect(response.headers.get('etag')).toBeNull()
    expect(response.headers.get('cache-control')).toContain('no-store')
  }
  denied = true
  expect((await read('GET', { 'If-None-Match': '*' })).status).toBe(403)
})

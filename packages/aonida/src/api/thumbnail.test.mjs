import { expect, test } from 'vite-plus/test'
import { createAdminAPI } from './admin-api.js'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const file = () => ({ body: new Blob([png]).stream() })
const image = {
  kind: 'image',
  size: png.length,
  width: 1,
  height: 1,
  contentType: 'image/png',
  createdAt: '2026-01-01',
}

function library(load) {
  const reads = []
  const metadata = new Map()
  const runtime = {
    logger: () => {},
    config: {},
    modules: { ordered: [] },
    schema: {
      models: [
        { id: 'assets', localization: 'none', fields: [], upload: { mimeTypes: ['image/png'] } },
      ],
    },
    media: {
      stat: async ({ id }) => (metadata.has(id) ? metadata.get(id) : image),
      get: async ({ id }) => {
        reads.push(id)
        return load(id)
      },
    },
  }
  const api = createAdminAPI(runtime, {
    production: false,
    authentication: {
      actor: async () => ({
        status: 'ok',
        actor: { type: 'user', id: 'editor', superAdmin: true },
        setCookies: [],
      }),
    },
    runRequest: (_actor, _source, work) => work(),
  })
  const thumbnail = (id) =>
    api.request('http://localhost/api/admin/models/assets/assets/' + id + '/thumbnail', {
      headers: { host: 'localhost' },
    })
  return { reads, metadata, thumbnail }
}

test('one active source and 64 queued thumbnails admit duplicates even at capacity and drain after failure', async () => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { reads, thumbnail } = library((id) => {
    if (id !== 'first') return null
    started.resolve()
    return gate.promise
  })
  const first = thumbnail('first')
  await started.promise
  const ids = Array.from({ length: 64 }, (_, i) => String(i))
  const queued = ids.map(thumbnail)
  const shared = thumbnail('first')
  try {
    const overflow = await thumbnail('extra')
    expect(overflow.status).toBe(400)
    expect(await overflow.json()).toMatchObject({
      error: { code: 'INVALID_OPERATION', message: expect.stringContaining('Too many') },
    })
    expect(reads).toEqual(['first'])
  } finally {
    gate.reject(new Error('private upstream details'))
  }
  for (const response of await Promise.all([first, shared])) {
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('private upstream details')
  }
  expect((await Promise.all(queued)).map((r) => r.status)).toEqual(ids.map(() => 404))
  expect(reads).toEqual(['first', ...ids])
  expect((await thumbnail('extra')).status).toBe(404)
  expect(reads.at(-1)).toBe('extra')
})

test('coalesced image decoding retries failures and cached thumbnails still require current metadata', async () => {
  const gate = Promise.withResolvers()
  let corrupt = true
  const { reads, metadata, thumbnail } = library(() =>
    corrupt ? { body: new Blob(['invalid']).stream() } : gate.promise,
  )
  expect((await thumbnail('a')).status).toBe(400)
  corrupt = false
  const pending = [thumbnail('a'), thumbnail('a')]
  gate.resolve(file())
  for (const response of await Promise.all(pending)) {
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([64, 64])
  }
  expect((await thumbnail('a')).status).toBe(200)
  for (const [value, status] of [
    [null, 404],
    [{ ...image, kind: 'video' }, 404],
    [{ ...image, width: 0 }, 404],
    [{ ...image, size: 25 * 1024 * 1024 + 1 }, 413],
    [{ ...image, width: 5000, height: 4001 }, 413],
  ]) {
    metadata.set('a', value)
    expect((await thumbnail('a')).status).toBe(status)
  }
  expect(reads).toEqual(['a', 'a'])
})

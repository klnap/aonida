import { afterEach, describe, expect, test } from 'vite-plus/test'
import { mkdtemp, mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localStorage } from './index.js'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-local-media-'))
  roots.push(directory)
  return { directory, storage: localStorage({ directory: join(directory, 'objects') }) }
}

function body(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
}

const key = 'doc_01ar8z5nr9rdqag8m75zcdr001'

describe('Local Storage', () => {
  test('persists immutable object identity, safe metadata and exact byte ranges', async () => {
    const { storage, directory } = await fixture()
    const bytes = new Uint8Array([0, 1, 2, 3, 250, 251])
    const metadata = await storage.put({ key, body: body(bytes), contentType: 'image/png', filename: '../photos\\portrait.png', maxBytes: 32, width: 3, height: 2 })

    expect(metadata).toMatchObject({ key, contentType: 'image/png', filename: 'portrait.png', size: 6, width: 3, height: 2 })
    expect(storage.capabilities).toMatchObject({ rangeReads: true, directUpload: false, publiclyReadable: false })
    expect(storage.durable).toBe(false)
    expect((await storage.stat(key))?.createdAt).toBe(metadata.createdAt)
    const range = await storage.get({ key, start: 2, end: 4 })
    expect(range && [...new Uint8Array(await new Response(range.body).arrayBuffer())]).toEqual([2, 3, 250])
    expect(range).toMatchObject({ start: 2, end: 4, size: 6 })
    expect(await storage.get({ key, start: 6 })).toBeNull()
    expect(await storage.get({ key, start: 0, end: 6 })).toBeNull()
    expect([...await readFile(join(directory, 'objects', key))]).toEqual([...bytes])

    await storage.delete(key)
    expect(await storage.stat(key)).toBeNull()
    expect(await storage.get({ key })).toBeNull()
  })

  test('rejects invalid keys, empty and oversized streams without leaving partial objects', async () => {
    const { storage } = await fixture()
    await expect(storage.put({ key: '../outside', body: body(new Uint8Array([1])), contentType: 'application/octet-stream', filename: 'x', maxBytes: 1 })).rejects.toThrow(/key/i)
    await expect(storage.put({ key, body: body(new Uint8Array()), contentType: 'application/octet-stream', filename: 'x', maxBytes: 1 })).rejects.toThrow(/Empty uploads/)
    await expect(storage.put({ key, body: body(new Uint8Array([1, 2])), contentType: 'application/octet-stream', filename: 'x', maxBytes: 1 })).rejects.toThrow(/configured limit/)
    expect(await storage.stat(key)).toBeNull()
    const files = await readdir(join(roots.at(-1)!, 'objects'))
    expect(files).toEqual([])
  })

  test.runIf(process.platform === 'linux')('a locked upload body releases the temporary file descriptor', async () => {
    const { directory, storage } = await fixture()
    const stream = body(new Uint8Array([1]))
    const reader = stream.getReader()
    try {
      await expect(storage.put({ key, body: stream, contentType: 'application/octet-stream', filename: 'x', maxBytes: 1 })).rejects.toThrow(TypeError)
      const descriptors = await readdir('/proc/self/fd')
      const paths = await Promise.all(descriptors.map(fd => readlink('/proc/self/fd/' + fd).catch(() => '')))
      expect(paths.filter(path => path.startsWith(directory + '/'))).toEqual([])
    } finally { reader.releaseLock() }
  })

  test('an interrupted stream leaves no readable object and the same key can be retried', async () => {
    const { directory, storage } = await fixture()
    const upload = { key, filename: 'example.bin', contentType: 'application/octet-stream', maxBytes: 32 }
    const interrupted = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1])) },
      pull(controller) { controller.error(new Error('Source interrupted')) },
    })
    await expect(storage.put({ ...upload, body: interrupted })).rejects.toThrow()
    expect(await storage.get({ key })).toBeNull()
    expect(await readdir(join(directory, 'objects'))).toEqual([])
    await storage.put({ ...upload, body: body(new Uint8Array([2])) })
    const stored = await storage.get({ key })
    expect(stored && [...new Uint8Array(await new Response(stored.body).arrayBuffer())]).toEqual([2])
  })

  test('never overwrites an existing object when concurrent or repeated writes use the same key', async () => {
    const { storage } = await fixture()
    const first = new Uint8Array([10, 11])
    const second = new Uint8Array([20, 21, 22])
    const results = await Promise.allSettled([
      storage.put({ key, body: body(first), contentType: 'application/octet-stream', filename: 'first.bin', maxBytes: 10 }),
      storage.put({ key, body: body(second), contentType: 'application/octet-stream', filename: 'second.bin', maxBytes: 10 }),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    const winner = await storage.get({ key })
    expect(winner).not.toBeNull()
    const received = new Uint8Array(await new Response(winner!.body).arrayBuffer())
    expect([first, second].some(candidate => Buffer.from(candidate).equals(Buffer.from(received)))).toBe(true)
    expect(await storage.stat(key)).toMatchObject({ size: received.byteLength })
  })

  test('removes abandoned per-attempt temporary files with the asset cleanup key', async () => {
    const { storage, directory } = await fixture()
    const objects = join(directory, 'objects')
    await mkdir(objects, { recursive: true })
    const abandonedUpload = join(objects, `.upload-${key}-dead-attempt.tmp`)
    const abandonedMetadata = join(objects, `.meta-${key}-dead-attempt.tmp`)
    const legacyUpload = join(objects, `.upload-${key}.tmp`)
    const legacyMetadata = join(objects, `.meta-${key}.tmp`)
    const otherAsset = join(objects, '.upload-doc_01ar8z5nr9rdqag8m75zcdr002-dead-attempt.tmp')
    await Promise.all([writeFile(abandonedUpload, 'partial'), writeFile(abandonedMetadata, '{}'), writeFile(legacyUpload, 'legacy'), writeFile(legacyMetadata, '{}'), writeFile(otherAsset, 'keep')])

    await storage.delete(key)

    const remaining = await readdir(objects)
    expect(remaining).toEqual(['.upload-doc_01ar8z5nr9rdqag8m75zcdr002-dead-attempt.tmp'])
  })

  test('refuses symlinked object paths and removes only its own temporary files', async () => {
    const { storage, directory } = await fixture()
    const objects = join(directory, 'objects')
    const target = join(directory, 'outside')
    await mkdir(objects, { recursive: true })
    await writeFile(target, 'outside')
    await symlink(target, join(objects, key))
    await expect(storage.put({ key, body: body(new Uint8Array([1])), contentType: 'application/octet-stream', filename: 'x', maxBytes: 1 })).rejects.toThrow()
    expect(await readFile(target, 'utf8')).toBe('outside')
    expect((await readdir(objects)).sort()).toEqual([key])
  })
})

test('round-trips model-prefixed media keys', async () => {
  const { storage } = await fixture()
  const key = 'product_image_01ar8z5nr9rdqag8m75zcdr001'
  await storage.put({ key, body: body(new Uint8Array([1])), contentType: 'image/png', filename: 'cover.png', maxBytes: 4 })
  expect(await storage.stat(key)).toMatchObject({ key, size: 1 })
})

test('raw object keys cannot read, list or delete managed objects', async () => {
  const { storage } = await fixture()
  const raw = storage.raw!
  await storage.put({ key, body: body(new Uint8Array([9])), filename: 'cover', contentType: 'image/png', maxBytes: 4 })
  expect(await raw.get({ key })).toBeNull()
  await raw.delete(key)
  expect(await storage.stat(key)).toMatchObject({ size: 1 })
  const object = 'exports/report.pdf'
  await raw.put({ key: object, body: body(new Uint8Array([8])), filename: 'report', contentType: 'application/pdf', maxBytes: 4 })
  expect(await Array.fromAsync(raw.listKeys!())).toEqual([object])
  expect(await Array.fromAsync(storage.listKeys!())).not.toContain(object)
  await expect(raw.stat('../cover')).rejects.toThrow()
})

test('reports an unusable Media directory as a provider failure without exposing the path', async () => {
  const { storage, directory } = await fixture()
  await writeFile(join(directory, 'objects'), 'existing file')
  await expect(storage.put({ key, body: body(new Uint8Array([1])), contentType: 'image/png', filename: 'photo.png', maxBytes: 1 }))
    .rejects.toMatchObject({ code: 'PROVIDER_FAILED', message: '[PROVIDER_FAILED] Cannot prepare local Media storage. Check the directory and write permissions.' })
  expect(await readFile(join(directory, 'objects'), 'utf8')).toBe('existing file')
})

test('incomplete and inconsistent on-disk pairs are never served, including ranged reads', async () => {
  const { storage, directory } = await fixture()
  const metadata = await storage.put({ key, body: body(new Uint8Array([1, 2, 3])), filename: 'asset', contentType: 'image/png', maxBytes: 3 })
  const object = join(directory, 'objects', key)
  const manifest = object + '.meta.json'
  async function unavailable() {
    expect(await storage.stat(key)).toBeNull()
    expect(await storage.get({ key, start: 0, end: 0 })).toBeNull()
  }
  for (const patch of [{ key: 'other' }, { size: -1 }, { size: 2.5 }, { size: 4 }]) {
    await writeFile(manifest, JSON.stringify({ ...metadata, ...patch }))
    await unavailable()
  }
  await writeFile(manifest, JSON.stringify(metadata))
  await rm(object)
  await unavailable()
  await storage.delete(key)
  expect(await readdir(join(directory, 'objects'))).toEqual([])
})

test('raw keys preserve Unicode identities and enforce the byte limit before any write', async () => {
  const { storage } = await fixture()
  const raw = storage.raw!
  const name = 'ż'.repeat(70)
  const put = (key: string) => raw.put({ key, body: body(new Uint8Array([7])), filename: 'file', contentType: 'text/plain', maxBytes: 1 })
  for (const invalid of [name + 'a', 'dir//file', '/file', 'dir/.', 'dir/..', 'a\0b', '\ud800']) {
    await expect(put(invalid)).rejects.toThrow(/key/)
  }
  await put(name)
  expect(await Array.fromAsync(raw.listKeys!())).toEqual([name])
  expect(await raw.stat(name)).toMatchObject({ key: name, size: 1 })
  await raw.delete(name)
  expect(await Array.fromAsync(raw.listKeys!())).toEqual([])
})

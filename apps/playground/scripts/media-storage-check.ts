import { createAppServices } from 'aonida/internal'
import assert from 'node:assert/strict'
import { localStorage } from 'aonida'
import { join } from 'node:path'

import type { StorageObjectBody, StorageObjectMetadata, StorageProvider } from 'aonida'
import { postgres } from 'aonida/database/postgres'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const first = localStorage({ id: 'fixture-a', directory: join(storageDirectory, 'local-a') })
  const second = memoryProvider('fixture-b')
  const input = (storage: StorageProvider) => ({
    ...config,
    database: postgres({ url }),
    providers: { ...config.providers, storage: { ...config.providers?.storage, media: storage } },
  })
  let cms = await createAppServices(input(first))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64')
  let identity: { model: string; id: string }
  let key: string
  let renditionId: string
  let renditionKey: string
  try {
    const uploaded = await cms.media.upload({ model: 'assets', filename: 'provider-contract.png', contentType: 'image/png', data: {}, body: new Blob([png]).stream() })
    identity = { model: 'assets', id: uploaded.document.id }
    key = (await listKeys(first))[0]!
    assert.notEqual(key, identity.id, 'provider object identity is independent from the asset identity')
    const streamed = await cms.media.get(identity)
    assert(streamed)
    assert(!Object.hasOwn(streamed, 'key'), 'public media delivery does not expose provider object identities')
    assert.deepEqual([...new Uint8Array(await new Response(streamed.body).arrayBuffer())], [...png])
    const rendition = await cms.media.createRendition({ ...identity, recipe: { kind: 'image', output: { format: 'image/png' } }, body: new Blob([png]).stream() })
    renditionId = rendition.renditionId
    renditionKey = (await listKeys(first)).find(value => value !== key)!
    assert.equal(rendition.file.width, 1)
    assert.equal((await cms.media.renditions(identity)).length, 1)
    const renditionStream = await cms.media.get({ ...identity, renditionId })
    assert(renditionStream)
    assert.deepEqual([...new Uint8Array(await new Response(renditionStream.body).arrayBuffer())], [...png])
  } finally { await cms.close() }

  // The same key on a different provider must never expose or stand in for the existing asset.
  await second.put({ key: key!, body: new Blob([png]).stream(), contentType: 'image/png', filename: 'unrelated.png', maxBytes: png.length })
  cms = await createAppServices(input(second))
  try {
    assert.equal(await cms.media.get(identity!), null)
    assert.equal(await cms.media.stat(identity!), null)
    assert.equal(await cms.media.get({ ...identity!, renditionId: renditionId! }), null)
    assert((await cms.media.reconcile()).issues.some(issue => issue.id === identity!.id && issue.status === 'storage-unavailable'))
    assert(await first.stat(key!)); assert(await first.stat(renditionKey!))
    assert(second.has(key!))
  } finally { await cms.close() }
  cms = await createAppServices(input(first))
  try {
    const metadata = await cms.media.stat(identity!)
    assert(metadata)
    assert(!Object.hasOwn(metadata, 'key'), 'public media metadata does not expose provider object identities')
    const response = await cms.media.get(identity!)
    assert(response)
    assert(!Object.hasOwn(response, 'key'), 'public media delivery does not expose provider object identities')
    assert.deepEqual([...new Uint8Array(await new Response(response.body).arrayBuffer())], [...png])
    const renditionResponse = await cms.media.get({ ...identity!, renditionId: renditionId! })
    assert(renditionResponse)
    assert.deepEqual([...new Uint8Array(await new Response(renditionResponse.body).arrayBuffer())], [...png])
    assert(await first.stat(key!), 'the original provider still owns the stored binary')
    assert(await first.stat(renditionKey!), 'the original provider still owns the immutable rendition')
    assert(second.has(key!), 'the unrelated object remains untouched')
    await cms.media.reconcile()
    assert.equal(await cms.media.delete(identity!), true)
    assert.equal(await first.stat(key!), null, 'guarded deletion removed the binary through its persisted provider')
    assert.equal(await first.stat(renditionKey!), null, 'guarded deletion removed the rendition after the asset became unavailable')
  } finally { await cms.close() }
  console.log('Media storage contract passed: real Local Storage files, independent provider identity, opaque object keys, PostgreSQL restart recovery, streaming delivery, and guarded cleanup.')
})

async function listKeys(provider: StorageProvider): Promise<readonly string[]> {
  const keys = new Set<string>()
  for await (const key of provider.listKeys?.() ?? []) keys.add(key)
  return [...keys]
}

function memoryProvider(id: string) {
  const objects = new Map<string, { readonly metadata: StorageObjectMetadata; readonly bytes: Uint8Array }>()
  const provider: StorageProvider & { has(key: string): boolean; keys(): readonly string[] } = {
    id,
    capabilities: { rangeReads: true, directUpload: false, imageTransformations: false, videoTransformations: false, signedDelivery: false },
    async put(input) {
      if (objects.has(input.key)) throw new Error('Object identity already exists.')
      const reader = input.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        size += value.byteLength
        if (size > input.maxBytes) throw new Error('Upload too large.')
      }
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      const metadata = { key: input.key, contentType: input.contentType, filename: input.filename, size, createdAt: new Date().toISOString(),
        ...(input.width ? { width: input.width } : {}), ...(input.height ? { height: input.height } : {}) }
      objects.set(input.key, { metadata, bytes })
      return metadata
    },
    async get({ key, start = 0, end }) {
      const object = objects.get(key)
      if (!object) return null
      const last = end ?? object.bytes.length - 1
      const bytes = object.bytes.slice(start, last + 1)
      const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
      return { ...object.metadata, body, start, end: last } satisfies StorageObjectBody
    },
    async stat(key) { return objects.get(key)?.metadata ?? null },
    async *listKeys() { yield* objects.keys() },
    async delete(key) { objects.delete(key) },
    has(key) { return objects.has(key) },
    keys() { return [...objects.keys()] },
  }
  return provider
}

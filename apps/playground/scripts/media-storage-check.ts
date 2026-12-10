import { createCMS } from '@aonida/cms/internal'
import assert from 'node:assert/strict'

import type { StorageObjectBody, StorageObjectMetadata, StorageProvider } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

await withIsolatedFixture(async ({ url }) => {
  const first = memoryProvider('fixture-a')
  const second = memoryProvider('fixture-b')
  const input = (defaultStorage: string) => ({
    ...config,
    defaultStorage,
    database: postgres({ url }),
    storage: [first, second],
  })
  let cms = await createCMS(input(first.id))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64')
  let identity: { model: string; id: string }
  let key: string
  let renditionId: string
  let renditionKey: string
  try {
    const uploaded = await cms.media.upload({ model: 'assets', filename: 'provider-contract.png', contentType: 'image/png', data: {}, body: new Blob([png]).stream() })
    identity = { model: 'assets', id: uploaded.document.id }
    key = first.keys()[0]!
    assert.notEqual(key, identity.id, 'provider object identity is independent from the asset identity')
    const streamed = await cms.media.get(identity)
    assert(streamed)
    assert(!Object.hasOwn(streamed, 'key'), 'public media delivery does not expose provider object identities')
    assert.deepEqual([...new Uint8Array(await new Response(streamed.body).arrayBuffer())], [...png])
    const rendition = await cms.media.createRendition({ ...identity, recipe: { kind: 'image', output: { format: 'image/png' } }, body: new Blob([png]).stream() })
    renditionId = rendition.renditionId
    renditionKey = first.keys().find(value => value !== key)!
    assert.equal(rendition.file.width, 1)
    assert.equal((await cms.media.renditions(identity)).length, 1)
    const renditionStream = await cms.media.get({ ...identity, renditionId })
    assert(renditionStream)
    assert.deepEqual([...new Uint8Array(await new Response(renditionStream.body).arrayBuffer())], [...png])
  } finally { await cms.close() }

  // Change the configured default while keeping the original provider registered.
  cms = await createCMS(input(second.id))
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
    assert(first.has(key!), 'the original provider still owns the stored binary')
    assert(first.has(renditionKey!), 'the original provider still owns the immutable rendition')
    assert(!second.has(key!), 'the new default provider did not reinterpret the existing object key')
    await cms.media.reconcile()
    assert.equal(await cms.media.delete(identity!), true)
    assert(!first.has(key!), 'guarded deletion removed the binary through its persisted provider')
    assert(!first.has(renditionKey!), 'guarded deletion removed the rendition after the asset became unavailable')
  } finally { await cms.close() }
  console.log('Media storage contract passed: independent provider, opaque object identity, persisted provider selection and streaming delivery.')
})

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

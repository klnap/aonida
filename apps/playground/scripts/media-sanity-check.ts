import { createCMS } from '@aonida/cms/internal'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { createServerMediaProcessor } from '@aonida/cms/media/server-processing'
import { sanityStorage, type SanityStorageClient } from '@aonida/cms/storage/sanity'
import { postgres } from '@aonida/database-postgres'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

const ffmpegPath = process.env.AONIDA_FFMPEG_PATH
const ffprobePath = process.env.AONIDA_FFPROBE_PATH
if (!ffmpegPath?.startsWith('/') || !ffprobePath?.startsWith('/')) {
  throw new Error('Set AONIDA_FFMPEG_PATH and AONIDA_FFPROBE_PATH to administrator-provisioned absolute executable paths.')
}

await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const provider = fakeSanityProvider()
  const cmsConfig = {
    ...config,
    storage: [provider.storage], defaultStorage: provider.storage.id,
    database: postgres({ url }),
    serverMediaProcessor: createServerMediaProcessor({ ffmpegPath, ffprobePath }),
  }
  const sourcePath = join(storageDirectory, 'sanity-source.png')
  run(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=8x8:rate=1', '-frames:v', '1', '-y', sourcePath])
  const source = await readFile(sourcePath)
  let cms = await createCMS(cmsConfig)
  let asset: { model: string; id: string }
  let renditionId: string
  let canonicalKey: string
  try {
    const uploaded = await cms.media.upload({ model: 'assets', filename: 'sanity-original.png', contentType: 'image/png', data: {}, body: new Blob([source]).stream() })
    asset = { model: 'assets', id: uploaded.document.id }
    canonicalKey = provider.keyFor(source, 'image/png')
    assert.notEqual(canonicalKey, asset.id)
    assert.deepEqual(Buffer.from(await new Response((await cms.media.get(asset))!.body).arrayBuffer()), source)

    const rendition = await cms.media.createServerRendition({ ...asset,
      recipe: { kind: 'image', resize: { width: 4, height: 4, fit: 'contain' }, output: { format: 'image/png' } } })
    renditionId = rendition.renditionId
    assert.equal(rendition.file.width, 4)
    assert.equal(rendition.file.height, 4)
    const ranged = await cms.media.get({ ...asset, renditionId, start: 0, end: 7 })
    assert(ranged)
    assert.deepEqual([...new Uint8Array(await new Response(ranged.body).arrayBuffer())], [...source.subarray(0, 8)])
    assert.equal(ranged.start, 0)
    assert.equal(ranged.end, 7)
  } finally { await cms.close() }

  cms = await createCMS(cmsConfig)
  try {
    const original = await cms.media.get(asset!)
    assert(original, 'CMS media journal should retain the canonical Sanity object identity across restart')
    assert.deepEqual(Buffer.from(await new Response(original.body).arrayBuffer()), source)
    const rendition = await cms.media.get({ ...asset!, renditionId: renditionId! })
    assert(rendition, 'immutable rendition should survive CMS restart')
    assert.equal(rendition.contentType, 'image/png')
    assert.equal(provider.liveObjects(), 2, 'original and rendition are persisted as provider assets')
    await cms.media.reconcile()
    await cms.media.delete({ ...asset! })
    assert.equal(provider.liveObjects(), 2, 'deleting one aonida reference must preserve shared or externally owned Sanity objects')
    console.log('Sanity storage integration passed: Native Upload, canonical provider identity, range delivery, server processing, immutable rendition persistence, PostgreSQL restart, and non-destructive deletion.')
  } finally { await cms.close() }
})

function fakeSanityProvider() {
  const assets = new Map<string, { readonly document: Record<string, unknown>; readonly bytes: Uint8Array }>()
  const byURL = new Map<string, string>()
  const keyFor = (bytes: Uint8Array, contentType: string) => {
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 20)
    const ext = contentType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin'
    return contentType.startsWith('image/') ? `image-${hash}-${readUInt32(bytes, 16)}x${readUInt32(bytes, 20)}-${ext}` : `file-${hash}-${ext}`
  }
  const client: SanityStorageClient = {
    assets: { async upload(type, body, options) {
      const chunks: Uint8Array[] = []
      for await (const chunk of body) chunks.push(new Uint8Array(chunk as Uint8Array))
      const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      const id = keyFor(bytes, options.contentType)
      let url: string
      if (type === 'image') {
        const [, hash, dimensions, extension] = /^image-([A-Fa-f0-9]+)-([0-9]+x[0-9]+)-([a-z0-9]+)$/i.exec(id) ?? []
        url = `https://cdn.sanity.io/images/testproject/testdataset/${hash}-${dimensions}.${extension}`
      } else {
        const [, hash, extension] = /^file-([A-Fa-f0-9]+)-([a-z0-9]+)$/i.exec(id) ?? []
        url = `https://cdn.sanity.io/files/testproject/testdataset/${hash}.${extension}`
      }
      const document = { _id: id, _type: type === 'image' ? 'sanity.imageAsset' : 'sanity.fileAsset', _createdAt: new Date().toISOString(), url,
        originalFilename: options.filename, mimeType: options.contentType, size }
      assets.set(id, { document, bytes })
      byURL.set(url, id)
      return document
    } },
    async getDocument(id) { return assets.get(id)?.document ?? null },
  }
  const storage = sanityStorage({
    projectId: 'testproject', dataset: 'testdataset', client,
    fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input)
      const id = byURL.get(url)
      const asset = id && assets.get(id)
      if (!asset) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('range')
      if (!range) return new Response(Buffer.from(asset.bytes), { status: 200, headers: { 'content-length': String(asset.bytes.byteLength) } })
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      if (!match) return new Response(null, { status: 416 })
      const start = Number(match[1]), end = Number(match[2])
      const data = asset.bytes.slice(start, end + 1)
      return new Response(Buffer.from(data), { status: 206, headers: { 'content-length': String(data.byteLength), 'content-range': `bytes ${start}-${end}/${asset.bytes.byteLength}` } })
    }) as typeof globalThis.fetch,
  })
  return {
    storage,
    keyFor,
    bytesFor(key: string) { const value = assets.get(key); assert(value); return value.bytes },
    liveObjects() { return assets.size },
  }
}

function readUInt32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset)
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr || `${command} failed.`)
}

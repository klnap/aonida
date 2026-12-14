// Run with bun or node --expose-gc after building @aonida/storage-local.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { localStorage } from './dist/index.js'

const collect = globalThis.gc ?? globalThis.Bun?.gc
assert.ok(collect, 'Run Node with --expose-gc.')
const directory = await mkdtemp(join(tmpdir(), 'aonida-stream-'))
const mib = 1024 * 1024
const key = 'exports/large.bin'
const store = localStorage({ directory }).raw
try {
  let chunks = 0
  const body = new ReadableStream({
    pull(controller) {
      if (chunks === 1024) controller.close()
      else controller.enqueue(new Uint8Array(64 * 1024).fill(chunks++ % 256))
    },
  })
  await store.put({ key, body, maxBytes: 64 * mib, contentType: 'application/octet-stream', filename: 'large.bin' })
  collect()
  const before = process.memoryUsage()
  const reads = await Promise.all([store.get({ key }), store.get({ key })])
  await delay(500)
  collect()
  const paused = process.memoryUsage()
  console.log({ pausedArrayBufferMiB: (paused.arrayBuffers - before.arrayBuffers) / mib, pausedRssMiB: (paused.rss - before.rss) / mib })
  await reads[0].body.cancel()
  let bytes = 0
  const start = performance.now()
  for await (const chunk of reads[1].body) {
    assert.equal(chunk[0], Math.floor(bytes / 65536) % 256)
    bytes += chunk.length
  }
  assert.equal(bytes, 64 * mib)
  console.log({ bytes, remainingReadMs: performance.now() - start })
} finally { await rm(directory, { recursive: true, force: true }) }

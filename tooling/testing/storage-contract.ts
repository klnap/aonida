import { describe, expect, test } from 'vite-plus/test'
import type { StorageAdapter } from 'aonida/storage'

export interface StorageContractFixture {
  readonly storage: StorageAdapter
  readonly close?: () => void | Promise<void>
}

export interface StorageContractOptions {
  /** Shared provider objects remain addressable after removing an application reference. */
  readonly deletion: 'owned' | 'shared'
}

const key = 'asset_01ar8z5nr9rdqag8m75zcdr001'
const bytes = new Uint8Array([0, 1, 2, 255, 4, 5])
const stream = (value: Uint8Array) => new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(value); controller.close() },
})

/** Registers the portable StorageAdapter behavior checks for a provider fixture. */
export function storageContract(
  name: string,
  create: () => StorageContractFixture | Promise<StorageContractFixture>,
  options: StorageContractOptions,
) {
  describe(`${name} StorageAdapter contract`, () => {
    test('preserves binary bytes, provider identity, metadata and supported ranges', async () => {
      const fixture = await create()
      try {
        const metadata = await fixture.storage.put({ key, body: stream(bytes), contentType: 'application/octet-stream',
          filename: 'binary.bin', maxBytes: bytes.byteLength })
        expect(metadata).toMatchObject({ key: expect.any(String), contentType: 'application/octet-stream', size: 6 })
        expect(await fixture.storage.stat(metadata.key)).toMatchObject({ key: metadata.key, size: 6, contentType: 'application/octet-stream' })
        const whole = await fixture.storage.get({ key: metadata.key })
        expect(whole).not.toBeNull()
        expect([...new Uint8Array(await new Response(whole!.body).arrayBuffer())]).toEqual([...bytes])
        if (fixture.storage.capabilities.rangeReads) {
          const range = await fixture.storage.get({ key: metadata.key, start: 2, end: 4 })
          expect(range).toMatchObject({ key: metadata.key, start: 2, end: 4, size: 6 })
          expect(range && [...new Uint8Array(await new Response(range.body).arrayBuffer())]).toEqual([2, 255, 4])
        }
        expect(await fixture.storage.get({ key: 'asset_01ar8z5nr9rdqag8m75zcdr002' })).toBeNull()
        expect(await fixture.storage.stat('asset_01ar8z5nr9rdqag8m75zcdr002')).toBeNull()
      } finally { await fixture.close?.() }
    })

    test('enforces maxBytes while consuming the source stream', async () => {
      const fixture = await create()
      try {
        const oversized = new Uint8Array([0, 1, 2, 255, 4, 5, 6])
        await expect(fixture.storage.put({ key, body: stream(oversized), contentType: 'application/octet-stream',
          filename: 'oversized.bin', maxBytes: 6 })).rejects.toThrow()
        expect(await fixture.storage.stat(key)).toBeNull()
      } finally { await fixture.close?.() }
    })

    test('does not publish an object when the source stream is interrupted', async () => {
      const fixture = await create()
      try {
        const interrupted = new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new Uint8Array([0, 1])) },
          pull(controller) { controller.error(new Error('fixture source interrupted')) },
        })
        await expect(fixture.storage.put({ key, body: interrupted, contentType: 'application/octet-stream',
          filename: 'interrupted.bin', maxBytes: 16 })).rejects.toThrow()
        expect(await fixture.storage.stat(key)).toBeNull()
      } finally { await fixture.close?.() }
    })

    test(options.deletion === 'owned' ? 'deletes provider-owned objects idempotently' : 'retains shared provider objects on logical delete', async () => {
      const fixture = await create()
      try {
        const metadata = await fixture.storage.put({ key, body: stream(bytes), contentType: 'application/octet-stream',
          filename: 'binary.bin', maxBytes: bytes.byteLength })
        await fixture.storage.delete(metadata.key)
        await fixture.storage.delete(metadata.key)
        if (options.deletion === 'owned') {
          expect(await fixture.storage.stat(metadata.key)).toBeNull()
          expect(await fixture.storage.get({ key: metadata.key })).toBeNull()
        } else {
          expect(await fixture.storage.stat(metadata.key)).toMatchObject({ key: metadata.key, size: bytes.byteLength })
        }
      } finally { await fixture.close?.() }
    })
  })
}

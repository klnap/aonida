import { randomBytes } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { protection } from './encryption.js'
import { cacheCodec, encryptedCodec } from './providers/cache/codec.js'
import { createCacheCoordinator } from './providers/cache/coordinator.js'
import { memoryCache } from './providers/cache/memory.js'

const key = randomBytes(32).toString('base64')
const keys = protection({ key })
test('strict keys, authenticated purpose, context, payload and retained identifiers', () => {
  for (const bad of ['', key + ' ', key.slice(1)]) expect(() => protection({ key: bad })).toThrow()
  const data = Buffer.from('private')
  const sealed = keys.seal('field', ['name'], data)
  expect(keys.seal('field', ['name'], data)).not.toEqual(sealed)
  const next = protection({ activeKey: 'next', keys: { default: key, next: randomBytes(32).toString('base64') }, indexKey: key })
  expect(next.open('field', ['name'], sealed).bytes).toEqual(data)
  expect(next.digest(['name'], 'x')).toBe(keys.digest(['name'], 'x'))
  expect(() => keys.open('cache', ['name'], sealed)).toThrow()
  expect(() => keys.open('field', ['other'], sealed)).toThrow()
  for (const i of [0, 1, 2, 12, sealed.length - 1]) {
    const bad = Buffer.from(sealed)
    bad[i] = bad[i]! ^ 1
    expect(() => keys.open('field', ['name'], bad)).toThrow()
  }
})
test('encrypted frames reject old plaintext, substitution and damage with both storage contracts', () => {
  const sign = () => 'a'.repeat(43)
  for (const binary of [true, false]) for (const enabled of [true, false]) {
    const plain = cacheCodec(enabled, 8192)
    const codec = encryptedCodec(plain, keys, binary, 8192)
    const value = 'private'.repeat(800)
    const raw = codec.encode(value, sign)
    expect(raw.includes('private')).toBe(false)
    expect(codec.decode(raw, sign)).toBe(value)
    expect(codec.decode(raw, () => 'b'.repeat(43))).toBeNull()
    expect(codec.decode(plain.encode(value, sign), sign)).toBeNull()
    expect(codec.decode(raw.slice(0, -3), sign)).toBeNull()
  }
})
test('encrypted application cache retains CAS and tag invalidation', async () => {
  const service = createCacheCoordinator(memoryCache(), {
    namespace: 'test', representation: '1', dependencies: () => [], identity: () => '', encryption: keys,
  })
  const cache = service.scope('app', () => false)
  try {
    expect(await cache.remember('item', { tags: ['tag'] }, () => 'value')).toBe('value')
    expect(await cache.get('item')).toBe('value')
    await cache.invalidate({ tags: ['tag'] })
    expect(await cache.get('item')).toBeUndefined()
  } finally { await service.close() }
})

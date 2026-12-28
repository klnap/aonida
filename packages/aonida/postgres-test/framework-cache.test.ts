import { cache } from '../src/application/facades.js'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqliteCache } from '../src/providers/cache/sqlite.js'
import { expect, onTestFinished, test } from 'vite-plus/test'
import { Module } from '../src/models/types.js'
import { createApp } from '../src/application/instance.js'
import { createAppServices } from '../src/application/app-services.js'
import { migrate, postgres } from '../src/database/postgres/index.js'
import { memoryCache } from '../src/providers/cache/memory.js'
import { postgresCache, preparePostgresCache } from '../src/providers/cache/postgres.js'
import { redisCache } from '../src/providers/cache/redis.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

function sqlite() {
  const root = mkdtempSync(join(tmpdir(), 'aonida-provider-'))
  onTestFinished(() => rmSync(root, { force: true, recursive: true }))
  return sqliteCache({ path: join(root, 'cache.db') })
}

const providers = {
  sqlite,
  memory: () => memoryCache(),
  // Each test owns a database. Keep slot placement stable so live-key collisions
  // cannot mask invalidation behavior. content-cache.test.ts covers collisions.
  postgres: (url: string) => postgresCache({ url, namespace: 'framework-cache', secret: 'fixture-only-'.repeat(3), timeoutMs: 500 }),
  redis: () => redisCache({ url: process.env.AONIDA_CACHE_REDIS_URL!, namespace: crypto.randomUUID(), secret: crypto.randomUUID(), timeoutMs: 500 }),
  valkey: () => redisCache({ url: process.env.AONIDA_CACHE_VALKEY_URL!, namespace: crypto.randomUUID(), secret: crypto.randomUUID(), timeoutMs: 500 }),
}

for (const [name, factory] of Object.entries(providers)) {
  for (const encrypted of [true, false]) test.skipIf((name === 'redis' && !process.env.AONIDA_CACHE_REDIS_URL) || (name === 'valkey' && !process.env.AONIDA_CACHE_VALKEY_URL))(
    name + (encrypted ? ' encrypted' : '') + ' caches JSON, isolates copies and fences late fills across invalidation', async () => {
      await withDatabase(async url => {
        await migrate({ url, folder: playgroundMigrations })
        if (name === 'postgres') await preparePostgresCache(url)
        const provider = factory(url)
        const encryption = encrypted ? { key: randomBytes(32).toString('base64') } : undefined
        const start = () => createApp({ ...(encryption && { encryption }), models: [], database: { url, migrations: playgroundMigrations }, providers: { cache: provider }, logger: () => {} })
        const first = await start()
        const second = await start()
        const a = first.cache
        const b = name === 'memory' ? a : second.cache
        try {
          expect(await a.get('missing')).toBeUndefined()
          const catalog = 'Łódź 物'.repeat(600)
          expect(await a.set('catalog', catalog, { tags: ['catalog'] })).toBe(true)
          expect(await b.get('catalog')).toBe(catalog)
          expect(await b.set('catalog', catalog + '!')).toBe(true)
          expect(await a.get('catalog')).toBe(catalog + '!')
          let calls = 0
          const values = await Promise.all(Array.from({ length: 8 }, () => a.remember('summary', async () => {
            calls++
            await new Promise(resolve => setTimeout(resolve, 30))
            return { count: 1 }
          })))
          expect(calls).toBe(1)
          values[0]!.count++
          expect(values[1]!.count).toBe(1)
          expect(await b.get('summary')).toEqual({ count: 1 })
          if (a === b) expect(await second.cache.has('summary')).toBe(false)
          for (const value of [0, false, null, [], {}, '']) {
            expect(await a.set('value', value)).toBe(true)
            expect(await b.has('value')).toBe(true)
            expect(await b.get('value')).toEqual(value)
          }
          await a.set('short', 'gone', { ttl: 1 })
          await new Promise(resolve => setTimeout(resolve, 1050))
          expect(await b.has('short')).toBe(false)
          await a.set('featured', [], { tags: ['catalog', 'featured'] })
          await a.set('count', 0, { tags: ['catalog'] })
          expect(await b.invalidate({ tags: ['other', ' catalog ', 'catalog'] })).toBe(true)
          expect(await a.has('featured')).toBe(false)
          expect(await a.has('count')).toBe(false)
          expect(await a.has('summary')).toBe(true)
          for (const [key, invalidate] of [
            ['delete', () => b.delete('delete')],
            ['tags', () => b.invalidate({ tags: ['product'] })],
            ['clear', () => b.clear()],
          ] as const) {
            const started = Promise.withResolvers<void>()
            const release = Promise.withResolvers<string>()
            const options = { tags: ['product'] }
            const pending = a.remember(key, options, () => { started.resolve(); return release.promise })
            await started.promise
            expect(await invalidate()).toBe(true)
            expect(await b.remember(key, options, () => 'new')).toBe('new')
            release.resolve('old')
            expect(await pending).toBe('old')
            expect(await a.get(key)).toBe('new')
          }
        } finally { await Promise.all([first.close(), second.close()]) }
      })
    }, 30000)
}

test.each([memoryCache, sqlite])('%s module-owned views and transaction boundaries isolate cache state', async factory => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const feature = <const N extends string>(name: N) => Module({
      name,
      async setup() { await cache.set('summary', name, { tags: ['shared'] }) },
      api: () => ({ read: () => cache.get('summary'), clear: () => cache.clear() }),
    })
    const app = await createApp({ models: [], modules: [feature('inventory'), feature('billing')], database: { url, migrations: playgroundMigrations }, providers: { cache: factory() } })
    try {
      await app.cache.set('summary', 'global')
      await app.services.inventory.clear()
      expect(await app.services.inventory.read()).toBeUndefined()
      expect(await app.services.billing.read()).toBe('billing')
      expect(await app.cache.get('summary')).toBe('global')
    } finally { await app.close() }

    const services = await createAppServices({ models: [], database: postgres({ url }), providers: { cache: factory() } })
    try {
      await services.cache.set('summary', 'committed')
      await expect(services.database!.transaction(async tx => {
        expect(await services.cache.get('summary')).toBeUndefined()
        expect(await services.cache.remember('summary', () => 'uncommitted')).toBe('uncommitted')
        await tx.savepoint!(async () => { expect(await services.cache.clear()).toBe(false) })
        throw Error('rollback')
      })).rejects.toThrow('rollback')
      expect(await services.cache.get('summary')).toBe('committed')
    } finally { await services.close() }
  })
}, 30000)

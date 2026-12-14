import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { defineConfig } from '../src/application/config.js'
import { createApp } from '../src/application/instance.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { localStorage } from '../../providers/storage/local/src/index.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('named storage selects isolated raw objects and rejects unknown providers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-raw-'))
  try {
    await withDatabase(async url => {
      const database = { url, migrations: playgroundMigrations }
      await migrate({ url, folder: playgroundMigrations })
      const primary = localStorage({ directory: join(root, 'primary') })
      const backups = localStorage({ id: 'backups', directory: join(root, 'backups') })
      expect(defineConfig({ database, providers: { storage: primary } }).providers.storage.default).toBe(primary)
      const config = defineConfig({ database, providers: { storage: { default: primary, backups } } })
      const app = await createApp(config, { root: aonidaRepositoryRoot, production: false })
      try {
        const key = 'exports/report.pdf'
        await app.storage.put(key, new Uint8Array([9]))
        const backup = app.storage.use('backups')
        expect(await backup.exists(key)).toBe(false)
        await backup.put(key, new Uint8Array([8, 7]))
        expect(await backup.stat(key)).toMatchObject({ size: 2 })
        expect(await Array.fromAsync(backup.list())).toEqual([key])
        await backup.put('other', new Uint8Array([5]))
        const first = await Array.fromAsync(backup.list({ limit: 1 }))
        const rest = await Array.fromAsync(backup.list({ limit: 1, after: first[0]! }))
        expect([...first, ...rest].sort()).toEqual([key, 'other'])
        await expect(Array.fromAsync(backup.list({ limit: 1001 }))).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(await app.storage.get(key)).toMatchObject({ size: 1 })
        await backup.delete(key)
        expect(await app.storage.exists(key)).toBe(true)
        expect(() => app.storage.use('unknown')).toThrow('not configured')
      } finally { await app.close() }
      await expect(app.storage.exists('closed')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    })
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30000)

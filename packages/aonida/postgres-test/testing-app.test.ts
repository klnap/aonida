import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { createTestApp, createTestDatabase } from '../src/testing/index.js'
import { Client } from 'pg'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { defineEvent, defineOperation } from '../src/application/instance.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundAdminUrl, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('createTestApp', () => {
  test('uses the real PostgreSQL lifecycle and isolates application fakes', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const protectedOperation = defineOperation({
        name: 'testing.protected', input: z.object({}), access: { permission: 'documents:read' },
        run: () => 'must not run',
      })
      const event = defineEvent({ name: 'testing.completed', schema: z.object({ id: z.string() }) })
      const config = {
        models: [],
        modules: [{ name: 'testingOperations', events: [event], operations: [protectedOperation] }],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'test-application-fakes-secret-32-characters' },
        // Test apps must not inherit an external upload transport without an explicit replacement.
        providers: { upload: { id: 'external-test', endpoint: 'https://upload.example.test', storage: 'local', protocol: 'fixture-v1', secret: crypto.randomUUID() } },
      }
      const first = await createTestApp(config, { root: aonidaRepositoryRoot })
      const second = await createTestApp({ ...config, authentication: { ...config.authentication, baseURL: 'http://127.0.0.1:4179' } }, { root: aonidaRepositoryRoot })
      try {
        expect(await first.ready()).toBe(true)
        await expect(first.api.find({ model: 'article' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        await expect(first.api.create({ model: 'article', data: {} })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        await expect(first.api.execute('testing.protected', {})).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        await expect(first.api.execute('testing.missing', {})).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        await expect(first.as(new Request('http://127.0.0.1:4178/'), protectedOperation, {})).rejects.toThrow('unauthenticated')
        await expect(first.as(new Request('http://127.0.0.1:4178/'), 'testing.protected', {})).rejects.toThrow('unauthenticated')
        const handled: string[] = []
        first.events.on(event, ({ payload }) => { handled.push(payload.id) })
        await first.events.emit(event, { id: 'one' })
        expect(first.fake.events.calls.all).toEqual([{ name: 'testing.completed', payload: { id: 'one' } }])
        expect(handled).toEqual(['one'])
        expect(second.fake.events.calls.all).toEqual([])

        const job = await first.jobs.enqueue('testing.job', { id: 'one' })
        expect(job.status).toBe('queued')
        const batch = await first.jobs.batch([{ name: 'testing.job', input: { id: 'two' } }])
        const chain = await first.jobs.chain([{ name: 'testing.job', input: { id: 'three' } }])
        expect(batch).toMatchObject({ status: 'queued', total: 1 })
        expect(chain).toMatchObject({ status: 'queued', total: 1, completedSteps: 0 })
        expect(first.fake.queue.calls.all.slice(1)).toEqual([
          { method: 'batch', input: [{ name: 'testing.job', input: { id: 'two' } }] },
          { method: 'chain', input: [{ name: 'testing.job', input: { id: 'three' } }] },
        ])
        expect(first.fake.queue.calls.all).toHaveLength(3)
        expect(second.fake.queue.calls.all).toEqual([])

        const notification = await first.notifications.send({ type: 'comment.mentioned', recipients: ['user:test'], data: {}, idempotencyKey: 'test-mention-1' })
        expect(notification.created).toBe(1)
        expect(first.fake.notify.calls.all).toHaveLength(1)

        const message = await first.email.send({ to: 'editor@example.test', subject: 'Test', text: 'message' })
        expect(message.accepted).toBe(true)
        expect(first.fake.email.calls.all).toHaveLength(1)

        const storage = first.storage.use('media')
        expect(() => first.storage.use('missing')).toThrow()
        const metadata = await storage.put('captured', new Uint8Array([9]), { filename: 'captured.bin' })
        expect(metadata.key).toBe('captured')
        expect(first.fake.storage.media?.calls.all).toEqual([{ method: 'put', key: 'captured', contentType: 'application/octet-stream', filename: 'captured.bin', maxBytes: 1 }])
        expect(second.fake.storage.media?.calls.all).toEqual([])
        await first.cleanup()
        expect(await first.ready()).toBe(false)
        expect(await second.ready()).toBe(true)
        await second.events.emit(event, { id: 'peer' })
        expect(handled).toEqual(['one'])
        expect(second.fake.events.calls.all.at(-1)).toEqual({ name: 'testing.completed', payload: { id: 'peer' } })
      } finally {
        await Promise.all([first.cleanup(), second.cleanup()])
      }
    })
  }, 30_000)
})

describe('createTestDatabase', () => {
  test('creates a migrated disposable PostgreSQL database and idempotently disposes it', async () => {
    const database = await createTestDatabase({ adminUrl: playgroundAdminUrl, migrations: playgroundMigrations })
    try {
      expect(database.name).toMatch(/^aonida_test_[a-f0-9]{32}$/)
      expect(new URL(database.url).pathname).toBe(`/${database.name}`)
      expect(database.migrations.applied.length).toBeGreaterThan(0)
      const app = await createTestApp({ models: [], database: { url: database.url, migrations: playgroundMigrations } }, { root: aonidaRepositoryRoot })
      try { expect(await app.ready()).toBe(true) }
      finally { await app.cleanup() }
    } finally {
      await database.dispose()
      await database.dispose()
    }
  }, 30_000)

  test('removes its generated database when migration setup fails', async () => {
    const admin = new Client({ connectionString: playgroundAdminUrl })
    const migrations = await mkdtemp(join(tmpdir(), 'aonida-invalid-test-migrations-'))
    await admin.connect()
    try {
      await mkdir(join(migrations, 'meta'))
      await writeFile(join(migrations, 'meta/_journal.json'), '{invalid json')
      const before = (await admin.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE 'aonida_test_%' ORDER BY datname`)).rows.map(row => row.datname)
      await expect(createTestDatabase({ adminUrl: playgroundAdminUrl, migrations })).rejects.toThrow()
      const after = (await admin.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE 'aonida_test_%' ORDER BY datname`)).rows.map(row => row.datname)
      expect(after).toEqual(before)
    } finally { await admin.end(); await rm(migrations, { recursive: true, force: true }) }
  }, 30_000)
})

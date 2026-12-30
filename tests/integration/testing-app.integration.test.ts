import { describe, expect, test, vi } from 'vite-plus/test'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createTestApp, createTestDatabase, factories, fakeEvents } from '../../packages/aonida/src/testing/index.js'
import { Client } from 'pg'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Event, Operation, createAppHost } from '../../packages/aonida/src/application/instance.js'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { diffSchema } from '../../packages/aonida/src/database/postgres/migrations.js'
import { Model, reference, text } from '../../packages/aonida/src/models/declarations.js'
import { Module } from '../../packages/aonida/src/models/types.js'
import { randomBytes } from 'node:crypto'
import { aonidaRepositoryRoot, playgroundAdminUrl, playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const { z } = createRequire(new URL('../../packages/aonida/package.json', import.meta.url))('zod')

function assertEffects(records: number, notifications: readonly unknown[]) {
  expect(notifications).toHaveLength(records)
}

describe('createTestApp', () => {
  test('uses the real PostgreSQL lifecycle and isolates application fakes', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const protectedOperation = Operation.mutation({
        name: 'testing.protected', input: z.object({}), access: { permission: 'documents:read' },
        run: () => 'must not run',
      })
      const event = Event({ name: 'testing.completed', schema: z.object({ id: z.string() }) })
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
        expect(first.fake.email.calls.all).toEqual([{ method: 'send', recipients: 1, hasHtml: false, hasText: true }])
        const sentinel = 'private-test-email-body'
        first.fake.email.failNext(new Error(sentinel))
        const failedDelivery = await first.email.send({ to: 'reader@example.test', subject: sentinel, text: sentinel })
          .catch(error => error as Error & { code?: string })
        expect(failedDelivery).toMatchObject({ code: 'PROVIDER_FAILED' })
        if (!(failedDelivery instanceof Error)) throw new Error('Configured delivery failure was ignored.')
        expect(failedDelivery.message).not.toContain(sentinel)
        expect(JSON.stringify(first.fake.email.calls.all)).not.toContain(sentinel)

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

  test('runs typed operations with an authenticated actor, declared peers, rollback and concurrent idempotency', async () => {
    const runFixture = (day: string) => withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const model = Model({ name: 'testingRecord', schema: { title: text() } })
      const schema = compilePostgresSchema(compileAppSchema({ models: [model] }))
      const plan = await diffSchema({ url, schema })
      await sql.begin(async transaction => {
        for (const statement of plan) await transaction.unsafe(statement)
      })

      // Deliberately faulty adapter for comparison with the transactional Outbox.
      const early = fakeEvents()
      const recorded = Event({ name: 'testing.recorded', durable: true, schema: z.string() })
      const deliveries = () => sql`select event_id from public.content_outbox_delivery where target='@testing.notify'`
      let now = '2040-01-02T03:04:05.000Z'
      const clock = Module({ name: 'clock', api: { now: () => now } })
      const operation = Operation.mutation({
        name: 'testing.record', workflow: 'transactional', idempotent: true,
        access: { permission: 'documents:read' },
        input: z.object({ title: z.string(), fail: z.boolean().default(false) }),
        output: z.object({ id: z.string(), actor: z.string(), now: z.string() }),
        authorizeReplay: ({ actor, result }) => actor.id === result.actor,
        async run({ app, ctx, input }) {
          if (!app.modules.has('clock') || app.modules.optional('calendar') !== undefined)
            throw new Error('The operation peer scope does not match its declarations.')
          const currentClock = app.modules.get('clock') as { now(): string }
          const record = await ctx.documents.create({ model: 'testingRecord', data: { title: input.title } })
          early.capture(recorded.name, record.id)
          await app.events.emit(recorded, record.id)
          if (input.fail) throw new Error('injected operation failure')
          return { id: record.id, actor: ctx.actor.id, now: currentClock.now() }
        },
      })
      const owner = Module({
        name: 'testingOperations',
        modules: { required: ['clock'], optional: ['calendar'] },
        operations: [operation],
        events: [recorded],
        subscriptions: [app => app.events.on(recorded, () => {}, { id: 'testing.notify' })],
      })
      const baseURL = 'http://127.0.0.1:4178'
      const secret = 'testing-operation-secret-with-32-characters'
      const credentials = { name: 'Test owner', email: `testing-owner-${day}@example.test`, password: 'a-secure-owner-password-2040' }
      const config = {
        models: [model],
        modules: [clock, owner],
        delivery: { outbox: { source: 'https://example.test/', targets: [] } },
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL, secret },
        encryption: { key: randomBytes(32).toString('base64') },
      }
      const bootstrap = await createAppHost(config, { root: aonidaRepositoryRoot })
      let app: Awaited<ReturnType<typeof createTestApp>> | undefined
      try {
        await bootstrap.authentication.provisionSuperAdmin(credentials)
        const signedIn = await bootstrap.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
          method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
          body: JSON.stringify({ email: credentials.email, password: credentials.password }),
        }), '127.0.0.1')
        expect(signedIn.ok).toBe(true)
        const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        const request = new Request(baseURL + '/', { headers: { cookie } })
        app = await createTestApp(config, { root: aonidaRepositoryRoot })

        const authentication = await app.auth.authenticate(request)
        expect(authentication.status).toBe('ok')
        if (authentication.status !== 'ok') throw new Error('Disposable fixture sign-in did not create an actor.')
        await expect(app.as(new Request(baseURL + '/'), operation, { title: 'denied', fail: false }))
          .rejects.toThrow('unauthenticated')
        const denied = await app.api.find({ model: 'testingRecord', pagination: { total: true } }, { actor: authentication.actor })
        expect(denied.pagination).toMatchObject({ total: { items: 0 } })
        assertEffects(0, early.calls.all)
        assertEffects(0, await deliveries())

        now = `2040-02-${day}T04:05:06.000Z`
        await expect(app.as(request, operation, { title: 'rolled back', fail: true }, { idempotencyKey: 'fixture-operation-rollback' }))
          .rejects.toMatchObject({ code: 'OPERATION_FAILED' })
        const afterRollback = await app.api.find({ model: 'testingRecord', pagination: { total: true } }, { actor: authentication.actor })
        expect(afterRollback.pagination).toMatchObject({ total: { items: 0 } })

        assertEffects(afterRollback.results.length, await deliveries())
        expect(() => assertEffects(afterRollback.results.length, early.calls.all)).toThrow()
        early.calls.clear()
        const execute = () => app!.as(request, operation, { title: 'committed', fail: false }, { idempotencyKey: 'fixture-operation-commit' })
        const attempts = await Promise.allSettled([execute(), execute()])
        expect(attempts.some(result => result.status === 'fulfilled')).toBe(true)
        const first = await execute()
        for (const result of attempts) {
          if (result.status === 'fulfilled') expect(result.value).toEqual(first)
          else expect(result.reason).toMatchObject({ code: 'OPERATION_IN_PROGRESS' })
        }
        expect(first.actor).toBe(authentication.actor.id)
        expect(first.now).toBe(now)
        const afterConcurrentCalls = await app.api.find({ model: 'testingRecord', pagination: { total: true } }, { actor: authentication.actor })
        expect(afterConcurrentCalls.pagination).toMatchObject({ total: { items: 1 } })
        assertEffects(afterConcurrentCalls.results.length, await deliveries())
        assertEffects(afterConcurrentCalls.results.length, early.calls.all)
        expect(early.calls.all).toEqual([{ name: recorded.name, payload: first.id }])
        expect(afterConcurrentCalls.results[0]?.id).toBe(first.id)
        return first.actor
      } finally {
        await Promise.all([app?.cleanup(), bootstrap.close()])
      }
    })
    const actors = await Promise.all([runFixture('03'), runFixture('04')])
    expect(actors[0]).not.toBe(actors[1])
  }, 30_000)
})

describe('createTestDatabase', () => {
  test('rejects remote, application and query-configured targets before connecting', async () => {
    for (const adminUrl of [
      'postgres://postgres@192.0.2.10/postgres',
      'postgres://postgres@127.0.0.1/application',
      'postgres://postgres@localhost/postgres?sslmode=require',
    ]) {
      await expect(createTestDatabase({ adminUrl, migrations: playgroundMigrations }))
        .rejects.toThrow('local postgres or template1 database')
    }
  })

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

  test('writes linked fixtures only to the opted-in database through an authenticated session', async () => {
    const database = await createTestDatabase({ adminUrl: playgroundAdminUrl, migrations: playgroundMigrations })
    const author = Model({ name: 'fixtureAuthor', schema: { name: text() } })
    const article = Model({ name: 'fixtureArticle', schema: { title: text(), author: reference('fixtureAuthor') } })
    const baseURL = 'http://127.0.0.1:4178'
    const config = {
      models: [author, article], database: { url: database.url, migrations: playgroundMigrations },
      authentication: { baseURL, secret: randomBytes(32).toString('hex') },
    }
    try {
      await expect(createTestApp({ ...config, database: { url: 'invalid' } }, { fixtures: database })).rejects.toThrow('live matching')
      await expect(createTestApp(config, { fixtures: { ...database } })).rejects.toThrow('live matching')
      await expect(createTestApp(config, { fixtures: database, providers: {} })).rejects.toThrow('isolated provider')
      const schema = compilePostgresSchema(compileAppSchema(config))
      const client = new Client({ connectionString: database.url })
      await client.connect()
      try {
        await client.query('BEGIN')
        for (const statement of await diffSchema({ url: database.url, schema })) await client.query(statement)
        await client.query('COMMIT')
      } finally { await client.end() }
      const bootstrap = await createAppHost(config, { root: aonidaRepositoryRoot })
      try {
        const credentials = { name: 'Fixture owner', email: 'owner@example.test', password: randomBytes(24).toString('hex') }
        await bootstrap.authentication.provisionSuperAdmin(credentials)
        const signedIn = await bootstrap.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
          method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
          body: JSON.stringify({ email: credentials.email, password: credentials.password }),
        }), '127.0.0.1')
        const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        const request = new Request(baseURL, { headers: { cookie } })
        const seedRoot = await mkdtemp(join(tmpdir(), 'aonida-named-seed-'))
        await mkdir(join(seedRoot, 'seeds'))
        await writeFile(join(seedRoot, 'seeds', 'blog.ts'), `
          import { Model, text, reference } from ${JSON.stringify(join(import.meta.dirname, '../../packages/aonida/src/models/declarations.ts'))}
          export default run => {
            const author = Model({ name: 'fixtureAuthor', schema: { name: text() } })
            const article = Model({ name: 'fixtureArticle', schema: { title: text(), author: reference('fixtureAuthor') } })
            const writer = run.define(author, ({ key }) => ({ name: key })).build()
            const posts = run.define(article, ({ key }) => ({ title: key, author: writer.key })).buildMany(20)
            return [writer, ...posts]
          }
        `)
        const app = await createTestApp(config, { fixtures: database, root: aonidaRepositoryRoot, seedRoot })
        try {
          await expect(app.applySeedScenario(new Request(baseURL), 'blog', { seed: 42 })).rejects.toThrow('authenticated')
          const authenticated = await app.auth.authenticate(request)
          if (authenticated.status !== 'ok') throw new Error('Expected the signed-in fixture owner.')
          const plan = JSON.parse(execFileSync('bun', [
            join(aonidaRepositoryRoot, 'packages/aonida/src/cli.ts'), 'seed', 'blog', '--plan', '--seed', '42', '--json',
          ], { cwd: seedRoot, encoding: 'utf8' }))
          expect(plan).toMatchObject({ scenario: 'blog', seed: 42 })
          expect(plan.records).toHaveLength(21)
          for (const model of [author.id, article.id]) {
            const empty = await app.api.find({ model, pagination: { total: true } }, { actor: authenticated.actor })
            expect(empty.pagination).toMatchObject({ total: { items: 0 } })
          }
          const seeded = await app.applySeedScenario(request, 'blog', { seed: 42 })
          expect(plan.records).toEqual(seeded.map(({ key }) => expect.objectContaining({ key, status: 'planned' })))
          expect(seeded.every(result => result.status === 'created')).toBe(true)
          expect((await app.applySeedScenario(request, 'blog', { seed: 42 })).every(result => result.status === 'unchanged')).toBe(true)
          const run = factories({ seed: 42, now: '2026-01-01T00:00:00Z' })
          const sample = run.define(author, ({ key }) => ({ name: key })).build()
          await expect(app.createFixture(new Request(baseURL), sample)).rejects.toThrow('authenticated')
          const saved = await app.createFixture(request, sample)
          const articles = run.define(article, ({ key }) => ({ title: key, author: saved.id }))
          for (const row of articles.buildMany(20)) {
            const result = await app.createFixture(request, row)
            expect(result).toMatchObject({ title: row.key, author: saved.id })
          }
          expect(app.fake.email.calls.all).toHaveLength(0)
          expect(app.fake.queue.calls.all).toHaveLength(0)
        } finally { await app.cleanup(); await rm(seedRoot, { recursive: true, force: true }) }
      } finally { await bootstrap.close() }
    } finally { await database.dispose() }
    await expect(createTestApp(config, { fixtures: database })).rejects.toThrow('live matching')
  }, 30_000)

  test('removes its generated database when migration setup fails', async () => {
    const admin = new Client({ connectionString: playgroundAdminUrl })
    const migrations = await mkdtemp(join(tmpdir(), 'aonida-invalid-test-migrations-'))
    await admin.connect()
    try {
      await mkdir(join(migrations, 'meta'))
      await writeFile(join(migrations, 'meta/_journal.json'), '{invalid json')
      const queries = vi.spyOn(Client.prototype, 'query')
      try {
        await expect(createTestDatabase({ adminUrl: playgroundAdminUrl, migrations })).rejects.toThrow()
        // Other fixtures may create or drop their databases during this failure.
        const create = queries.mock.calls.map(args => String(args[0])).find(query => query.startsWith('CREATE DATABASE'))
        const name = create?.match(/^CREATE DATABASE "(aonida_test_[a-f0-9]{32})"$/)?.[1]
        expect(name).toBeDefined()
        const remaining = await admin.query('SELECT datname FROM pg_database WHERE datname = $1', [name])
        expect(remaining.rows).toEqual([])
      } finally { queries.mockRestore() }
    } finally { await admin.end(); await rm(migrations, { recursive: true, force: true }) }
  }, 30_000)
})

import { test, expect } from 'vite-plus/test'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { Module, Operation, Model, Job, Event, OperationError } from '../src/index.js'
import { text } from '../src/models/declarations.js'
import { createAppHost } from '../src/application/instance.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { migrate, diffSchema } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { playgroundMigrations as folder, withDatabase, type TestSQL } from '../../../tooling/testing/postgres/support.js'
import { createDocumentId } from '../src/models/identity.js'
import { login, access } from './testing/workflows.js'

test('operation grants, atomic history, retry, contention and independent budget', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const model = 'reservation'
    const access = { permission: 'documents:read' } as const
    const controlled = { write: { operations: ['stock.reserve'] } }
    const stock = Model({ name: model, localization: 'none', lifecycle: { drafts: true, revisions: true },
      schema: { label: text({ required: false }), state: text({ required: false, access: controlled, defaultValue: 'free' }) } })
    const job = Job({ name: 'stock.dispatch', input: z.string(), async run() {} })
    const event = Event({ name: 'stock.reserved', schema: z.string(), durable: true })
    const input = z.object({ id: z.string(), version: z.number() })
    const allocated = Model({ name: 'allocation', localization: 'none', schema: { item: text({ required: false }) } })
    const allocate = Operation.mutation({
      name: 'warehouse.allocate', input: z.string(), access,
      async run({ ctx, input }) { await ctx.documents.create({ model: 'allocation', data: { item: input } }) },
    })
    const warehouse = Module({ name: 'warehouse', models: [allocated], api: { allocate } })
    let stop = ''
    let pause: (() => Promise<void>) | undefined
    function checkpoint(step: string) {
      if (stop === step) throw new OperationError('BUSINESS_CONFLICT', 'Aborted')
    }
    let detached!: () => Promise<unknown>
    let allowed = true
    const reserve = Operation.mutation({
      name: 'stock.reserve', input, output: z.object({ id: z.string() }), access, management: true,
      rateLimit: { limit: 30, window: 60 }, idempotent: true,
      async authorizeReplay({ documents, result }) {
        return allowed && !!await documents.findById({ model, id: result.id })
      },
      async run({ ctx, app, input: { id, version } }) {
        const update = () => ctx.documents.update({ model, id, expectedVersion: version, data: { state: 'reserved' } })
        detached = update
        const current = await ctx.documents.findById({ model, id })
        if (!current) throw new OperationError('BUSINESS_CONFLICT', 'Missing stock')
        await update()
        checkpoint('change')
        const peer = app.modules.get('warehouse') as { allocate(id: string): Promise<void> }
        await peer.allocate(id)
        checkpoint('allocation')
        await ctx.history.append({ resource: { model, id }, action: 'reserved' })
        checkpoint('history')
        await app.jobs.enqueue(job.name, id)
        checkpoint('job')
        await app.events.emit(event, id)
        checkpoint('event')
        // The observer must see none of these writes even after the last registration.
        await pause?.()
        return { id }
      },
    })
    const other = Operation.mutation({ name: 'stock.other', input, access, run: ({ ctx,input }) =>
      ctx.documents.update({ model, id: input.id, data: { state: 'reserved' }, expectedVersion: input.version }) })
    const callbacks: string[] = []
    const publish = Operation.mutation({
      name: 'stock.publish', access, input, idempotent: true, output: z.string(),
      authorizeReplay: ({ actor, result }) => actor.id === result,
      async run({ ctx, app, input: { id, version } }) {
        await ctx.documents.publish({ model, id, expectedVersion: version })
        await app.jobs.enqueue(job.name, id)
        await app.events.emit(event, id)
        return ctx.actor.id
      },
    })
    const feature = Module({ name: 'stock', hooks: [
      { model, onPublicContentChange() { callbacks.push('first'); throw Error('Observer offline') } },
      { model, onPublicContentChange() { callbacks.push('second') } },
    ], modules: { required: ['warehouse'] }, models: [stock], operations: [reserve,other,publish], jobs: [job], events: [event],
      subscriptions: [app => app.events.on(event, () => {}, { id: 'stock.notify' })] })
    const encryption = { key: randomBytes(32).toString('base64') }
    const config = { models: [], modules: [warehouse,feature], encryption, database: { url, migrations: folder },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
      delivery: { outbox: { source: 'https://example.test/', targets: [] } } }
    const schema = compilePostgresSchema(compileAppSchema({ models: [], modules: [warehouse,feature], encryption }))
    for (const statement of await diffSchema({ url, schema })) await sql.unsafe(statement)
    const host = await createAppHost(config, { production: false })
    const { app } = host
    try {
      const credentials = { name: 'Owner', email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin(credentials)
      const actor = await login(host, credentials.email, credentials.password)
      const intent = { actor, idempotencyKey: crypto.randomUUID() }
      const denied = { code: 'RECORD_ACCESS_DENIED' }
      await expect(app.api.create({ model, data: { state: 'reserved' } }, { actor })).rejects.toMatchObject(denied)
      const { id } = await app.api.create({ model, data: { label: 'Final unit' } }, { actor })
      const request = { id, version: 1 }
      await expect(app.api.execute(other, request, { actor })).rejects.toMatchObject(denied)
      const run = () => app.api.execute(reserve, request, intent)
      const deliveries = () => sql`select event_id from public.content_outbox_delivery where target='@stock.notify'`
      const allocations = () => sql`select id from allocation`
      const history = () => sql`select * from public.operation_logs where action='business.stock.stock.reserve.reserved'`
      const jobs = () => sql`select id from public.cms_job_execution where job_name='stock.dispatch'`
      const empty = async () => {
        for (const load of [history, jobs, deliveries, allocations]) expect(await load()).toHaveLength(0)
        expect(await sql`select * from operation_receipts`).toHaveLength(0)
        expect(await sql`select snapshot->>'state' as state, version from reservation_revisions where document_id=${id} and status='draft'`).toMatchObject([{ state: 'free', version: 1 }])
      }
      for (stop of ['change', 'allocation', 'history', 'job', 'event']) {
        await expect(run()).rejects.toMatchObject({ code: 'BUSINESS_CONFLICT' })
        await empty()
      }
      stop = ''
      const locked = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      pause = async () => { locked.resolve(); await resume.promise }
      const first = run()
      await locked.promise
      try {
        await empty()
        await expect(run()).rejects.toMatchObject({ code: 'OPERATION_IN_PROGRESS' })
        await expect(app.api.execute(reserve, request, { actor, idempotencyKey: crypto.randomUUID() }))
          .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
      } finally { resume.resolve() }
      await expect(first).resolves.toEqual({ id })
      pause = undefined
      expect(await deliveries()).toHaveLength(1)
      expect(await allocations()).toHaveLength(1)
      expect(await sql`select count from rate_limit where key like 'business:%'`).toMatchObject([{ count: 8 }])
      expect(await run()).toEqual({ id })
      expect(await history()).toHaveLength(1)
      expect(await jobs()).toHaveLength(1)
      expect(await sql`select * from operation_receipts`).toHaveLength(1)
      await expect(detached()).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await expect(app.api.execute(reserve, { id,version: 2 }, intent)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
      expect(await deliveries()).toHaveLength(1)
      const separateSession = await login(host, credentials.email, credentials.password)
      await expect(app.api.execute(reserve, request, { ...intent, actor: separateSession })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await sql`select * from operation_receipts`).toHaveLength(1)
      allowed = false
      await expect(run()).rejects.toMatchObject(denied)
      const next = await app.api.create({ model, data: { label: 'Race' } }, { actor })
      const race = () => app.api.execute(reserve, { id: next.id, version: 1 }, { actor, idempotencyKey: crypto.randomUUID() })
      const winners = await Promise.allSettled([race(),race()])
      expect(winners.filter(item => item.status === 'fulfilled')).toHaveLength(1)
      expect(['REFERENCE_BUSY','CONCURRENCY_CONFLICT']).toContain(winners.find(item => item.status === 'rejected')?.reason.code)
      await expect(race()).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await history()).toHaveLength(2)
      expect(await deliveries()).toHaveLength(2)
      expect(await jobs()).toHaveLength(2)
      expect(await allocations()).toHaveLength(2)
      const draft = await app.api.create({ model, data: { label: 'Publish once' } }, { actor })
      const key = crypto.randomUUID()
      const send = () => app.api.execute(publish, { id: draft.id, version: 1 }, { actor, idempotencyKey: key })
      await expect(send()).rejects.toMatchObject({ code: 'AFTER_COMMIT_FAILED', outcome: 'committed' })
      const verifyCommit = async () => {
        expect(callbacks).toEqual(['first'])
        expect(await sql`select id from reservation where id=${draft.id} and published_at is not null`).toHaveLength(1)
        expect(await jobs()).toHaveLength(3)
        expect(await deliveries()).toHaveLength(3)
      }
      await verifyCommit()
      await expect(send()).resolves.toBe(actor.id)
      await verifyCommit()
      const nestedBudget = Operation.mutation({ name: 'stock.nestedBudget', access, input: z.string(),
        run: ({ app }) => app.rateLimit.consume({ key: 'nested', limit: 1, window: 60 }) })
      await expect(app.api.execute(nestedBudget, id, { actor })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const consume = () => app.rateLimit.consume({ key: 'test', limit: 3, window: 1 })
      const calls = await Promise.all(Array.from({ length: 10 }, consume))
      expect(calls.filter(item => item.allowed)).toHaveLength(3)
      expect(calls.find(item => !item.allowed)?.retryAfter).toBe(1)
      await new Promise(resolve => setTimeout(resolve, 1100))
      expect((await consume()).allowed).toBe(true)
      await sql`ALTER TABLE public.rate_limit RENAME TO offline_budget`
      try {
        await expect(consume()).rejects.toMatchObject({ code: 'LIMIT_UNAVAILABLE' })
        await expect(race()).rejects.toMatchObject({ code: 'LIMIT_UNAVAILABLE' })
      } finally { await sql`ALTER TABLE public.offline_budget RENAME TO rate_limit` }
    } finally { await host.close() }
  })
}, 30000)

test('closing a writer drains its admitted transaction without crossing host or database boundaries', async () => {
  await withDatabase(async (url, sql) => withDatabase(async (otherUrl, otherSql) => {
    const model = 'checkpointItem'
    const item = Model({ name: model, localization: 'none', schema: { title: text() } })
    const job = Job({ name: 'recovery.index', input: z.string(), async run() {} })
    const event = Event({ name: 'recovery.changed', schema: z.string(), durable: true })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const change = Operation.mutation({
      name: 'recovery.change', access, workflow: 'transactional', idempotent: true,
      input: z.object({ id: z.string(), title: z.string(), version: z.number() }),
      output: z.object({ id: z.string(), actor: z.string() }),
      authorizeReplay: ({ actor, result }) => actor.id === result.actor,
      async run({ input, ctx, app }) {
        await ctx.documents.update({ model, id: input.id, expectedVersion: input.version, data: { title: input.title } })
        await app.jobs.enqueue(job.name, input.id)
        await app.events.emit(event, input.id)
        entered.resolve()
        await release.promise
        return { id: input.id, actor: ctx.actor.id }
      },
    })
    const owner = Module({ name: 'recovery', models: [item], operations: [change], jobs: [job], events: [event],
      subscriptions: [app => app.events.on(event, () => {}, { id: 'recovery.notify' })] })
    const prepare = async (target: string, database: TestSQL) => {
      await migrate({ url: target, folder })
      const encryption = { key: randomBytes(32).toString('base64') }
      const schema = compilePostgresSchema(compileAppSchema({ models: [], modules: [owner], encryption }))
      for (const statement of await diffSchema({ url: target, schema })) await database.unsafe(statement)
      return {
        models: [], modules: [owner], database: { url: target, migrations: folder },
        encryption,
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
        delivery: { outbox: { source: 'https://example.test/', targets: [] } },
      }
    }
    const shared = await prepare(url, sql)
    const isolated = await prepare(otherUrl, otherSql)
    const hosts: Awaited<ReturnType<typeof createAppHost>>[] = []
    const open = async (config: typeof shared) => {
      const host = await createAppHost(config, { production: false, startOutboxWorker: false })
      hosts.push(host)
      return host
    }
    const ledger = async (database: TestSQL) => ({
      jobs: (await database`SELECT id FROM public.cms_job_execution WHERE job_name='recovery.index'`).length,
      events: (await database`SELECT event_id FROM public.content_outbox_delivery WHERE target='@recovery.notify'`).length,
      receipts: (await database`SELECT * FROM public.operation_receipts`).length,
    })
    const sessions = async (database: TestSQL) => {
      const [row] = await database`SELECT count(*)::int AS clients FROM pg_stat_activity
        WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()`
      return row?.clients
    }
    const before = await Promise.all([sessions(sql), sessions(otherSql)])
    try {
      const a = await open(shared)
      const b = await open(shared)
      const c = await open(isolated)
      const credentials = { name: 'Owner', email: 'owner@example.test', password: crypto.randomUUID() }
      await a.authentication.provisionSuperAdmin(credentials)
      await c.authentication.provisionSuperAdmin(credentials)
      // Receipts are scoped to a verified session. Authenticate the same cookie independently on each host.
      const origin = shared.authentication.baseURL
      const response = await a.authentication.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email: credentials.email, password: credentials.password }),
      }), '127.0.0.1')
      expect(response.ok).toBe(true)
      const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
      const authenticate = (host: typeof a) => host.app.auth.authenticate(new Request(origin, { headers: { cookie } }))
      const [first, second, unrelated] = await Promise.all([authenticate(a), authenticate(b), authenticate(c)])
      if (first.status !== 'ok' || second.status !== 'ok') throw Error('Shared fixture session was not recognized')
      expect(unrelated.status).not.toBe('ok')
      const writer = first.actor
      const peer = second.actor
      const separate = await login(c, credentials.email, credentials.password)
      expect(peer.id).toBe(writer.id)
      expect(separate.id).not.toBe(writer.id)
      const id = createDocumentId('checkpoint_item')
      const identity = { model, id }
      await a.services.api.create({ ...identity, data: { title: 'initial' } })
      await c.services.api.create({ ...identity, data: { title: 'isolated' } })
      const input = { id, title: 'committed', version: 1 }
      const idempotencyKey = crypto.randomUUID()
      const pending = a.app.api.execute(change, input, { actor: writer, idempotencyKey })
      await Promise.race([entered.promise, pending.then(() => { throw Error('Writer skipped commit barrier') })])
      const closing = Promise.all([a.close(), a.close()])
      try {
        expect(await a.app.ready()).toBe(false)
        await expect(a.app.api.findById(identity, { actor: writer })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        await expect(b.app.api.findById(identity, { actor: peer })).resolves.toMatchObject({ title: 'initial' })
        await expect(b.app.api.execute(change, { ...input, title: 'lost' }, { actor: peer, idempotencyKey: crypto.randomUUID() }))
          .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
        expect(await ledger(sql)).toEqual({ jobs: 0, events: 0, receipts: 0 })
      } finally { release.resolve(); await Promise.all([pending, closing]) }
      // Discard the first response. Only the surviving host can reconcile the intent.
      await expect(b.app.api.execute(change, input, { actor: peer, idempotencyKey })).resolves.toEqual({ id, actor: peer.id })
      await expect(b.app.api.findById(identity, { actor: peer })).resolves.toMatchObject({ title: 'committed', version: 2 })
      await expect(c.app.api.findById(identity, { actor: separate })).resolves.toMatchObject({ title: 'isolated', version: 1 })
      expect(await ledger(sql)).toEqual({ jobs: 1, events: 1, receipts: 1 })
      expect(await ledger(otherSql)).toEqual({ jobs: 0, events: 0, receipts: 0 })
    } finally {
      release.resolve()
      await Promise.all(hosts.map(host => host.close()))
    }
    // Observe both databases independently, excluding each fixture's own control connection.
    await expect.poll(() => Promise.all([sessions(sql), sessions(otherSql)]), { timeout: 2000 }).toEqual(before)
  }))
}, 30_000)

import { workerBatch } from '../../packages/aonida/src/application/worker-batch.js'
import { hostJob, requestIdentity } from '../../packages/aonida/postgres-test/testing/host-job.js'
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { Config, Module, createRequestHost } from '../../packages/aonida/src/index.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('one host shares startup, retries a failed boot and drains admitted requests', async () => {
  await withDatabase(async (url, sql) => {
    // This fixture owns the database. Exclude only the observer connection.
    const sessions = async () => {
      const [row] = await sql`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS unfinished
        FROM pg_stat_activity WHERE datname = current_database()
        AND backend_type = 'client backend' AND pid <> pg_backend_pid()`
      return { total: Number(row?.total), unfinished: Number(row?.unfinished) }
    }
    const drained = () => expect.poll(sessions).toEqual({ total: 0, unfinished: 0 })
    await migrate({ url, folder: playgroundMigrations })
    const database = { url, migrations: playgroundMigrations, maxConnections: 3 }
    const authentication = { baseURL: 'http://127.0.0.1:4178', secret: randomUUID() }
    const seed = await createAppHost({ database, authentication, models: [] }, { production: false })
    const owner = 'owner@example.test'
    const reader = 'reader@example.test'
    const password = randomUUID()
    async function signIn(email: string) {
      const login = await seed.authentication.handle(new Request(authentication.baseURL + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: authentication.baseURL, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }), '127.0.0.1')
      expect(login.status).toBe(200)
      return login.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    }
    let cookie: string, readerCookie: string
    try {
      await seed.authentication.provisionSuperAdmin({ name: 'Owner', email: owner, password })
      const access = seed.services.accessManagement
      const [admin] = await access.lookupActiveUsers({ query: owner, limit: 1 })
      const actorId = admin!.id
      const role = await access.createRole({ name: 'Reader', actorId, permissions: ['documents:read'] })
      const invite = await access.createInvitation({ email: reader, roleIds: [role.id], expiresInDays: 1, actorId })
      const names = { firstName: 'Read', lastName: 'Only' }
      const userId = await seed.authentication.establishInvitedAccount({ ...names, email: reader, password })
      await access.acceptInvitation({ ...names, token: invite.token, userId })
      cookie = await signIn(owner)
      readerCookie = await signIn(reader)
    } finally { await seed.close() }
    await drained()
    let starts = 0, stops = 0, workers = 0
    const receipts: string[] = []
    const delivery = hostJob(receipts)
    const base = Module({ name: 'base', jobs: [delivery], api: { requestIdentity }, setup: () => {
      starts++
      return () => { stops++ }
    } })
    const feature = Module({ name: 'feature', modules: { required: ['base'] }, setup: () => {
      if (starts === 1) throw Error('first startup fails')
    } })
    const host = createRequestHost(Config({
      database,
      modules: [base, feature],
      authentication,
      providers: { queue: { async start() { workers++; throw Error('unexpected worker') } } },
    }), { production: false })
    const request = () => new Request(authentication.baseURL, { headers: { cookie } })
    try {
      await drained()
      const first = await Promise.allSettled([1, 2].map(() => host.withRequest(request(), () => 1)))
      expect(first.map(call => call.status)).toEqual(['rejected', 'rejected'])
      expect([starts, stops]).toEqual([1, 1])
      await drained()
      // All three requests join the same startup before the next microtask.
      const controller = new AbortController()
      let cancelledWork = false
      const cancelled = host.withRequest(new Request(request(), { signal: controller.signal }), () => {
        cancelledWork = true
      })
      const peers = [1, 2].map(() => host.withRequest(request(), app => app.services))
      controller.abort()
      const [, a, b] = await Promise.all([
        expect(cancelled).rejects.toMatchObject({ name: 'AbortError' }),
        ...peers,
      ])
      expect(cancelledWork).toBe(false)
      expect(a).toBe(b)
      expect([starts, stops]).toEqual([2, 1])
      const identify = (cookie: string, locale?: string) =>
        host.withRequest(new Request(authentication.baseURL, { headers: { cookie } }),
          app => app.api.execute('base.requestIdentity', {}, locale ? { locale } : {}))
      expect(await Promise.all([identify(cookie, 'pl'), identify(readerCookie, 'en')])).toEqual([
        { email: owner, locale: 'pl' }, { email: reader, locale: 'en' },
      ])
      expect(await identify(readerCookie, 'pl')).toEqual({ email: reader, locale: 'pl' })
      expect(await identify(cookie)).toEqual({ email: owner, locale: null })
      const burst = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        index % 2 ? identify(readerCookie, 'en') : identify(cookie, 'pl')))
      expect(burst).toEqual(Array.from({ length: 10 }, (_, index) =>
        index % 2 ? { email: reader, locale: 'en' } : { email: owner, locale: 'pl' }))
      const warm = await sessions()
      expect(warm.total).toBeLessThanOrEqual(database.maxConnections)
      expect(warm.total).toBeGreaterThan(0)
      for (let index = 0; index < 3; index++) {
        expect(await host.withRequest(request(), app => app.services)).toBe(a)
      }
      const reused = await sessions()
      expect(reused.total).toBeLessThanOrEqual(warm.total)
      expect(reused.unfinished).toBe(0)
      await expect(host.withRequest(new Request(authentication.baseURL), () => 1))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect([starts, stops, workers]).toEqual([2, 1, 0])
      const abort = new AbortController()
      abort.abort()
      await expect(host.withRequest(new Request(request(), { signal: abort.signal }), () => 1)).rejects.toMatchObject({ name: 'AbortError' })
      const queued = await host.withRequest(request(), app => app.jobs.enqueue(delivery.name, { message: 'after exit' }))
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const pending = host.withRequest(request(), async () => {
        entered.resolve()
        await release.promise
        return 'finished'
      })
      await entered.promise
      const closing = host.close()
      expect(host.close()).toBe(closing)
      release.resolve()
      expect(await pending).toBe('finished')
      await closing
      await drained()
      expect(stops).toBe(2)
      expect(receipts).toEqual([])
      const worker = await createAppHost({ database, authentication, models: [], modules: [base] }, { production: false })
      try {
        expect(await worker.app.jobs.get(queued.id)).toMatchObject({ status: 'queued' })
        const stopped = new AbortController()
        const wake = workerBatch(worker.app.processJobs, 1, stopped.signal)
        stopped.abort()
        expect(await wake({ signal: new AbortController().signal })).toMatchObject({ claimed: 0 })
        const processBatch = workerBatch(worker.app.processJobs, 1, new AbortController().signal)
        expect(await processBatch({ signal: AbortSignal.abort() })).toMatchObject({ claimed: 0 })
        expect(await processBatch()).toMatchObject({ completed: 1 })
        expect(receipts).toEqual(['after exit'])
      } finally { await worker.close() }
      await expect(host.withRequest(request(), () => 1)).rejects.toThrow('closed')
    } finally { await host.close() }
  })
}, 30000)

import { describe, expect, test, vi } from 'vite-plus/test'
import { randomUUID } from 'node:crypto'
import { createAppServices } from 'aonida/internal'
import { postgres } from '../src/database/postgres/index.js'
import { startApp } from '../src/application/index.js'
import { createAppHost } from '../src/application/instance.js'
import { Event } from '../src/application/instance.js'
import { Job, JobError } from '../../modules/jobs/jobs.js'
import { createAdminAPI } from '../src/api/admin-api.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { z } from 'zod'

describe('managed application lifecycle', () => {
  test('exposes durable batch and chain execution through the application queue facade', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const job = Job({ name: 'test.queueFacade', input: z.object({ step: z.number() }), maxAttempts: 1,
        async run({ input }) { return { step: input.step } },
      })
      const managed = await createAppHost({
        models: [], modules: [{ name: 'queueFacadeTest', jobs: [job] }],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'queue-facade-lifecycle-test-secret-32-chars' },
      }, { root: aonidaRepositoryRoot, production: false })
      try {
        const batch = await managed.app.jobs.batch([{ name: job.name, input: { step: 1 } }, { name: job.name, input: { step: 2 } }])
        expect(batch).toMatchObject({ status: 'queued', total: 2, queued: 2 })
        await managed.app.processJobs({ limit: 10 })
        expect(await managed.app.jobs.getBatch(batch.id)).toMatchObject({ status: 'succeeded', succeeded: 2 })

        const chain = await managed.app.jobs.chain([{ name: job.name, input: { step: 3 } }, { name: job.name, input: { step: 4 } }])
        expect(chain).toMatchObject({ status: 'queued', total: 2, currentStep: 0 })
        const first = await managed.app.processJobs({ limit: 10 })
        expect(first.claimed).toBe(1)
        expect(await managed.app.jobs.getChain(chain.id)).toMatchObject({ status: 'running', succeeded: 1, queued: 1, currentStep: 1 })
        await managed.app.processJobs({ limit: 10 })
        expect(await managed.app.jobs.getChain(chain.id)).toMatchObject({ status: 'succeeded', completedSteps: 2, currentStep: 2 })
      } finally { await managed.close() }
    })
  }, 30_000)

  test('initializes module resources after dependencies and releases them before database shutdown', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const calls: string[] = []
      const event = Event({ name: 'test.module.ready', schema: z.object({}) })
      const managed = await createAppHost({
        models: [],
        modules: [
          { name: 'feature', events: [event], modules: { required: ['base'] }, setup: ({ app, signal }) => {
            calls.push('start:feature')
            app.events.on(event, () => { calls.push('event:feature') })
            signal.addEventListener('abort', () => { calls.push('abort:feature') }, { once: true })
            return async () => { calls.push('close:feature') }
          } },
          { name: 'base', setup: () => { calls.push('start:base'); return () => { calls.push('close:base') } } },
        ],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'foundation-module-lifecycle-test-secret' },
      }, { root: aonidaRepositoryRoot, production: false })
      try {
        const admitted = managed.app.events.emit(event, {})
        const closing = managed.app.close()
        expect(await managed.app.ready()).toBe(false)
        await Promise.all([admitted, closing])
        expect(await managed.ready()).toBe(false)
        expect(calls).toEqual(['start:base', 'start:feature', 'abort:feature', 'event:feature', 'close:feature', 'close:base'])
      } finally { await managed.close() }
    })
  }, 30_000)

  test('drains an admitted request before disposal and rejects new dispatch during close', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const calls: string[] = []
      const managed = await createAppHost({
        models: [],
        modules: [{ name: 'requestOwner', setup: () => () => { calls.push('dispose') } }],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'request-drain-lifecycle-test-secret' },
      }, { root: aonidaRepositoryRoot, production: false })
      let release!: () => void
      const barrier = new Promise<void>(resolve => { release = resolve })
      let started!: () => void
      const admitted = new Promise<void>(resolve => { started = resolve })
      try {
        const request = managed.dispatch(async () => {
          started()
          await barrier
          calls.push('response')
          return 42
        })
        await admitted
        const closing = managed.close()
        expect(await managed.ready()).toBe(false)
        await expect(managed.dispatch(() => calls.push('late'))).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(calls).toEqual([])
        release()
        await expect(request).resolves.toBe(42)
        await closing
        expect(calls).toEqual(['response', 'dispose'])
      } finally {
        release()
        await managed.close()
      }
    })
  }, 30_000)

  test('shutdown interrupts a running handler and a peer retries with the same idempotency key', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const attempts: string[] = []
      let started!: () => void
      const start = new Promise<void>(resolve => { started = resolve })
      const job = Job({
        name: 'test.interruption', input: z.object({}), maxAttempts: 2, timeoutMs: 5000,
        async run({ ctx: { idempotencyKey, signal, attempt } }) {
          attempts.push(idempotencyKey)
          if (attempt === 1) {
            started()
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
          }
          return null
        },
      })
      const config = {
        models: [], modules: [{ name: 'runner', jobs: [job] }],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'https://app.example.test', secret: randomUUID() },
      }
      const first = await createAppHost(config, { production: true })
      let queued: { id: string }
      try {
        queued = await first.app.jobs.enqueue(job.name, {})
        await expect(first.app.processJobs({ leaseMs: 3000 })).rejects.toThrow('5000')
        const batch = first.app.processJobs({ limit: 1 })
        await Promise.race([start, batch.then(() => { throw new Error('Job did not start.') })])
        await first.close()
        expect(await batch).toMatchObject({ claimed: 1, failed: 1 })
      } finally { await first.close() }
      const peer = await createAppHost(config, { production: true })
      try {
        expect(await peer.app.jobs.get(queued.id)).toMatchObject({ status: 'queued', attempts: 1 })
        await sql.unsafe('UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=$1', [queued.id])
        expect(await peer.app.processJobs({ limit: 1 })).toMatchObject({ completed: 1 })
        expect(await peer.app.jobs.get(queued.id)).toMatchObject({ status: 'succeeded', attempts: 2 })
        expect(attempts).toEqual([queued.id, queued.id])
      } finally { await peer.close() }
    })
  }, 30_000)

  test('an idle authentication disconnect is reported without crashing and the next probe reconnects', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const failures: unknown[] = []
      const host = await createAppHost({
        models: [], database: { url, migrations: playgroundMigrations },
        logger(event) { if (event.level === 'error') failures.push(event) },
        authentication: { baseURL: 'https://app.example.test', secret: randomUUID() },
      }, { production: true })
      try {
        expect(await host.ready()).toBe(true)
        const disconnected = await sql`SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='idle'
            AND query LIKE '%FROM public.cms_administrators%AS provisioned%'`
        expect(disconnected).toEqual([{ terminated: true }])
        const deadline = Date.now() + 2000
        while (!failures.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
        expect(failures).toEqual([{ level: 'error', component: 'authentication', event: 'database.connection_lost', code: 'DATABASE_CONNECTION_LOST' }])
        expect(await host.ready()).toBe(true)
      } finally { await host.close() }
    })
  }, 30_000)

  test('overlapping readiness checks share work, fail closed under DDL contention and recover', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const host = await createAppHost({
        models: [], database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'https://app.example.test', secret: randomUUID() },
      }, { root: aonidaRepositoryRoot, production: true })
      try {
        const operations = host.services.database!.operations!
        let calls = 0
        const status = operations.migrationStatus.bind(operations)
        const original = operations.migrationStatus
        Object.assign(operations, { migrationStatus: () => { calls++; return status() } })
        try {
          await sql.begin(async tx => {
            await tx.unsafe('LOCK TABLE mikro_orm_migrations IN ACCESS EXCLUSIVE MODE')
            const results = await Promise.all(Array.from({ length: 8 }, () => host.app.ready()))
            expect(results).toEqual(Array(8).fill(false))
            expect(calls).toBe(1)
          })
        } finally { Object.assign(operations, { migrationStatus: original }) }
        expect(await host.ready()).toBe(true)
        await sql.unsafe('ALTER TABLE public.verification RENAME TO verification_offline')
        expect(await host.ready()).toBe(false)
        await sql.unsafe('ALTER TABLE public.verification_offline RENAME TO verification')
        expect(await host.ready()).toBe(true)
      } finally { await host.close() }
    })
  }, 30_000)

  test('starts against a migrated database, reports readiness, and closes idempotently', async () => {
    await withDatabase(async url => {
        await migrate({ url, folder: playgroundMigrations })
        const delivered: string[] = []
        const application = await startApp({
          models: [],
          database: { url, migrations: playgroundMigrations },
          delivery: { outbox: { source: 'https://cms.test/', targets: ['website'], dispatcher: {
            async dispatch({ events, targets }) {
              delivered.push(...events.map(event => event.id))
              return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) }
            },
          } } },
          authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'foundation-lifecycle-test-secret-32-chars' },
        }, { root: aonidaRepositoryRoot, production: false, port: 0, developmentProxy: true })
        try {
          const response = await fetch(new URL('/health/ready', application.url))
          expect(response.status).toBe(200)
          expect(response.headers.get('referrer-policy')).toBe('no-referrer')
          expect(response.headers.get('x-content-type-options')).toBe('nosniff')
          expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
          expect(await response.json()).toEqual({ status: 'ready' })
          const id = randomUUID()
          const event = { specversion: '1.0', id, source: 'https://cms.test/', type: 'test.delivery', time: new Date().toISOString(), data: {} } as unknown as import('aonida/database').OutboxEvent
          const writer = await createAppServices({ models: [], database: postgres({ url, outbox: { source: 'https://cms.test/', targets: ['website'], dispatcher: {
            async dispatch({ targets }) { return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) } },
          } } }) })
          try { await writer.database!.transaction(async tx => { await tx.outbox!.append([event]) }) }
          finally { await writer.close() }
          const deadline = Date.now() + 5000
          while (!delivered.includes(id) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
          expect(delivered).toEqual([id])
        } finally {
          await application.close()
          await application.close()
        }
      })
  }, 30_000)

  test('request-scoped applications process Outbox only when their trusted trigger calls a bounded batch', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const delivered: string[] = []
      const managed = await createAppHost({
        models: [], database: { url, migrations: playgroundMigrations },
        delivery: { outbox: { source: 'https://cms.test/', targets: ['website'], dispatcher: {
          async dispatch({ events, targets }) {
            delivered.push(...events.map(event => event.id))
            return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) }
          },
        } } },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'foundation-outbox-trigger-test-secret' },
      }, { root: aonidaRepositoryRoot, production: false })
      try {
        const id = randomUUID()
        const event = { specversion: '1.0', id, source: 'https://cms.test/', type: 'test.delivery', time: new Date().toISOString(), data: {} } as unknown as import('aonida/database').OutboxEvent
        await managed.services.database!.transaction(async tx => { await tx.outbox!.append([event]) })
        await new Promise(resolve => setTimeout(resolve, 1200))
        expect(delivered).toEqual([])
        const summary = await managed.app.processOutbox({ limit: 1 })
        expect(summary.accepted).toBe(1)
        expect(delivered).toEqual([id])
      } finally { await managed.close() }
    })
  }, 30_000)

  test('admits only session-derived role actors and refreshes revoked permissions', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const observed: string[] = []
      const event = Event({ name: 'team.requested', schema: z.string() })
      let canRead: (userId: string) => Promise<boolean>
      const job = Job({
        name: 'team.read', input: z.string(), maxAttempts: 1,
        authorize: ({ actor }) => canRead(actor.id),
        async run({ input }) { observed.push(input) },
      })
      const managed = await createAppHost({
        models: [], database: { url, migrations: playgroundMigrations },
        modules: [{ name: 'teamProbe', jobs: [job], events: [event], subscriptions: [
          app => app.events.on(event, ({ actor, payload }) => {
            if (actor?.type === 'user' && actor.permissions.includes('teams:read')) observed.push(payload)
          }),
        ] }],
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
      }, { root: aonidaRepositoryRoot, production: false })
      try {
        await managed.authentication.provisionSuperAdmin({ name: 'Owner', email: 'owner@example.test', password: 'a-secure-owner-password-2026' })
        const owner = await managed.services.accessManagement.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
        const ownerId = owner[0]!.id
        const role = await managed.services.accessManagement.createRole({ name: 'Reader', permissions: ['teams:read'], actorId: ownerId })
        const invitation = await managed.services.accessManagement.createInvitation({ email: 'reader@example.test', roleIds: [role.id], expiresInDays: 2, actorId: ownerId })
        const userId = await managed.authentication.establishInvitedAccount({ email: 'reader@example.test', firstName: 'Read', lastName: 'Only', password: 'a-secure-reader-password-2026' })
        await managed.services.accessManagement.acceptInvitation({ token: invitation.token, userId, firstName: 'Read', lastName: 'Only' })

        const response = await managed.authentication.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', {
          method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'reader@example.test', password: 'a-secure-reader-password-2026' }),
        }), '127.0.0.1')
        expect(response.status).toBe(200)
        const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        const request = new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { cookie } })
        const resolved = await managed.authentication.roleActor(request)
        expect(resolved).toMatchObject({ status: 'ok', actor: { type: 'user', superAdmin: false, permissions: ['teams:read'] } })
        if (resolved.status !== 'ok') throw new Error('Expected the invited user to resolve as a role actor.')
        expect(managed.authentication.isTrustedActor(resolved.actor)).toBe(true)
        expect(await managed.runRequest(resolved.actor, 'studio', () => managed.services.execution.current()?.context.authorization?.permissions)).toEqual(['teams:read'])

        const api = createAdminAPI(managed.services, { authentication: managed.authentication, runRequest: managed.runRequest, production: false })
        const bootstrap = await api.request('http://127.0.0.1:4178/api/admin/bootstrap', { headers: { cookie, host: '127.0.0.1:4178' } })
        expect(bootstrap.status).toBe(200)
        expect(await bootstrap.json()).toMatchObject({ authentication: { status: 'authenticated', account: { email: 'reader@example.test' } }, administrator: false, models: [], permissions: ['teams:read'] })

        canRead = id => managed.services.accessManagement.canUser(id, 'teams:read')
        const options = { actor: { type: 'user' as const, id: userId } }
        const allowed = await managed.app.jobs.enqueue(job.name, 'allowed job', options)
        await managed.app.processJobs()
        expect(await managed.app.jobs.get(allowed.id)).toMatchObject({ status: 'succeeded' })
        await managed.runRequest(resolved.actor, 'studio', () => managed.app.events.emit(event, 'allowed event'))
        const pending = await managed.app.jobs.enqueue(job.name, 'revoked job', options)
        await managed.services.accessManagement.assignRoles({ userId, roleIds: [], actorId: ownerId })
        expect(await managed.runRequest(resolved.actor, 'studio', () => managed.services.execution.current()?.context.authorization?.permissions)).toEqual([])
        await managed.app.processJobs()
        expect(await managed.app.jobs.get(pending.id)).toMatchObject({ status: 'failed' })
        await managed.runRequest(resolved.actor, 'studio', () => managed.app.events.emit(event, 'revoked event'))
        expect(observed).toEqual(['allowed job', 'allowed event'])
        const forged = { ...resolved.actor, permissions: ['access:owner'], superAdmin: true }
        expect(managed.authentication.isTrustedActor(forged)).toBe(false)
        await expect(managed.app.api.find({ model: 'article' }, { actor: forged })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        await expect(managed.app.api.create({ model: 'article', data: {} }, { actor: resolved.actor })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })

        const [session] = await sql`SELECT id FROM public."session" WHERE "userId" = ${userId} ORDER BY "createdAt" DESC LIMIT 1`
        await sql`UPDATE public."session" SET "expiresAt" = now() - interval '1 second' WHERE id = ${session!.id}`
        await expect(managed.runRequest(resolved.actor, 'studio', () => 'must not run')).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const renewed = await managed.authentication.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', {
          method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'reader@example.test', password: 'a-secure-reader-password-2026' }),
        }), '127.0.0.1')
        expect(renewed.status).toBe(200)
        const renewedCookie = renewed.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        const renewedActor = await managed.authentication.roleActor(new Request('http://127.0.0.1:4178/api/admin/management/v1/models', { headers: { cookie: renewedCookie } }))
        expect(renewedActor.status).toBe('ok')
        if (renewedActor.status !== 'ok') throw new Error('Expected the renewed session to resolve.')
        await managed.authentication.revokeUserSessions(userId)
        await expect(managed.runRequest(renewedActor.actor, 'studio', () => 'must not run')).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      } finally { await managed.close() }
    })
  }, 30_000)
})

test('failed setup cancels and drains admitted work before disposing dependencies', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const calls: string[] = []
    const event = Event({ name: 'startup.check', schema: z.object({}) })
    let started!: () => void
    const admitted = new Promise<void>(resolve => { started = resolve })
    await expect(createAppHost({
      models: [],
      database: { url, migrations: playgroundMigrations },
      modules: [
        { name: 'dependency', events: [event], setup({ app, signal }) {
          app.events.on(event, async () => {
            calls.push('started')
            started()
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
            calls.push('drained')
          })
          return () => { calls.push(signal.aborted ? 'disposed' : 'premature disposal') }
        } },
        { name: 'dependent', modules: { required: ['dependency'] }, async setup({ app }) {
          void app.events.emit(event, {})
          await admitted
          throw new Error('dependent setup failed')
        } },
      ],
    }, { root: aonidaRepositoryRoot, production: false })).rejects.toThrow('dependent setup failed')
    expect(calls).toEqual(['started', 'drained', 'disposed'])
  })
}, 30_000)

test('shutdown drains provider work and refuses new calls on a retained App', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    let accept!: () => void
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const pending = new Promise<void>(resolve => { accept = resolve })
    const calls: string[] = []
    const host = await createAppHost({
      models: [], database: { url, migrations: playgroundMigrations },
      providers: { email: {
        name: 'controlled', delivers: true, defaultFrom: 'sender@example.test',
        async send() {
          entered()
          await pending
          calls.push('accepted')
          return { accepted: true }
        },
        close() { calls.push('closed') },
      } },
    }, { root: aonidaRepositoryRoot, production: false })
    const message = { to: 'recipient@example.test', subject: 'Test', text: 'Test' }
    try {
      const delivery = host.app.email.send(message)
      await started
      const closing = host.close()
      const late = host.app.email.send(message)
      accept()
      await expect(late).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await expect(delivery).resolves.toMatchObject({ accepted: true })
      await closing
      expect(calls).toEqual(['accepted', 'closed'])
      await expect(host.app.notifications.prune()).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await expect(host.app.locale.get()).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    } finally { accept(); await host.close() }
  })
}, 30_000)

test('repeated host shutdown settles child resources against an idle process', async () => {
  const { fork } = await import('node:child_process')
  const { once } = await import('node:events')
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const clients = async () => (await sql`SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()`)[0]!.count
    const initial = await clients()
    for (const work of [false, true]) {
      const child = fork(new URL('./lifecycle-probe.ts', import.meta.url), [], {
        execArgv: ['--expose-gc'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      })
      const exited = once(child, 'exit')
      const signal = AbortSignal.timeout(40_000)
      try {
        const message = once(child, 'message', { signal })
        child.send({ url, migrations: playgroundMigrations, work })
        const [report] = await Promise.race([message, exited])
        expect(report).toMatchObject({ work, cycles: expect.any(Array) })
        expect(report.cycles).toHaveLength(4)
        console.info('Lifecycle resource measurements', JSON.stringify(report))
        // The first close includes one-time runtime initialization. Heap is diagnostic only.
        const [baseline, ...repeated] = report.cycles
        for (const sample of repeated) {
          expect(sample.children).toBe(0)
          expect(sample.listeners).toBeLessThanOrEqual(baseline.listeners)
          expect(sample.timers).toBeLessThanOrEqual(baseline.timers)
          expect(sample.heap).toBeGreaterThan(0)
        }
        await expect.poll(clients, { timeout: 2000 }).toBe(initial)
        child.send('checked')
        signal.throwIfAborted()
        await expect(Promise.race([exited, once(signal, 'abort')])).resolves.toEqual([0, null])
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await exited
      }
    }
  })
}, 90_000)

test('two request scopes isolate job admission and link provider timeouts across retry attempts', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const events: import('../src/logging.js').LogEntry[][] = [[], []]
    const ledger: string[] = []
    const job = Job({ name: 'test.provider', input: z.string(), maxAttempts: 2,
      async run({ ctx, app }) {
        ledger.push(ctx.idempotencyKey)
        app.logger({ level: 'info', component: 'provider', event: 'submission', attempt: ctx.attempt })
        if (ctx.attempt === 1) throw new JobError('private-marker', { retryable: true, code: 'PROVIDER_TIMEOUT' })
      },
    })
    const open = (index: number) => createAppHost({
      models: [], modules: [{ name: 'notificationTest', jobs: [job] }],
      database: { url, migrations: playgroundMigrations },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret: randomUUID() },
      telemetry(entry) { events[index]!.push(entry) },
    }, { root: aonidaRepositoryRoot, production: false })
    const stderr = vi.spyOn(process.stderr, 'write')
    const host = await open(0).catch(error => { stderr.mockRestore(); throw error })
    try {
      const peer = await open(1)
      try {
        const [accepted] = await Promise.all([
          host.runRequest(undefined, 'local-api', async () => {
            host.services.logger({ level: 'info', component: 'request', event: 'approved' })
            return host.app.jobs.enqueue(job.name, 'private-marker')
          }),
          peer.runRequest(undefined, 'local-api', () => {
            peer.services.logger({ level: 'info', component: 'request', event: 'approved' })
          }),
        ])
        expect(await host.app.processJobs()).toMatchObject({ failed: 1 })
        await sql`UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${accepted.id}::uuid`
        expect(await host.app.processJobs()).toMatchObject({ completed: 1 })
        expect(ledger).toHaveLength(2)
        expect(ledger[1]).toBe(ledger[0])
        expect((await host.services.diagnostics()).telemetry?.jobs).toMatchObject({
          enqueued: 1, failed: 1, retries: 1, completed: 1,
        })
        expect((await peer.services.diagnostics()).telemetry?.jobs.enqueued).toBe(0)
      } finally { await peer.close() }
    } finally {
      try {
        await host.close()
        expect(stderr.mock.calls.some(([line]) => String(line).includes('"component"'))).toBe(false)
      } finally { stderr.mockRestore() }
    }
    const relevant = events[0]!.filter(entry => ['approved', 'enqueued', 'submission', 'attempt.finished'].includes(entry.event))
    const correlationId = relevant[0]?.correlationId
    const executionId = relevant[1]?.executionId
    expect(correlationId).toBeTypeOf('string')
    expect(executionId).toBeTypeOf('string')
    expect(events[1]!.find(entry => entry.event === 'approved')?.correlationId).toEqual(expect.any(String))
    expect(events[1]!.some(entry => entry.correlationId === correlationId)).toBe(false)
    expect(relevant).toMatchObject([
      { event: 'approved', correlationId },
      { event: 'enqueued', correlationId, executionId },
      { event: 'submission', correlationId: executionId, attempt: 1 },
      { event: 'attempt.finished', executionId, attempt: 1, code: 'PROVIDER_TIMEOUT', retryClass: 'scheduled' },
      { event: 'submission', correlationId: executionId, attempt: 2 },
      { event: 'attempt.finished', executionId, attempt: 2, outcome: 'completed' },
    ])
    expect(JSON.stringify(events)).not.toContain('private-marker')
  })
}, 30000)

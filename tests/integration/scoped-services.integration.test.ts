import { randomUUID } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { api, auth, Config, createApp, createRequestHost } from '../../packages/aonida/src/index.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { diffSchema, migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { editorialFixture } from '../../packages/aonida/postgres-test/testing/editorial.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const baseURL = 'http://127.0.0.1:4178'
const denied = { code: 'RECORD_ACCESS_DENIED' }

test('request-bound services isolate actors, peer calls, pending writes and background execution', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const delivered: unknown[] = []
    let cancelWrite: AbortController | undefined
    const { editorial, reports, updated } = editorialFixture(delivered, () => cancelWrite?.abort())
    const config = Config({
      modules: [editorial, reports], database: { url, migrations: playgroundMigrations },
      authentication: { baseURL, secret: randomUUID() },
      delivery: { outbox: { source: 'https://example.test/', targets: [] } },
    })
    const schema = compilePostgresSchema(compileAppSchema(config))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const host = await createAppHost(config, { production: false })
    const password = randomUUID()
    const email = 'owner@example.test'
    async function signIn(email: string) {
      const result = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }), '127.0.0.1')
      expect(result.status).toBe(200)
      const cookie = result.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
      return new Request(baseURL, { headers: { cookie } })
    }
    let ownerRequest: Request, readerRequest: Request
    try {
      await host.authentication.provisionSuperAdmin({ name: 'Owner', email, password })
      const access = host.services.accessManagement
      const [owner] = await access.lookupActiveUsers({ query: email, limit: 1 })
      const actorId = owner!.id
      const role = await access.createRole({ name: 'Reporter', actorId,
        permissions: ['documents:read', 'model.article:read', 'field.article.title:read', 'editorial:statistics'] })
      const reader = 'reader@example.test'
      const invite = await access.createInvitation({ email: reader, roleIds: [role.id], expiresInDays: 1, actorId })
      const names = { firstName: 'Read', lastName: 'Only' }
      const userId = await host.authentication.establishInvitedAccount({ ...names, email: reader, password })
      await access.acceptInvitation({ ...names, token: invite.token, userId })
      ownerRequest = await signIn(email)
      readerRequest = await signIn(reader)
    } finally { await host.close() }
    const a = await createApp(config, { production: false })
    const b = await createApp(config, { production: false }).catch(async error => { await a.close(); throw error })
    const { countVisible } = a.services.editorial
    try {
      await a.withRequest(ownerRequest, async () => {
        for (const title of ['Visible', 'Hidden']) await api.create({ model: 'article', data: { title } })
      })
      // Pause the owner while a second request uses the same extracted method.
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const pendingOwner = a.withRequest(ownerRequest, async () => {
        entered.resolve()
        await resume.promise
        return countVisible({})
      })
      await entered.promise
      try {
        expect(await a.withRequest(readerRequest, () => countVisible({}))).toBe(1)
      } finally {
        resume.resolve()
        await expect(pendingOwner).resolves.toBe(2)
      }
      const barrier = Promise.withResolvers<void>()
      let arrived = 0
      const wait = () => {
        if (++arrived === 2) barrier.resolve()
        return barrier.promise
      }
      const [owner, reader] = await Promise.all([
        a.withRequest(ownerRequest, () => a.services.reports.summary(wait)),
        b.withRequest(readerRequest, () => b.services.reports.summary(wait)),
      ])
      expect(owner.before).toBeTruthy()
      expect(reader.before).toBeTruthy()
      expect(owner.before).not.toBe(reader.before)
      expect(owner).toMatchObject({ after: owner.before, total: 2 })
      expect(reader).toMatchObject({ after: reader.before, total: 1 })
      await expect(countVisible({})).rejects.toMatchObject(denied)
      await expect(a.withRequest(new Request(baseURL), () => countVisible({}))).rejects.toMatchObject(denied)
      await b.withRequest(readerRequest, async () => {
        await expect(b.services.editorial.restricted({})).rejects.toMatchObject(denied)
        await expect(api.execute('editorial.restricted', {})).rejects.toMatchObject(denied)
        await expect(b.services.reports.restricted()).rejects.toMatchObject(denied)
        expect(() => countVisible({})).toThrow(/another application/)
        // @ts-expect-error a caller-supplied identity is not part of the operation input
        expect(await b.services.editorial.countVisible({ actor: owner.before })).toBe(1)
      })
      const later = Promise.withResolvers<void>()
      let detached!: Promise<number>
      await a.withRequest(ownerRequest, async () => {
        detached = later.promise.then(() => countVisible({}))
        expect(await a.services.reports.restricted()).toBe(2)
        expect(await api.execute('editorial.restricted', {})).toBe(2)
        await expect(api.execute('editorial.invalid', { value: 'bad' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
        await expect(api.execute('editorial.invalid', { value: -1 })).rejects.toMatchObject({ code: 'INVALID_OPERATION_OUTPUT' })
        await expect(a.services.editorial.invalid({ value: -1 })).rejects.toMatchObject({ code: 'INVALID_OPERATION_OUTPUT' })
        await expect(a.services.editorial.forbiddenWrite({})).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        await expect(a.services.editorial.createAndCheck({ rollback: true })).rejects.toMatchObject({
          code: 'OPERATION_FAILED', cause: expect.objectContaining({ message: 'rollback after count 3' }),
        })
        expect(await countVisible({})).toBe(2)
        expect(await a.services.editorial.createAndCheck({ rollback: false })).toBe(3)
        await a.events.emit(updated, 'ok')
        await a.processOutbox()
        expect(delivered).toEqual([{ type: 'system', id: 'system' }])
        await a.run(async context => {
          expect(context.auth.actor).toBeUndefined()
          expect(auth.user).toBeUndefined()
          await expect(countVisible({})).rejects.toMatchObject(denied)
        })
        expect(auth.user?.id).toBe(owner.before)
      })
      later.resolve()
      await expect(detached).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const actor = await a.withRequest(ownerRequest, () => auth.actor)
      // @ts-expect-error a JavaScript caller cannot smuggle a trusted actor through service options
      await expect(countVisible({}, { actor })).rejects.toMatchObject(denied)
    } finally { await Promise.all([a.close(), b.close()]) }
    expect(() => countVisible({})).toThrow(/unavailable/)
    const warm = createRequestHost(config, { production: false })
    try {
      cancelWrite = new AbortController()
      const interrupted = new Request(ownerRequest, { signal: cancelWrite.signal })
      await expect(warm.withRequest(interrupted, app => app.services.editorial.createAndCheck({ rollback: false })))
        .rejects.toMatchObject({ code: 'CANCELLED' })
      expect(interrupted.signal.aborted).toBe(true)
      cancelWrite = undefined
      const visible = (request: Request) => warm.withRequest(request, app => app.services.editorial.countVisible({}))
      expect(await visible(readerRequest)).toBe(1)
      expect(await visible(ownerRequest)).toBe(3)
    } finally { await warm.close() }
  })
}, 60_000)

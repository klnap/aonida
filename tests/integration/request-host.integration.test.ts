import { randomUUID } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { Config, Module, createRequestHost } from '../../packages/aonida/src/index.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('one host shares startup, retries a failed boot and drains admitted requests', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const database = { url, migrations: playgroundMigrations }
    const authentication = { baseURL: 'http://127.0.0.1:4178', secret: randomUUID() }
    const seed = await createAppHost({ database, authentication, models: [] }, { production: false })
    let cookie: string
    try {
      const credentials = { email: 'owner@example.test', password: randomUUID() }
      await seed.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const login = await seed.authentication.handle(new Request(authentication.baseURL + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: authentication.baseURL, 'content-type': 'application/json' },
        body: JSON.stringify(credentials),
      }), '127.0.0.1')
      expect(login.status).toBe(200)
      cookie = login.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    } finally { await seed.close() }
    let starts = 0, stops = 0, workers = 0
    const base = Module({ name: 'base', setup: () => {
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
      const first = await Promise.allSettled([1, 2].map(() => host.withRequest(request(), () => 1)))
      expect(first.map(call => call.status)).toEqual(['rejected', 'rejected'])
      expect([starts, stops]).toEqual([1, 1])
      const [a, b] = await Promise.all([1, 2].map(() => host.withRequest(request(), app => app.services)))
      expect(a).toBe(b)
      await expect(host.withRequest(new Request(authentication.baseURL), () => 1))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect([starts, stops, workers]).toEqual([2, 1, 0])
      const abort = new AbortController()
      abort.abort()
      await expect(host.withRequest(new Request(request(), { signal: abort.signal }), () => 1)).rejects.toMatchObject({ name: 'AbortError' })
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
      expect(stops).toBe(2)
      await expect(host.withRequest(request(), () => 1)).rejects.toThrow('closed')
    } finally { await host.close() }
  })
}, 30000)

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
// Maintainer-side bootstrap in the built workspace. Timed calls use the public App and Content API.
import { createAppHost } from './packages/aonida/dist/packages/aonida/src/application/instance.js'
import { createContentHTTPAPI, CONTENT_QUERY_PATH } from 'aonida'
import assert from 'node:assert/strict'
export async function open(url, seed, password, mode) {
  const { default: config } = await import(process.cwd() + '/app.config.ts')
  if (mode === 'extra') {
    config.contentAPI = { cursorSecret: crypto.randomUUID() }
    config.models = config.models.map((m) =>
      m.id === 'category'
        ? {
            ...m,
            search: { fields: { title: 'high' } },
            fields: m.fields.map((f) => ({ ...f, content: { public: true, search: true } })),
          }
        : m,
    )
  }
  const host = await createAppHost(
    mode === 'native' ? (await import('./native.mjs')).configure(config) : config,
    { production: true },
  )
  const { app, authentication } = host
  const email = 'owner@example.test'
  if (seed) {
    await app.locale.initialize({ projectName: 'Benchmark', locale: { code: 'en' } })
    await app.locale.registerLocale({ code: 'pl' })
    await authentication.provisionSuperAdmin({ name: 'Owner', email, password })
  }
  assert(await app.ready())
  const origin = config.authentication.baseURL
  if (!existsSync('.session')) {
    const res = await authentication.handle(
      new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }),
      '127.0.0.1',
    )
    const cookie = res.headers
      .getSetCookie()
      .map((item) => item.split(';', 1)[0])
      .join('; ')
    assert(res.ok, 'Fixture login failed ' + res.status)
    writeFileSync('.session', cookie, { mode: 0o600 })
  }
  const cookie = readFileSync('.session', 'utf8')
  const identity = await app.module.get('auth').authenticate(new Request(origin, { headers: { cookie } }))
  assert.equal(identity.status, 'ok')
  const options = { actor: identity.actor }
  const api = createContentHTTPAPI(host.services, authentication, host.runRequest)
  const call = (method, model, input) =>
    ['find', 'create'].includes(method)
      ? app.api[method]({ model, ...input }, options)
      : app.api.execute('probe.' + method, { model, ...input }, options)
  const prepareSearch = async () => {
    const { preparePostgresSearch, backfillPostgresSearch } =
      await import('aonida/database/postgres')
    const options = { url, schema: host.services.schema }
    await preparePostgresSearch(options)
    for (let i = 0; i < 250; i++) if ((await backfillPostgresSearch(options, 500)).ready) return
    throw Error('Backfill incomplete')
  }
  async function readers() {
    const iam = host.services.accessManagement
    const [{ id: actorId }] = await iam.lookupActiveUsers({ query: email, limit: 1 })
    const permissions = [
      'documents:read',
      'model.product:read',
      'field.product.title:read',
      'field.product.slug:read',
    ]
    const role = await iam.createRole({ name: 'Reader', permissions, actorId })
    const actors = []
    for (const email of ['rose@example.test', 'lee@example.test']) {
      const user = { firstName: 'Test', lastName: 'Reader' }
      const invitation = await iam.createInvitation({
        email,
        roleIds: [role.id],
        expiresInDays: 1,
        actorId,
      })
      const userId = await authentication.establishInvitedAccount({ email, ...user, password })
      await iam.acceptInvitation({ token: invitation.token, userId, ...user })
      const login = await authentication.handle(
        new Request(origin + '/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ email, password }),
        }),
        '127.0.0.1',
      )
      assert(login.ok)
      const cookie = login.headers
        .getSetCookie()
        .map((item) => item.split(';', 1)[0])
        .join('; ')
      const who = await app.module.get('auth').authenticate(new Request(origin, { headers: { cookie } }))
      assert.equal(who.status, 'ok')
      assert.equal(who.actor.superAdmin, false)
      actors.push(who.actor)
    }
    return actors
  }
  return {
    app,
    options,
    call,
    readers,
    prepareSearch,
    path: CONTENT_QUERY_PATH,
    handle: (request) => host.dispatch(() => api.fetch(request)),
    close: host.close,
  }
}

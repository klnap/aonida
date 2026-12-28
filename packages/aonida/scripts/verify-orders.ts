/** Maintainer harness. Pass an isolated, installed copy of examples/orders with the starter migrations. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { cp, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { withDatabase } from '../../../tooling/testing/postgres/support.js'

if (!process.argv[2] || !process.env.AONIDA_TEST_POSTGRES_ADMIN_URL) throw new Error('Provide a consumer directory and disposable PostgreSQL admin URL.')
const root = resolve(process.argv[2])
const entry = Bun.resolveSync('aonida', root)
assert.ok(entry.startsWith(join(root, 'node_modules', 'aonida') + '/'), 'Install the framework tarball in the consumer.')
const cli = await realpath(join(root, 'node_modules/.bin/aonida'))
assert.ok(cli.startsWith(join(root, 'node_modules', 'aonida') + '/'), 'Use the installed CLI.')
const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
const port = listener.port
listener.stop()
const baseURL = 'http://127.0.0.1:' + port
const password = randomBytes(28).toString('hex')
const secret = randomBytes(36).toString('hex')
const run = async (args: string[], env: Record<string, string>, cwd = root) => {
  const child = Bun.spawn(args, { cwd, env: { ...process.env, ...env }, stdout: 'inherit', stderr: 'inherit' })
  assert.equal(await child.exited, 0, args.join(' '))
}
await withDatabase(async (url, sql) => {
  const env = { AONIDA_ENCRYPTION_KEY: randomBytes(32).toString('base64'), AONIDA_SETUP_TOKEN: randomBytes(32).toString('base64url'), DATABASE_URL: url, AONIDA_AUTH_SECRET: secret, AUTH_BASE_URL: baseURL, PORT: String(port) }
  Object.assign(process.env, env)
  const { default: config } = await import(join(root, 'app.config.ts'))
  const { createApp } = await import(entry)
  const { shipOrder } = await import(join(root, 'operations/ship-order.operation.ts'))
  const folder = await mkdtemp(join(root, '.proof-'))
  try {
    for (const path of ['migrations', 'app.config.ts', 'orders.module.ts', 'operations', 'models', 'events', 'dashboard'])
      await cp(join(root, path), join(folder, path), { recursive: true })
    await run(['bun', cli, 'migrate'], env, folder)
    const manifest = async () => (await readdir(join(folder, 'migrations'), { recursive: true })).sort()
    const applied = await manifest()
    await run(['bun', cli, 'migration:create', 'orders'], env, folder)
    assert.deepEqual(await manifest(), applied, 'The reviewed migrations must produce an empty second diff.')
    await run(['bun', cli, 'migrate'], env, folder)
    const status = Bun.spawn(['bun', cli, 'migration:status', '--json'], {
      cwd: folder, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'inherit',
    })
    const history = await new Response(status.stdout).json()
    assert.equal(await status.exited, 0)
    assert.equal(history.state, 'up-to-date')
    assert.equal(history.pending, 0)
    const native = ['operations', 'auth', 'localization', 'content', 'comments', 'notifications', 'publication', 'jobs', 'transfer', 'outbox', 'media', 'ordering', 'workflows']
    assert.deepEqual(history.owners.map((item: { owner: string }) => item.owner).sort(),
      [...native.map(id => 'native:' + id), 'module:orders'].sort())
    for (const item of history.owners) {
      assert.equal(item.state, 'up-to-date')
      assert.equal(item.applied, item.owner === 'native:auth' ? 2 : item.owner === 'native:content' ? 4 : 1)
      if (item.owner.startsWith('native:')) assert.equal(item.schema, 'public')
      assert.equal(item.pending, 0)
    }
    console.log(JSON.stringify(history))
    // Keep provisioning on the installed HTTP stack. Capture invitation links only
    // inside the private temporary fixture, never in the consumer or test output.
    await cp(join(root, 'app.config.ts'), join(folder, 'base.config.ts'))
    await writeFile(join(folder, 'app.config.ts'), `
      import config from './base.config.js'
      import { writeFile } from 'node:fs/promises'
      export default { ...config, providers: { ...config.providers, email: {
        name: 'proof', delivers: true, defaultFrom: 'orders@example.test',
        async send(message) {
          await writeFile('.invitation', message.html, { mode: 0o600 })
          return { accepted: true }
        }
      } } }
    `)
    await run(['bun', cli, 'build'], env, folder)
    const server = Bun.spawn(['bun', cli, 'dev', '--built'], { cwd: folder, env: { ...process.env, ...env }, stdout: 'inherit', stderr: 'inherit' })
    try {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (server.exitCode !== null) throw new Error('Dashboard server exited')
        if ((await fetch(baseURL + '/health/ready').catch(() => undefined))?.ok) break
        if (attempt === 79) throw new Error('Orders server did not become ready.')
        await Bun.sleep(200)
      }
      const request = async (path: string, data: unknown, headers: Record<string, string> = {}, method = 'POST') => {
        const response = await fetch(baseURL + path, { method, headers: { origin: baseURL, 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) })
        if (!response.ok) throw new Error(path + ' returned ' + response.status)
        return response
      }
      await request('/api/admin/setup', { projectName: 'Orders', locale: { code: 'en' },
        administrator: { name: 'Owner', email: 'owner@example.test', password } }, { authorization: 'Bearer ' + env.AONIDA_SETUP_TOKEN })
      async function signIn(name: string) {
        const response = await request('/api/auth/sign-in/email', { email: name + '@example.test', password })
        const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        return { cookie, id: (await response.json()).user.id }
      }
      const owner = await signIn('owner')
      const management = '/api/admin/management/v1/access/'
      const admin = { cookie: owner.cookie }
      const read = ['documents:read', 'model.order:read', 'field.order.number:read', 'field.order.state:read']
      const write = [...read, 'orders:ship', 'model.orderactivity:read', 'field.orderactivity.order:read']
      async function invite(name: string, permissions: string[]) {
        const email = name + '@example.test'
        const { role } = await (await request(management + 'roles', { name, permissions }, admin)).json()
        await request(management + 'invitations', { email, roleIds: [role.id], expiresInDays: 2 }, admin)
        const token = (await readFile(join(folder, '.invitation'), 'utf8')).match(/#invitation=([\w-]+)/)?.[1]
        assert.ok(token, 'Missing invitation link')
        await request('/api/invitations/accept', { token, firstName: name, lastName: 'Tester', password })
        return signIn(name)
      }
      const reader = await invite('reader', read)
      const partial = await invite('partial', write)
      const writer = await invite('writer', [...write, 'field.orderactivity.message:read'])
      const app = await createApp({ ...config, authentication: { baseURL, secret } }, { root: folder, production: false })
      try {
        assert.equal(await app.ready(), true)
        async function login({ cookie }: { cookie: string }) {
          const identity = await app.run(({ auth }) => auth.authenticate(new Request(baseURL, { headers: { cookie } })))
          assert.equal(identity.status, 'ok')
          return { actor: identity.actor }
        }
        const ownerAccess = await login(owner)
        const seed = async (number: string) => app.api.create({ model: 'order', data: { number } }, ownerAccess)
        const { id } = await seed('ORD-1')
        const other = await seed('ORD-2')
        const third = await seed('ORD-3')
        const input = { id, expectedVersion: 1 }
        const { Operation } = await import(entry)
        const direct = Operation.mutation({
          name: 'other.edit', access: { permission: 'documents:read' }, input: shipOrder.input,
          run: ({ ctx }: Parameters<typeof shipOrder.run>[0]) => ctx.documents.update({
            model: 'order', id, expectedVersion: 1, data: { state: 'shipped' },
          }),
        })
        await assert.rejects(app.api.execute(direct, input, ownerAccess), { code: 'RECORD_ACCESS_DENIED' })
        await assert.rejects(app.api.create({ model: 'order', data: { number: 'BAD', state: 'shipped' } }, ownerAccess),
          { code: 'RECORD_ACCESS_DENIED' })
        const post = async (cookie: string, key: string, data = input) => fetch(baseURL + '/api/admin/management/v1/operations/orders.shipOrder',
          { method: 'POST', headers: { cookie, origin: baseURL, 'content-type': 'application/json', 'Idempotency-Key': key },
            body: JSON.stringify({ contractVersion: 1, input: data }) })
        for (const cookie of [owner.cookie, writer.cookie]) {
          const denied = await fetch(baseURL + '/api/admin/management/v1/models/order/documents/' + id, {
            method: 'PATCH', headers: { cookie, origin: baseURL, 'content-type': 'application/json' },
            body: JSON.stringify({ expectedVersion: 1, data: { state: 'shipped' } }),
          })
          assert.equal(denied.status, 403)
        }
        const current = async () => (await app.api.find({ model: 'order', where: { id: { eq: id } } }, ownerAccess)).results[0]
        const events = () => sql`SELECT e.id, d.status FROM public.content_outbox_delivery d JOIN public.content_outbox_event e ON e.id=d.event_id WHERE target='@orders.logShipment'`
        for (const name of ['reader', 'partial']) {
          const access = await login(name === 'reader' ? reader : partial)
          await assert.rejects(app.api.execute(shipOrder, input, { ...access, idempotencyKey: crypto.randomUUID() }), { code: 'RECORD_ACCESS_DENIED' })
          assert.equal((await current()).state, 'pending')
          assert.equal((await current()).version, 1)
          assert.equal((await app.api.find({ model: 'orderActivity', pagination: { total: true } }, ownerAccess)).results.length, 0)
          assert.equal((await events()).length, 0)
        }
        const access = await login(writer)
        const intent = { ...access, idempotencyKey: crypto.randomUUID() }
        await assert.rejects(app.api.execute(direct, input, access), { code: 'RECORD_ACCESS_DENIED' })
        const response = await post(writer.cookie, intent.idempotencyKey)
        assert.equal(response.status, 200, (await response.clone().json()).error?.code)
        const result = await app.api.execute(shipOrder, input, intent)
        assert.deepEqual((await response.json()).result, result)
        assert.equal((await post(writer.cookie, intent.idempotencyKey)).status, 200)
        // Recreate the application from the installed package and the same credential.
        const reopened = await createApp({ ...config, authentication: { baseURL, secret } }, { root: folder, production: false })
        try {
          const identity = await reopened.run(({ auth }) => auth.authenticate(new Request(baseURL, { headers: { cookie: writer.cookie } })))
          assert.equal(identity.status, 'ok')
          assert.deepEqual(await reopened.api.execute(shipOrder.name, input, { actor: identity.actor, idempotencyKey: intent.idempotencyKey }), result)
        } finally { await reopened.close() }
        const disabled = await createApp({ ...config, modules: [{ ...config.modules[0], enabled: false }],
          authentication: { baseURL, secret } }, { root: folder, production: false })
        try {
          const identity = await disabled.run(({ auth }) => auth.authenticate(new Request(baseURL, { headers: { cookie: owner.cookie } })))
          assert.equal(identity.status, 'ok')
          await assert.rejects(disabled.api.execute(shipOrder, input, { actor: identity.actor, idempotencyKey: intent.idempotencyKey }),
            { code: 'OPERATION_NOT_FOUND' })
        } finally { await disabled.close() }
        console.log('Verified receipt replay across App lifetimes and disabled module denial.')
        assert.equal((await post(reader.cookie, intent.idempotencyKey)).status, 403)
        const differentActor = await post(owner.cookie, intent.idempotencyKey)
        assert.equal(differentActor.status, 409)
        assert.equal((await differentActor.json()).error.code, 'BUSINESS_CONFLICT')
        assert.equal((await post(writer.cookie, crypto.randomUUID())).status, 409)
        const history = await sql`SELECT actor_id, version_after, correlation_id FROM public.operation_logs WHERE action='business.orders.orders.ship_order.shipped'`
        assert.equal(history.length, 1)
        assert.equal(history[0]?.actor_id, 'user:' + writer.id)
        assert.equal(history[0]?.version_after, 2)
        assert.equal(history[0]?.correlation_id, response.headers.get('x-request-id'))
        assert.equal((await sql`SELECT id FROM public.cms_job_execution WHERE job_name='orders.prepareDispatch'`).length, 1)
        assert.equal(result.orderId, id)
        assert.deepEqual(await sql.unsafe(`SELECT target_id FROM public.order_activity_order WHERE source_id=$1`, [result.activityId]), [{ target_id: id }])
        assert.equal((await current()).state, 'shipped')
        assert.equal((await events()).length, 1)
        // The installed server drains the Outbox. Observe its terminal outcome without a competing worker.
        for (let poll = 0; poll < 50 && (await events())[0]?.status === 'pending'; poll++) await Bun.sleep(100)
        assert.equal((await events())[0]?.status, 'accepted')
        const compete = () => post(writer.cookie, crypto.randomUUID(), { id: third.id, expectedVersion: 1 })
        assert.deepEqual((await Promise.all([compete(), compete()])).map(r => r.status).sort(), [200, 409])
        assert.equal((await app.api.find({ model: 'orderActivity', pagination: { total: true } }, access)).results.length, 2)
        console.log('Verified ordinary shipment, denied access, transaction rollback, duplicate rejection and durable delivery.')
        if (process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE) {
          const edit = await seed('ORD-4')
          const conflict = await seed('ORD-5')
          const dispatch = await seed('ORD-6')
          await run(['node', join(import.meta.dir, 'dashboard/orders.mjs')], {
            ...env, ORDER_DISPATCH: dispatch.id, ORDER_ID: other.id, ORDER_EDIT: edit.id, ORDER_CONFLICT: conflict.id, ORDER_READER: reader.id,
            ORDER_SESSIONS: JSON.stringify({ owner: owner.cookie, writer: writer.cookie, reader: reader.cookie }),
          })
        }
        await request(management + 'users/' + writer.id + '/roles', { roleIds: [] }, admin, 'PUT')
        await assert.rejects(app.api.execute(shipOrder, input, intent), { code: 'RECORD_ACCESS_DENIED' })
        assert.equal((await post(writer.cookie, intent.idempotencyKey)).status, 403)
      } finally { await app.close() }
      assert.equal(await app.ready(), false)
      assert.ok((await fetch(baseURL + '/health/ready')).ok)
      console.log('Verified revocation, App disposal and independent server readiness.')
    } finally { server.kill(); await server.exited }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

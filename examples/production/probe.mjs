import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { request } from 'node:https'
import { createApp, Operation } from 'aonida'
import { z } from 'zod'
import config from './.aonida/build/app.config.js'

const origin = process.env.AUTH_BASE_URL
const profile = process.env.PROFILE
const multi = profile === 'C'
const mode = process.argv[2]
assert.ok(['seed', 'check', 'logout', 'login', 'interrupt', 'queue', 'pending', 'write', 'upload', 'delete', 'readonly', 'continuity'].includes(mode))
const data = existsSync('/tmp/state') ? JSON.parse(readFileSync('/tmp/state')) : {}
const save = () => writeFileSync('/tmp/state', JSON.stringify(data), { mode: 0o600 })
const email = 'editor@example.test'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const file = id => '/api/admin/management/v1/media/asset/' + id + '/file'
const read = { model: 'article', locale: 'en', select: { title: true } }
const query = '/api/content/v1/query'
function http(path, body, host = 'cms', headers = {}) {
  const bytes = Buffer.isBuffer(body) ? body : body && Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: host, port: 8443, servername: 'cms', path, method: body ? 'POST' : 'GET',
      headers: { host: 'cms:8443', origin, ...(data.cookie ? { cookie: data.cookie } : {}),
        ...(bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {}), ...headers },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.setTimeout(8000, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(bytes)
  })
}
async function login() {
  delete data.cookie
  const challenge = await http('/api/auth/email-otp/send-verification-otp', { email, type: 'email-verification' })
  assert.equal(challenge.status, 200)
  const api = 'http://mail:8025/api/v1/'
  const { messages } = await (await fetch(api + 'messages')).json()
  const msg = await (await fetch(api + 'message/' + messages.find(m => m.To[0].Address === email).ID)).json()
  const code = msg.Text.match(/\b\d{8}\b/)[0]
  const password = readFileSync('/keys/password', 'utf8').trim()
  const result = await http('/api/auth/sign-in/email', { email, password }, 'cms', {
    cookie: challenge.headers['set-cookie'][0].split(';')[0], 'x-aonida-login-code': code,
  })
  assert.equal(result.status, 200)
  const cookies = result.headers['set-cookie']
  assert.ok(cookies.some(row => row.startsWith('__Host-') && row.includes('Secure') && row.includes('HttpOnly')))
  data.cookie = cookies.map(row => row.split(';')[0]).join('; ')
  save()
}
if (mode === 'continuity') {
  for (let i = 0; i < 80; i++) {
    const response = await http(query, read, 'peer')
    assert.equal(JSON.parse(response.body).items[0].title, 'News')
    console.log(Date.now(), response.status)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  process.exit(0)
}
if (mode === 'login' || mode === 'seed') await login()
if (mode === 'logout') {
  assert.equal((await http('/api/auth/sign-out', {})).status, 200)
  for (const host of multi ? ['cms', 'peer'] : ['cms']) assert.equal((await http(file(data.asset), null, host)).status, 401)
  console.log('revoked')
  process.exit(0)
}
if (mode === 'seed') {
  assert.equal((await http('/dashboard/')).status, 308)
  const page = await http('/dashboard')
  assert.equal(page.status, 200)
  assert.equal((await http(page.body.toString().match(/src="([^"]+\.js)"/)[1])).status, 200)
  assert.equal((await http('/api/admin/setup', {})).status, 404)
  const path = '/api/admin/management/v1/media/asset/upload?filename=test.png'
  const headers = { 'content-type': 'image/png' }
  assert.equal((await http(path, png, 'cms', { ...headers, origin: 'https://other.invalid' })).status, 403)
  assert.equal((await http(path, Buffer.alloc(1048577), 'cms', headers)).status, 413)
  const upload = await http(path, png, 'cms', headers)
  assert.equal(upload.status, 201)
  data.asset = JSON.parse(upload.body).id
  save()
}
const app = await createApp(config)
try {
  const identity = await app.run(({ auth }) => auth.authenticate(new Request(origin, { headers: { cookie: data.cookie } })))
  assert.equal(identity.status, 'ok')
  const access = { actor: identity.actor }
  const op = run => app.api.execute(Operation.mutation({
    name: 'trial.edit', access: { permission: 'documents:write' }, input: z.object({}),
    run: ({ ctx }) => run(ctx.documents),
  }), {}, access)
  if (mode === 'seed') {
    data.author = (await app.api.create({ model: 'author', data: { name: 'Author' } }, access)).id
    const doc = await app.api.create({ model: 'article', locale: 'en', data: {
      title: 'News', author: data.author, cover: { model: 'asset', assetId: data.asset, caption: 'Image' },
    } }, access)
    data.article = doc.id
    save()
    if (profile !== 'A') await app.run(({ locale }) => locale.registerLocale({ code: 'pl' }))
    await op(async docs => {
      const target = { model: 'article', id: doc.id }
      const last = profile === 'A' ? doc : await docs.createLocale({
        ...target, locale: 'pl', expectedVersion: doc.version, data: { title: 'Wieści' },
      })
      return docs.publishAll({ ...target, expectedVersion: last.version, confirmShared: true })
    })
    if (profile !== 'A') {
      data.schedule = (await app.jobs.createSchedule({ name: 'trial.square', input: 12, everyMs: 30000, overlap: 'skip' })).id
      data.job = (await app.jobs.enqueue('trial.square', 9)).id
    }
    if (multi) {
      data.order = (await app.api.create({ model: 'order', data: { number: '0001', state: 'pending' } }, access)).id
      await app.api.execute('orders.shipOrder', { id: data.order, expectedVersion: 1 }, { ...access, idempotencyKey: crypto.randomUUID() })
      data.flow = await app.workflows.start('trial.import', 'Durable', { ...access, idempotencyKey: 'durable' })
    }
    save()
  }
  for (const host of multi ? ['cms', 'peer'] : ['cms']) {
    assert.equal((await http('/health/ready', null, host)).status, 200)
    assert.deepEqual((await http(file(data.asset), null, host)).body, png)
    assert.equal(JSON.parse((await http(query, read, host)).body).items[0].title, 'News')
  }
  const target = { model: 'article', id: data.article, locale: 'en' }
  await op(async docs => {
    const article = await docs.findById({ ...target, stage: 'published' })
    assert.equal(article.author, data.author)
    assert.equal(article.cover.assetId, data.asset)
    assert.equal((await docs.findById({ model: 'author', id: data.author })).name, 'Author')
    if (profile !== 'A') assert.equal((await docs.findById({ ...target, locale: 'pl', stage: 'published' })).title, 'Wieści')
    if (multi) assert.equal((await docs.findById({ model: 'order', id: data.order })).state, 'shipped')
  })
  if (mode === 'upload') {
    const added = await http('/api/admin/management/v1/media/asset/upload?filename=later.png', png, 'cms', { 'content-type': 'image/png' })
    assert.equal(added.status, 201)
    data.later = JSON.parse(added.body).id
    assert.deepEqual((await http(file(data.later))).body, png)
    save()
  }
  if (mode === 'delete') {
    assert.ok(data.later && data.later !== data.asset)
    assert.deepEqual((await http(file(data.later), null, multi ? 'peer' : 'cms')).body, png)
    await app.run(({ media }) => media.delete({ model: 'asset', id: data.later }, access))
    assert.equal((await http(file(data.later))).status, 404)
    delete data.later
    save()
  }
  if (mode === 'readonly') {
    const response = await http('/api/admin/management/v1/media/asset/upload?filename=test.png', png, 'peer', { 'content-type': 'image/png' })
    assert.equal(response.status, 502)
    assert.equal(JSON.parse(response.body).error.code, 'PROVIDER_FAILED')
    assert.doesNotMatch(response.body.toString(), /\/media|EROFS|EACCES/)
  }
  if (mode === 'write') {
    const added = await app.api.create({ model: 'author', data: { name: 'Restored' } }, access)
    assert.equal((await op(docs => docs.findById({ model: 'author', id: added.id }))).name, 'Restored')
  }
  if (mode === 'interrupt' || mode === 'queue' || mode === 'pending') {
    assert.ok(multi)
    const input = mode === 'interrupt' ? 77 : mode === 'queue' ? 78 : 79
    data.extra = (await app.jobs.enqueue('trial.square', input)).id
    data.expected = input * input
    if (mode === 'pending') {
      data.flow = await app.workflows.start('trial.import', 'Durable', { ...access, idempotencyKey: 'restore-' + data.extra })
    }
    save()
  }
  if (mode === 'check') {
    if (data.extra) {
      const job = await app.jobs.get(data.extra)
      assert.equal(job.result, data.expected)
      console.log('recovered', job.result, job.attempts)
    }
    if (profile !== 'A') assert.equal((await app.jobs.get(data.job)).result, 81)
    if (multi) {
      const flow = await app.workflows.wait(data.flow, { ...access, timeoutMs: 1000 })
      assert.equal(flow.status, 'succeeded')
      assert.equal((await op(docs => docs.findById({ model: 'author', id: flow.output }))).name, 'Durable')
    }
  }
  console.log(profile, mode, 'passed')
} finally { await app.close() }

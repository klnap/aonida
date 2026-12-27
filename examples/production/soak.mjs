// Feed on stdin from the probe container's /app directory, after C passes check.
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApp, Operation } from 'aonida'
import { z } from 'zod'
import config from './.aonida/build/app.config.js'
import { request } from 'node:https'
import assert from 'node:assert/strict'

const state = JSON.parse(readFileSync('/tmp/state'))
const origin = process.env.AUTH_BASE_URL
const minutes = Number(process.env.MINUTES || 30)
assert.ok(Number.isInteger(minutes) && minutes > 0 && minutes <= 60)
const session = { cookie: state.cookie }
const query = JSON.stringify({ model: 'article', locale: 'en', select: { title: true } })
const target = { model: 'article', id: state.article, locale: 'en' }
const label = Date.now()
const sample = (event, details) => console.log(JSON.stringify({ event, at: Date.now(), ...details }))
const edit = Operation.mutation({
  name: 'trial.write', access: { permission: 'documents:write' }, input: z.string(),
  async run({ input, ctx }) {
    const row = await ctx.documents.findById(target)
    const result = await ctx.documents.update({
      ...target, scope: 'localized', expectedVersion: row.version, data: { title: input },
    })
    assert.equal(result.title, input)
  },
})
function hit(host) {
  return new Promise(resolve => {
    const start = performance.now()
    const done = status => resolve({ status, ms: performance.now() - start })
    const req = request({
      hostname: host, servername: 'cms', port: 8443, method: 'POST', path: '/api/content/v1/query',
      headers: { host: 'cms:8443', 'content-type': 'application/json' },
    }, res => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('error', () => done('response'))
      res.on('end', () => {
        if (res.statusCode !== 200) return done(String(res.statusCode))
        try { done(JSON.parse(body).items[0].title === 'News' ? 'ok' : 'mismatch') }
        catch { done('invalid') }
      })
    })
    req.setTimeout(5000, () => req.destroy(new Error('timeout')))
    req.on('error', e => done(e.code || 'transport'))
    req.end(query)
  })
}
const app = await createApp({ ...config, providers: {
  ...config.providers,
  translation: { dataBoundary: 'local', async translate({ units }) {
    return { units: units.map(({ id, text }) => ({ id, text: 'PL ' + text })) }
  } },
} })
const started = performance.now()
try {
  for (let minute = 0; minute <= minutes; minute++) {
    const window = performance.now()
    const latencies = [], writes = [], counts = {}
    let job, flow, media = 0, translations = 0
    const active = await fetch(origin + '/api/auth/get-session', { headers: {
      ...session, 'sec-fetch-site': 'same-origin', 'x-aonida-activity': '1',
    } })
    assert.ok((await active.json())?.user)
    const auth = await app.run(({ auth }) => auth.authenticate(new Request(origin, { headers: session })))
    assert.equal(auth.status, 'ok')
    const access = { actor: auth.actor }
    for (let tick = 0; tick < 60; tick++) {
      const results = await Promise.all(['cms', 'peer', 'cms', 'peer'].map(hit))
      for (const { status, ms } of results) {
        counts[status] = (counts[status] || 0) + 1
        if (status === 'ok') latencies.push(ms)
      }
      if (tick % 10 === 0) {
        const before = performance.now()
        await app.api.execute(edit, 'Working ' + label + '-' + minute + '-' + tick, access)
        writes.push(performance.now() - before)
        const image = await app.run(({ media }) => media.get({ model: 'asset', id: state.asset }, access))
        assert.equal((await new Response(image.body).arrayBuffer()).byteLength, 68)
        media++
        const suggestion = await app.run(({ locale }) => locale.translateField({
          model: 'article', id: state.article, sourceLocale: 'en', targetLocale: 'pl', field: 'title', overwrite: true,
        }))
        assert.ok(suggestion.values.title.startsWith('PL '))
        translations++
      }
      if (tick === 0) {
        const order = await app.api.create({ model: 'order', data: { number: label + '-' + minute, state: 'pending' } }, access)
        const shipment = await app.api.execute('orders.shipOrder', { id: order.id, expectedVersion: order.version }, { ...access, idempotencyKey: crypto.randomUUID() })
        assert.equal(shipment.orderId, order.id)
        job = await app.jobs.enqueue('trial.square', 11)
        flow = await app.workflows.start('trial.import', 'Window ' + minute, { ...access, idempotencyKey: label + '-' + minute })
      }
      await sleep(Math.max(0, window + (tick + 1) * 1000 - performance.now()))
    }
    assert.equal((await app.jobs.get(job.id)).result, 121)
    const result = await app.workflows.wait(flow, { ...access, timeoutMs: 1000 })
    assert.equal(result.status, 'succeeded')
    latencies.sort((a, b) => a - b)
    const percentile = p => Number(latencies[Math.ceil(p * latencies.length) - 1]?.toFixed(2))
    sample('window', { minute, elapsed: Math.round(performance.now() - started), counts,
      p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), writes: writes.length,
      writeMax: Number(Math.max(...writes).toFixed(2)), media, translations, shipped: 1, job: 121, flow: result.status })
  }
} finally { await app.close() }
sample('idle', {})
await sleep(60000)
sample('recovery', { statuses: (await Promise.all(['cms', 'peer'].map(hit))).map(x => x.status) })

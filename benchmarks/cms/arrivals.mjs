// Fixed offered rate from a separate Node process. Latency starts at the planned arrival.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const [url, rateText] = process.argv.slice(2)
const rate = Number(rateText)
const target = new URL(url)
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.protocol, 'http:')
assert([100, 500, 1000].includes(rate))
const duration = 3000
const n = (duration * rate) / 1000
const lag = [],
  us = [],
  errors = {},
  pending = new Set()
let bytes = 0,
  peak = 0
const request = async (due) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error' })
    const raw = await response.text()
    if (!response.ok) {
      errors[response.status] = (errors[response.status] ?? 0) + 1
      return
    }
    const row = JSON.parse(raw)
    if (target.pathname === '/empty') assert.equal(row.ok, true)
    else {
      assert.equal(row.slug, 'p0000001')
      assert.equal(row.title, 'Product 1')
      assert.equal(row.segment, 'common')
      assert.equal(row.description, 'x'.repeat(37))
    }
    us.push(Math.round(1000 * (performance.now() - due)))
    bytes += Buffer.byteLength(raw)
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error
    errors[error.name] = (errors[error.name] ?? 0) + 1
  }
}
for (let i = 0; i < 10; i++) await request(performance.now())
assert.equal(us.length, 10)
us.length = 0
bytes = 0
const cpu = process.cpuUsage()
const start = performance.now()
for (let i = 0; i < n; i++) {
  const due = start + (i * 1000) / rate
  while (performance.now() < due) await delay(Math.max(1, Math.floor(due - performance.now())))
  lag.push(Math.round(1000 * (performance.now() - due)))
  if (pending.size >= 100) {
    errors.clientCap = (errors.clientCap ?? 0) + 1
    continue
  }
  const task = request(due).finally(() => pending.delete(task))
  pending.add(task)
  peak = Math.max(peak, pending.size)
}
await Promise.all(pending)
const elapsed = performance.now() - start
const usage = process.cpuUsage(cpu)
lag.sort((a, b) => a - b)
const sorted = us.toSorted((a, b) => a - b)
const pct = (q) => sorted[Math.ceil(q * sorted.length) - 1] / 1000
assert.equal(us.length + Object.values(errors).reduce((a, b) => a + b, 0), n)
console.log(
  JSON.stringify({
    n,
    elapsed,
    rate,
    peak,
    lag95: lag[Math.ceil(n * 0.95) - 1] / 1000,
    maxLag: lag.at(-1) / 1000,
    clientMs: (usage.user + usage.system) / 1000,
    errors,
    bytes,
    ok: us.length,
    rps: (us.length * 1000) / elapsed,
    p50: pct(0.5),
    p95: pct(0.95),
    us,
  }),
)

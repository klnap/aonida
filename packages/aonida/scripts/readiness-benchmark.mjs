// Run with Node after building aonida. Only a disposable loopback cluster is supported.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from 'pg'
import { createApp, defineJob, defineModule } from 'aonida'
import { migrate, migrateOwner } from 'aonida/database/postgres'

const admin = new URL(process.env.AONIDA_TEST_POSTGRES_ADMIN_URL)
assert.ok(['postgres:', 'postgresql:'].includes(admin.protocol) &&
  ['127.0.0.1', '[::1]'].includes(admin.hostname) && admin.pathname === '/postgres' && !admin.search && !admin.hash)
const name = 'readiness_' + randomUUID().replaceAll('-', '')
const url = new URL(name, admin).href
const observer = new Client({ connectionString: admin.href })
await observer.connect()
const folder = await mkdtemp(join(import.meta.dirname, '.readiness-'))
const jobProbe = process.argv.includes('--job')
const started = Promise.withResolvers()
const release = Promise.withResolvers()
const modules = jobProbe ? [defineModule({
  id: 'job-test',
  jobs: [defineJob({
    name: 'test.probe', input: { parse(value) { return value } },
    async run() { started.resolve(); await release.promise; return null },
  })],
})] : Array.from({ length: 6 }, (_, index) => defineModule({ id: 'feature-' + index, migrations: 'feature-' + index }))
const config = { models: [], modules, database: { url, migrations: folder }, logger() {},
  authentication: { baseURL: 'https://example.test', secret: randomUUID() } }
const stats = async () => (await observer.query('SELECT numbackends, sessions, xact_commit FROM pg_stat_database WHERE datname=$1', [name])).rows[0]
const rss = () => Math.round(process.memoryUsage.rss() / 1048576)
const ms = start => +(performance.now() - start).toFixed(2)
let created = false
try {
  await observer.query('CREATE DATABASE "' + name + '"')
  created = true
  await cp(join(import.meta.dirname, '../../../apps/playground/migrations'), folder, { recursive: true })
  await migrate({ url, folder })
  for (const module of modules) {
    if (!module.migrations) continue
    const path = join(folder, module.migrations)
    await mkdir(join(path, 'orm'), { recursive: true })
    await writeFile(join(path, 'orm/Migration20261213000000.js'), `import { Migration } from 'aonida/migrations'
      export class Initial extends Migration { up() { this.addSql('CREATE TABLE settings (id text PRIMARY KEY)') } }`)
    await migrateOwner({ url, folder: path, owner: 'module:' + module.id })
  }
  console.log(process.version, 'after migration', await stats())
  const start = performance.now()
  const app = await createApp(config, { production: true })
  try {
    console.log({ startupMs: ms(start), rssMiB: rss(), idle: await stats() })
    if (jobProbe) await probeJob(app)
    else for (const width of [1, 8]) {
      const probe = () => Promise.all(Array.from({ length: width }, () => app.ready()))
      assert.ok((await probe()).every(Boolean))
      const times = []
      const cpu = process.cpuUsage()
      for (let i = 0; i < 20; i++) {
        const begin = performance.now()
        assert.ok((await probe()).every(Boolean))
        times.push(ms(begin))
      }
      const { user, system } = process.cpuUsage(cpu)
      times.sort((a, b) => a - b)
      console.log({ width, p50Ms: times[9], p95Ms: times[18], cpuMs: (user + system) / 1000, rssMiB: rss(), db: await stats() })
    }
  } finally {
    const begin = performance.now()
    await app.close()
    console.log({ closeMs: ms(begin), peakMiB: process.resourceUsage().maxRSS / 1024, final: await stats() })
  }
} finally {
  try { if (created) await observer.query('DROP DATABASE "' + name + '"') }
  finally { await observer.end(); await rm(folder, { recursive: true, force: true }) }
}

if (jobProbe) {
  const end = performance.now()
  process.once('beforeExit', () => console.log({ cleanupToIdleMs: ms(end) }))
}

async function probeJob(app) {
  const lock = new Client({ connectionString: url })
  await lock.connect()
  try {
    const queued = await app.jobs.enqueue('test.probe', {})
    const run = app.processJobs({ limit: 1, leaseMs: 5000 })
    await Promise.race([started.promise, run.then(() => { throw new Error('Job did not start.') })])
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM cms_job_execution WHERE id=$1 FOR UPDATE', [queued.id])
    // Hold for two renewal ticks, then release before lease expiry.
    await new Promise(resolve => setTimeout(resolve, 3500))
    const blocked = await observer.query(`SELECT count(*)::int AS renewals FROM pg_stat_activity
      WHERE datname=$1 AND wait_event_type='Lock' AND query LIKE '%SET lease_until%'`, [name])
    console.log({ blockedRenewals: blocked.rows[0].renewals })
    const drain = app.jobs.drain(5000)
    await lock.query('COMMIT')
    release.resolve()
    await drain
    assert.equal((await run).completed, 1)
  } finally {
    release.resolve()
    await lock.end()
  }
}

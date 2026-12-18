import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQL } from 'bun'
import { migrate } from 'aonida/database/postgres'
import { playgroundPostgres, playgroundPostgresBinding } from '../local-postgres.js'

/** Only create and drop a fresh database in the labelled local Playground container. */
export async function withIsolatedFixture<T>(run: (fixture: { url: string; storageDirectory: string }) => Promise<T>, folder = join(import.meta.dir, '../migrations')): Promise<T> {
  const override = process.env.AONIDA_DASHBOARD_FIXTURE_DATABASE_URL
  const container = process.env.AONIDA_DASHBOARD_FIXTURE_CONTAINER
  const label = process.env.AONIDA_DASHBOARD_FIXTURE_LABEL
  let adminUrl: string = playgroundPostgres.adminUrl
  const isolatedAdmin = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
  if (isolatedAdmin) {
    let url: URL
    try { url = new URL(isolatedAdmin) } catch { throw new Error('AONIDA_TEST_POSTGRES_ADMIN_URL must be a PostgreSQL admin URL.') }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        !url.port || !['/postgres', '/template1'].includes(url.pathname) || url.search || url.hash) {
      throw new Error('The disposable Dashboard fixture admin URL must target the local postgres or template1 database on an explicit port.')
    }
    adminUrl = isolatedAdmin
  } else if (override) {
    if (!container || !label) throw new Error('A custom Dashboard fixture database requires its task-owned container name and label.')
    let url: URL
    try { url = new URL(override) } catch { throw new Error('The Dashboard fixture database URL must be a PostgreSQL URL.') }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.port || url.pathname !== '/postgres' || url.search || url.hash) {
      throw new Error('The Dashboard fixture database must point to the local postgres database on an explicit port.')
    }
    const format = `{{index .Config.Labels "com.aonida.dashboard-fixture"}} {{.State.Running}}{{range index .NetworkSettings.Ports "5432/tcp"}} {{.HostIp}}:{{.HostPort}}{{end}}`
    const inspection = Bun.spawnSync(['docker', 'inspect', '--format', format, container], { stderr: 'ignore' })
    if (inspection.exitCode !== 0 || inspection.stdout.toString().trim() !== `${label} true 127.0.0.1:${url.port}`) {
      throw new Error('The configured Dashboard fixture PostgreSQL container is not running with its expected ownership label and isolated port.')
    }
    adminUrl = override
  } else {
    const { host, port } = playgroundPostgres
    if (playgroundPostgresBinding() !== `true true ${host}:${port}`) {
      throw new Error('Start the labelled local Playground PostgreSQL container with bun run db:up.')
    }
  }
  const database = `aonida_check_${crypto.randomUUID().replaceAll('-', '')}`
  const storageDirectory = await mkdtemp(join(tmpdir(), 'aonida-check-'))
  const admin = new SQL(adminUrl, { max: 1 })
  const url = new URL(database, adminUrl).href
  let created = false
  try {
    await admin.unsafe(`CREATE DATABASE ${database}`)
    created = true
    await migrate({ url, folder })
    return await run({ url, storageDirectory })
  } finally {
    try {
      if (created) await admin.unsafe(`DROP DATABASE ${database}`)
    } finally {
      try { await admin.close() } finally { await rm(storageDirectory, { recursive: true, force: true }) }
    }
  }
}

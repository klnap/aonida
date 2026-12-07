import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQL } from 'bun'
import { migrate } from '@aonida/database-postgres'

/** Only create and drop a fresh database in the labelled local Playground container. */
export async function withIsolatedFixture<T>(run: (fixture: { url: string; storageDirectory: string }) => Promise<T>): Promise<T> {
  const inspected = Bun.spawnSync(['docker', 'inspect', '--format', '{{index .Config.Labels "com.tbdcms.playground"}} {{.State.Running}}{{range index .NetworkSettings.Ports "5432/tcp"}} {{.HostIp}}:{{.HostPort}}{{end}}', 'tbd-cms-playground-postgres'])
  if (inspected.exitCode !== 0 || inspected.stdout.toString().trim() !== 'true true 127.0.0.1:55432') {
    throw new Error('Start the labelled local Playground PostgreSQL container with bun run db:up.')
  }
  const database = `tbdcms_check_${crypto.randomUUID().replaceAll('-', '')}`
  const storageDirectory = await mkdtemp(join(tmpdir(), 'tbdcms-check-'))
  const base = 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432'
  const admin = new SQL(`${base}/postgres`, { max: 1 })
  const url = `${base}/${database}`
  let created = false
  try {
    await admin.unsafe(`CREATE DATABASE ${database}`)
    created = true
    await migrate({ url, folder: join(import.meta.dir, '../migrations') })
    return await run({ url, storageDirectory })
  } finally {
    try {
      if (created) await admin.unsafe(`DROP DATABASE ${database}`)
    } finally {
      try { await admin.close() } finally { await rm(storageDirectory, { recursive: true, force: true }) }
    }
  }
}

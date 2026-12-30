import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQL } from 'bun'
import { migrate } from 'aonida/database/postgres'
import { verificationAdminUrl } from '../local-postgres.js'

/** Create and drop one database inside the verification container. */
export async function withIsolatedFixture<T>(run: (fixture: { url: string; storageDirectory: string }) => Promise<T>, folder = join(import.meta.dir, '../migrations')): Promise<T> {
  const adminUrl = verificationAdminUrl()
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

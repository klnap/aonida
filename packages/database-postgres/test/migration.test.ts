import { describe, expect, test } from 'bun:test'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { migrate, readMigrationStatus } from '../src/migrations.js'
import { createOrm, databaseOf } from '../src/orm/index.js'
import { applyLegacy, fingerprint, migrationFolder, withDatabase } from './support.js'

const status = async (url: string, folder: string) => {
  const orm = await createOrm({ url, maxConnections: 1 })
  try { return await readMigrationStatus(databaseOf(orm.em), folder) } finally { await orm.close() }
}

describe('migration adoption', () => {
  test('a new database gets the full history and the same schema as a database built by the legacy tool', async () => {
    const m = await migrationFolder()
    try {
      const fresh = await withDatabase(async (url, sql) => {
        const result = await migrate({ url, folder: m.folder })
        expect(result.adopted).toEqual([])
        expect(result.applied).toHaveLength(m.entries.length)
        expect(await status(url, m.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
        expect(await migrate({ url, folder: m.folder })).toEqual({ adopted: [], applied: [] })
        return fingerprint(sql)
      })
      const legacy = await withDatabase(async (_url, sql) => { await applyLegacy(sql, m.folder, m.entries); return fingerprint(sql) })
      expect(fresh).toEqual(legacy)
    } finally { await m.dispose() }
  }, 120_000)

  test('a fully migrated legacy database is adopted once, without replaying anything or changing the schema', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`INSERT INTO cms_content_locales (code, label, direction) VALUES ('zz', 'Test', 'ltr')`)
        const before = await fingerprint(sql)
        expect(await status(url, m.folder)).toMatchObject({ state: 'pending' })
        const first = await migrate({ url, folder: m.folder })
        expect(first.adopted).toHaveLength(m.entries.length)
        expect(first.applied).toEqual([])
        expect(await migrate({ url, folder: m.folder })).toEqual({ adopted: [], applied: [] })
        expect(await status(url, m.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
        expect(await fingerprint(sql)).toEqual(before)
        expect(await sql.unsafe(`SELECT code FROM cms_content_locales WHERE code = 'zz'`)).toEqual([{ code: 'zz' }])
        expect(await sql.unsafe(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)).toEqual([{ n: m.entries.length }])
      })
    } finally { await m.dispose() }
  }, 120_000)

  test('a legacy prefix is adopted and the remaining history runs exactly once', async () => {
    const full = await migrationFolder()
    const partial = await migrationFolder(20)
    try {
      const expected = await withDatabase(async (_u, sql) => { await applyLegacy(sql, full.folder, full.entries); return fingerprint(sql) })
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, partial.folder, partial.entries)
        const result = await migrate({ url, folder: full.folder })
        expect(result.adopted).toHaveLength(20)
        expect(result.applied).toEqual(full.entries.slice(20).map(entry => entry.tag))
        expect(await fingerprint(sql)).toEqual(expected)
      })
    } finally { await full.dispose(); await partial.dispose() }
  }, 120_000)

  test('an existing database adopts the legacy history and then receives migrations created since', async () => {
    const frozen = await migrationFolder()
    const current = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, frozen.folder, frozen.entries)
        const result = await migrate({ url, folder: current.folder })
        expect(result.adopted).toHaveLength(frozen.entries.length)
        const ormFiles = (await readdir(join(current.folder, 'orm'))).filter(file => file.endsWith('.ts')).map(file => file.slice(0, -3))
        expect(result.applied).toHaveLength(ormFiles.length)
        expect(new Set(result.applied)).toEqual(new Set(ormFiles))
        expect(result.applied.some(name => name === 'Migration20261208191300_native_access_management')).toBe(true)
        expect(await status(url, current.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
      })
    } finally { await frozen.dispose(); await current.dispose() }
  }, 120_000)

  test('divergent histories are refused and nothing is recorded', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`UPDATE drizzle.__drizzle_migrations SET hash = 'tampered' WHERE id = 3`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow('diverges')
        expect(await status(url, m.folder)).toMatchObject({ state: 'incompatible' })
        expect((await sql.unsafe(`SELECT to_regclass('mikro_orm_migrations') AS t`) as { t: string | null }[])[0]!.t === null || (await sql.unsafe(`SELECT count(*)::int AS n FROM mikro_orm_migrations`) as { n: number }[])[0]!.n === 0).toBe(true)
      })
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`DROP TABLE content_trash`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow('missing')
      })
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`UPDATE drizzle.__drizzle_migrations SET created_at = created_at + 1 WHERE id = 1`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow('diverges')
      })
    } finally { await m.dispose() }
  }, 120_000)

  test('a failing migration leaves the schema and history unchanged and can be retried', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: m.folder })
        const before = await fingerprint(sql)
        await mkdir(join(m.folder, 'orm'), { recursive: true })
        await writeFile(join(m.folder, 'orm', 'Migration20270101000000_broken.ts'),
          `import { Migration } from '@mikro-orm/migrations'\nexport class Broken extends Migration { override up() { this.addSql('CREATE TABLE zz_broken (id int)'); this.addSql('SELECT * FROM zz_missing') } }\n`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow()
        expect(await fingerprint(sql)).toEqual(before)
        // A corrected migration is a new file: applied history is immutable and module loading is cached per path.
        await rm(join(m.folder, 'orm', 'Migration20270101000000_broken.ts'))
        await writeFile(join(m.folder, 'orm', 'Migration20270101000001_fixed.ts'),
          `import { Migration } from '@mikro-orm/migrations'\nexport class Fixed extends Migration { override up() { this.addSql('CREATE TABLE zz_fixed (id int)') } }\n`)
        expect((await migrate({ url, folder: m.folder })).applied).toEqual(['Migration20270101000001_fixed'])
        expect(await sql.unsafe(`SELECT to_regclass('zz_fixed') IS NOT NULL AS present`)).toEqual([{ present: true }])
      })
    } finally { await m.dispose() }
  }, 120_000)

  test('concurrent migrations apply every migration exactly once', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        const results = await Promise.all([migrate({ url, folder: m.folder }), migrate({ url, folder: m.folder, lockWaitMs: 60_000 })])
        expect(results.flatMap(result => result.applied)).toHaveLength(m.entries.length)
        expect(await sql.unsafe(`SELECT count(*)::int AS n FROM mikro_orm_migrations`)).toEqual([{ n: m.entries.length }])
      })
    } finally { await m.dispose() }
  }, 180_000)
})

test('fresh application migration history installs only the framework schema and leaves setup uninitialized', async () => {
  const folder = join(import.meta.dir, `.tmp-migrations-${crypto.randomUUID()}`)
  try {
    await withDatabase(async (url, sql) => {
      expect(await status(url, folder)).toMatchObject({ state: 'pending', pending: 1 })
      expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: ['FrameworkSchema0001'] })
      expect(await status(url, folder)).toMatchObject({ state: 'up-to-date', applied: 1, pending: 0 })
      const [schema] = await sql`SELECT to_regclass('public.articles') AS articles, to_regclass('auth.session')::text AS sessions`
      expect(schema).toMatchObject({ articles: null, sessions: 'auth.session' })
      expect(await sql`SELECT * FROM public.cms_project_settings`).toHaveLength(0)
      expect(await sql`SELECT * FROM public.cms_administrators`).toHaveLength(0)
      expect(await sql`SELECT * FROM public.query_playground_installation`).toHaveLength(1)
      expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: [] })
    })
  } finally { await rm(folder, { recursive: true, force: true }) }
})

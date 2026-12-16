import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Pool, type PoolClient } from 'pg'
import { playgroundPostgres, playgroundPostgresBinding } from '../../../apps/playground/local-postgres.js'

export const aonidaRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
export const playgroundMigrations = resolve(aonidaRepositoryRoot, 'apps/playground/migrations')
export const playgroundAdminUrl = testAdminUrl()

function testAdminUrl(): string {
  const configured = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
  if (!configured) return playgroundPostgres.adminUrl
  let url: URL
  try { url = new URL(configured) } catch { throw new Error('AONIDA_TEST_POSTGRES_ADMIN_URL must be a PostgreSQL admin URL.') }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      !['/postgres', '/template1'].includes(url.pathname) || url.search || url.hash) {
    throw new Error('The disposable PostgreSQL admin URL must target the local postgres or template1 database without query options.')
  }
  return configured
}

export interface TestSQL {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, unknown>[]>
  unsafe<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<T[]>
  begin<T>(run: (transaction: TestSQL) => Promise<T>): Promise<T>
  close(): Promise<void>
}

// Hold an independent writer until cleanup skips its row or demonstrably waits
// on it. Committing then exposes stale selection followed by cascading deletion.
export async function pruneDuringRetry(peer: TestSQL, retry: (tx: TestSQL) => Promise<unknown>, prune: () => Promise<number>) {
  let pruning!: Promise<number>
  await peer.begin(async tx => {
    await retry(tx)
    let finished = false
    pruning = prune()
    const done = () => { finished = true }
    void pruning.then(done, done)
    for (let poll = 0; poll < 200; poll++) {
      if (finished) return
      const blockers = await tx`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`
      if (blockers.length) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Retention did not finish or wait on the retry transaction.')
  })
  return pruning
}

function createTestSQL(client: Pool | PoolClient, close?: () => Promise<void>): TestSQL {
  const query = (text: string, values?: readonly unknown[]) => client.query(text, values as unknown[] | undefined)
  const tagged = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce((result, part, index) => `${result}${index ? `$${index}` : ''}${part}`, '')
    return (await query(text, values)).rows as Record<string, unknown>[]
  }) as TestSQL
  tagged.unsafe = async <T extends Record<string, unknown>>(text: string, values: readonly unknown[] = []) =>
    (await query(text, values)).rows as T[]
  tagged.begin = async <T>(run: (transaction: TestSQL) => Promise<T>) => {
    if (!(client instanceof Pool)) throw new Error('Nested test database transactions are not supported.')
    const connection = await client.connect()
    const transaction = createTestSQL(connection)
    await connection.query('BEGIN')
    try {
      const result = await run(transaction)
      await connection.query('COMMIT')
      return result
    } catch (error) {
      await connection.query('ROLLBACK')
      throw error
    } finally { connection.release() }
  }
  tagged.close = close ?? (async () => {})
  return tagged
}

/** Creates and drops a uniquely named database in the labelled local Playground container. */
export async function withDatabase<T>(run: (url: string, sql: TestSQL) => Promise<T>): Promise<T> {
  if (!process.env.AONIDA_TEST_POSTGRES_ADMIN_URL && playgroundPostgresBinding() !== `true true ${playgroundPostgres.host}:${playgroundPostgres.port}`) {
    throw new Error('Start the labelled local Playground PostgreSQL container with bun run db:up, or set AONIDA_TEST_POSTGRES_ADMIN_URL to a loopback disposable cluster.')
  }
  const name = `aonida_test_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = new Pool({ connectionString: playgroundAdminUrl, max: 1 })
  try {
    await admin.query(`CREATE DATABASE "${name}"`)
    const url = new URL(name, playgroundAdminUrl).href
    const pool = new Pool({ connectionString: url, max: 1 })
    const sql = createTestSQL(pool, () => pool.end())
    try { return await run(url, sql) }
    finally {
      await sql.close()
      // Let PostgreSQL drain closing clients. A leaked session should fail teardown explicitly.
      await admin.query(`DROP DATABASE "${name}"`)
    }
  } finally { await admin.end() }
}

interface JournalEntry { idx: number; version: string; when: number; tag: string; breakpoints: boolean }

/** A copy of the migration folder that can be truncated or extended without touching the real one. */
export async function migrationFolder(prefix?: number, withOrm = false, through?: string): Promise<{ folder: string; entries: JournalEntry[]; dispose(): Promise<void> }> {
  const folder = await mkdtemp(join(tmpdir(), 'aonida-migrations-'))
  await cp(playgroundMigrations, folder, { recursive: true })
  const nodeModules = join(folder, 'node_modules')
  await mkdir(nodeModules)
  await symlink(resolve(aonidaRepositoryRoot, 'packages/aonida/node_modules/@mikro-orm'), join(nodeModules, '@mikro-orm'), 'dir')
  if (withOrm) {
    // Historical transition fixtures must not pick up a later generated Playground cutover.
    if (through) {
      const orm = join(folder, 'orm')
      const files = await readdir(orm)
      if (!files.includes(through + '.ts')) throw new Error('Missing fixture migration ' + through)
      for (const file of files) {
        if (file.endsWith('.ts') && file.slice(0, -3) > through) await rm(join(orm, file))
      }
    }
    // Public migration entrypoints are imported from the copied temporary folder;
    // reproduce the workspace package resolution a real consumer migration receives.
    const packages = join(nodeModules, '@aonida')
    await mkdir(packages)
    await symlink(resolve(aonidaRepositoryRoot, 'packages/aonida'), join(nodeModules, 'aonida'), 'dir')
    await symlink(resolve(aonidaRepositoryRoot, 'packages/aonida'), join(packages, 'runtime'), 'dir')
  }
  // The frozen history alone; tests add application migrations explicitly.
  if (!withOrm) await rm(join(folder, 'orm'), { recursive: true, force: true })
  const journalPath = join(folder, 'meta/_journal.json')
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: JournalEntry[] }
  if (prefix !== undefined) { journal.entries = journal.entries.slice(0, prefix); await writeFile(journalPath, JSON.stringify(journal)) }
  return { folder, entries: journal.entries, dispose: () => rm(folder, { recursive: true, force: true }) }
}

/** Reproduces what the previous migrator left behind: the SQL applied in one transaction plus its ledger rows. */
export async function applyLegacy(sql: TestSQL, folder: string, entries: readonly JournalEntry[]): Promise<void> {
  await sql.begin(async tx => {
    await tx.unsafe('CREATE SCHEMA IF NOT EXISTS "drizzle"')
    await tx.unsafe('CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)')
    for (const entry of entries) {
      const text = await readFile(join(folder, `${entry.tag}.sql`), 'utf8')
      for (const statement of text.split('--> statement-breakpoint')) if (statement.trim()) await tx.unsafe(statement)
      await tx.unsafe('INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)', [createHash('sha256').update(text).digest('hex'), entry.when])
    }
  })
}

/** An authoritative description of the physical schema taken from the PostgreSQL catalogs, excluding migration bookkeeping. */
export async function fingerprint(sql: TestSQL): Promise<Record<string, string[]>> {
  const ignore = `n.nspname NOT IN ('pg_catalog', 'information_schema', 'drizzle', 'pg_toast') AND c.relname NOT IN ('mikro_orm_migrations', 'mikro_orm_migrations_id_seq')`
  const lines = async (query: string) => (await sql.unsafe(query) as { line: string }[]).map(row => row.line).sort()
  return {
    columns: await lines(`SELECT n.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') AS line
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p') AND ${ignore}`),
    constraints: await lines(`SELECT n.nspname || '.' || c.relname || '.' || con.conname || ' ' || pg_get_constraintdef(con.oid) AS line
      FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${ignore}`),
    indexes: await lines(`SELECT pg_get_indexdef(i.indexrelid) AS line FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${ignore}`),
    functions: await lines(`SELECT pg_get_functiondef(p.oid) AS line FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prokind = 'f'
      AND NOT EXISTS (SELECT 1 FROM pg_depend dep WHERE dep.objid = p.oid AND dep.deptype = 'e')`),
    triggers: await lines(`SELECT pg_get_triggerdef(t.oid) AS line FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND ${ignore}`),
    extensions: await lines(`SELECT extname AS line FROM pg_extension`),
    sequences: await lines(`SELECT n.nspname || '.' || c.relname AS line FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'S' AND ${ignore}`),
  }
}

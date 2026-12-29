import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { createReadStream } from 'node:fs'
import { cp, lstat, mkdtemp, open, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { Pool } from 'pg'

const databaseName = /^aonida_test_[a-f0-9]{32}$/
const loopbacks = new Set(['localhost', '127.0.0.1', '[::1]'])
const maxEntries = 100_000
const maxBytes = 20 * 1024 ** 3

function parseDatabaseUrl(value, admin = false) {
  let url
  try { url = new URL(value) } catch { throw new Error('Recovery drill requires a valid local PostgreSQL URL.') }
  const allowedPath = admin ? ['/postgres', '/template1'].includes(url.pathname) : databaseName.test(url.pathname.slice(1))
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !loopbacks.has(url.hostname) || !url.port || !allowedPath || url.search || url.hash) {
    throw new Error(admin
      ? 'Recovery admin URL must target local postgres or template1 without query options.'
      : 'Recovery source must be a uniquely named local aonida_test database without query options.')
  }
  return url
}

function connectionArgs(url) {
  return ['--host', url.hostname.replace(/^\[|\]$/g, ''), '--port', url.port || '5432', '--username', decodeURIComponent(url.username), '--dbname', decodeURIComponent(url.pathname.slice(1))]
}

export function assertRecoveryUrls(adminUrl, sourceUrl) {
  const admin = parseDatabaseUrl(adminUrl, true)
  const source = parseDatabaseUrl(sourceUrl)
  if (admin.hostname !== source.hostname || (admin.port || '5432') !== (source.port || '5432'))
    throw new Error('Recovery admin and source must use the same local cluster.')
  return true
}

export function postgresToolEnvironment(env = process.env, password = '') {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !/^PG/i.test(key)))
  return { ...clean, PGPASSWORD: password, PGSSLMODE: 'disable' }
}

export function runPostgresTool(command, args, { password, env = process.env } = {}) {
  return new Promise((resolveCommand, rejectCommand) => {
    const child = spawn(command, args, {
      env: postgresToolEnvironment(env, password ?? ''),
      stdio: 'ignore',
    })
    child.once('error', rejectCommand)
    child.once('close', (code, signal) => {
      if (code === 0) resolveCommand()
      else rejectCommand(new Error(`${command} failed (${signal ?? code}).`))
    })
  })
}

export async function storageManifest(root) {
  const absolute = resolve(root)
  const rootStat = await lstat(absolute)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Storage snapshot root must be a real directory.')
  const objects = []
  let bytes = 0
  async function visit(directory) {
    const children = await readdir(directory, { withFileTypes: true })
    children.sort((a, b) => a.name.localeCompare(b.name))
    for (const child of children) {
      const path = join(directory, child.name)
      const info = await lstat(path)
      if (info.isSymbolicLink()) throw new Error(`Storage snapshot contains a symbolic link: ${relative(absolute, path)}`)
      if (info.isDirectory()) {
        await visit(path)
        continue
      }
      if (!info.isFile()) throw new Error(`Storage snapshot contains a non-file object: ${relative(absolute, path)}`)
      if (objects.length >= maxEntries || bytes + info.size > maxBytes) throw new Error('Storage snapshot exceeds the recovery drill bounds.')
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const opened = await handle.stat()
        if (!opened.isFile() || opened.ino !== info.ino) throw new Error('Storage object changed during manifest collection.')
        const hash = createHash('sha256')
        let objectBytes = 0
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          objectBytes += chunk.byteLength
          if (bytes + objectBytes > maxBytes) throw new Error('Storage snapshot exceeds the recovery drill bounds.')
          hash.update(chunk)
        }
        const final = await handle.stat()
        if (final.ino !== opened.ino || final.size !== opened.size || final.mtimeMs !== opened.mtimeMs || objectBytes !== opened.size)
          throw new Error('Storage object changed during manifest collection.')
        bytes += objectBytes
        objects.push({ path: relative(absolute, path).split(sep).join('/'), bytes: objectBytes, sha256: hash.digest('hex') })
      } finally { await handle.close() }
    }
  }
  await visit(absolute)
  return { entries: objects, bytes, sha256: createHash('sha256').update(JSON.stringify(objects)).digest('hex') }
}

export function assertStorageManifest(expected, actual) {
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('Storage inventory or object digest differs from the recovery point.')
}

export function assertRecoveryPoint({ expectedSchema, actualSchema, expectedMigrations, actualMigrations, expectedStorage, actualStorage }) {
  if (!expectedSchema || expectedSchema !== actualSchema) throw new Error('Restored schema differs from the recovery point.')
  const sort = values => [...values].sort((a, b) => a.localeCompare(b))
  if (JSON.stringify(sort(expectedMigrations)) !== JSON.stringify(sort(actualMigrations))) throw new Error('Restored migration history differs from the recovery point.')
  assertStorageManifest(expectedStorage, actualStorage)
  return true
}

export async function withPairedRestore({ adminUrl, sourceUrl, storageDirectory, run, temporaryDirectory = tmpdir(), command = runPostgresTool }) {
  if (typeof run !== 'function') throw new TypeError('Recovery drill requires a verification callback.')
  const admin = parseDatabaseUrl(adminUrl, true)
  const source = parseDatabaseUrl(sourceUrl)
  assertRecoveryUrls(adminUrl, sourceUrl)
  const storage = resolve(storageDirectory)
  const before = await storageManifest(storage)
  const database = `aonida_test_${randomUUID().replaceAll('-', '')}`
  const base = await mkdtemp(join(temporaryDirectory, 'aonida-recovery-'))
  const archive = join(base, 'database.dump')
  const objectTarget = join(base, 'objects')
  const pool = new Pool({
    host: admin.hostname.replace(/^\[|\]$/g, ''),
    port: Number(admin.port),
    user: decodeURIComponent(admin.username),
    password: decodeURIComponent(admin.password),
    database: admin.pathname.slice(1),
    ssl: false,
    max: 1,
  })
  let created = false
  try {
    await pool.query(`CREATE DATABASE "${database}"`)
    created = true
    const snapshotStarted = performance.now()
    await command('pg_dump', [...connectionArgs(source), '--format=custom', '--no-owner', '--no-acl', '--file', archive], { password: decodeURIComponent(source.password) })
    const unchanged = await storageManifest(storage)
    if (JSON.stringify(before) !== JSON.stringify(unchanged)) throw new Error('Storage changed during the paired snapshot. Keep writers fenced and retry.')
    await cp(storage, objectTarget, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
    const restored = await storageManifest(objectTarget)
    assertStorageManifest(before, restored)
    const snapshotCompletedAt = performance.now()
    const snapshotElapsedMs = Math.round(snapshotCompletedAt - snapshotStarted)
    const restoreStarted = performance.now()
    await command('pg_restore', [...connectionArgs(new URL(database, admin)), '--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', archive], { password: decodeURIComponent(admin.password) })
    const restoreElapsedMs = Math.round(performance.now() - restoreStarted)
    const dumpHash = createHash('sha256')
    for await (const chunk of createReadStream(archive)) dumpHash.update(chunk)
    return await run({
      databaseUrl: new URL(database, admin).href,
      databaseName: database,
      storageDirectory: objectTarget,
      manifest: before,
      snapshotId: dumpHash.update(before.sha256).digest('hex'),
      snapshotCompletedAt,
      snapshotElapsedMs,
      restoreElapsedMs,
    })
  } finally {
    try {
      if (created) await pool.query(`DROP DATABASE "${database}"`)
    } finally {
      await pool.end()
      await rm(base, { recursive: true, force: true })
    }
  }
}

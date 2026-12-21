import { randomBytes, randomUUID } from 'node:crypto'
import { linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { OperationError } from '../../errors.js'
import { encodedLimit, binaryStore, storedValue, type Stored } from './codec.js'
import { cacheSettings, type CacheOptions, type CacheProvider, type CacheStore } from './coordinator.js'

type Options = CacheOptions & { path?: string; compression?: boolean } &
  ({ namespace: string; secret: string } | { namespace?: never; secret?: never })

const table = 'CREATE TABLE entries (namespace TEXT, key TEXT, payload BLOB NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(namespace,key)) STRICT, WITHOUT ROWID'
const index = 'CREATE INDEX expiry ON entries(expires)'
const owner = 0x414f4e43
const roots = new WeakMap<CacheProvider, Options>()

export function atCacheRoot(provider: CacheProvider, root: string) {
  const options = roots.get(provider)
  return options ? configure(options, root) : provider
}

function privateFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && (!info.isFile() || (process.platform !== 'win32' &&
    (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)))) throw Error('Unsafe cache file')
  return info
}

// Publish a completely initialized file without replacing a concurrent winner.
function install(path: string, value: string, initialize?: (temporary: string) => void) {
  const folder = dirname(path)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const info = lstatSync(folder)
  if (!info.isDirectory() || (process.platform !== 'win32' &&
    (info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0))) throw Error('Unsafe cache directory')
  if (privateFile(path)) return
  const temporary = path + '.' + randomUUID()
  writeFileSync(temporary, value, { flag: 'wx', mode: 0o600 })
  try {
    initialize?.(temporary)
    try { linkSync(temporary, path) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !privateFile(path)) throw error }
  } finally { unlinkSync(temporary) }
}

function localSecret(file: string) {
  const path = file + '.key'
  // Never silently rotate the key of an existing database.
  if (privateFile(file) && !privateFile(path)) throw Error('Missing cache key file')
  const prefix = 'aonida-cache-v1:'
  install(path, prefix + randomBytes(32).toString('hex'))
  if (privateFile(path)?.size !== prefix.length + 64) throw Error('Invalid cache key file')
  const value = readFileSync(path, 'utf8')
  if (!value.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(value.slice(prefix.length))) throw Error('Invalid cache key file')
  return value.slice(prefix.length)
}

function connect(path: string, timeout: number) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  const options = { timeout: Math.min(timeout, 3) }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (privateFile(path + suffix) && !privateFile(path)) throw Error('Orphaned cache files')
  }
  install(path, '', temporary => {
    const db = new DatabaseSync(temporary, options)
    try { db.exec(`PRAGMA page_size=4096; PRAGMA application_id=${owner}; PRAGMA user_version=1; ${table}; ${index}`) }
    finally { db.close() }
  })
  const db = new DatabaseSync(path, options)
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    if (db.prepare('PRAGMA application_id').get()?.application_id !== owner ||
        db.prepare('PRAGMA user_version').get()?.user_version !== 1 ||
        db.prepare('PRAGMA page_size').get()?.page_size !== 4096 ||
        db.prepare('SELECT sql FROM sqlite_schema ORDER BY name LIMIT 3').all().map(row => row.sql).join(';') !== table + ';' + index)
      throw Error('Unrecognized cache database')
    if (db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode !== 'wal' ||
        db.prepare('PRAGMA max_page_count=16384').get()?.max_page_count !== 16384) throw Error('Unsupported cache storage')
    db.exec('PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=4194304')
    return db
  } catch (error) { db.close(); throw error }
}

function storage(db: DatabaseSync, path: string, namespace: string, bytes: number): CacheStore<Stored> {
  const select = db.prepare('SELECT key,payload FROM entries WHERE namespace=? AND key IN (?,?) AND expires>? AND length(payload)<=?')
  const insert = db.prepare(`INSERT INTO entries VALUES (?,?,?,?) ON CONFLICT(namespace,key)
    DO UPDATE SET payload=excluded.payload,expires=excluded.expires WHERE expires<=?`)
  const update = db.prepare('UPDATE entries SET payload=?,expires=? WHERE namespace=? AND key=? AND expires>? AND payload=?')
  const sweep = db.prepare('DELETE FROM entries WHERE (namespace,key) IN (SELECT namespace,key FROM entries WHERE expires<=? ORDER BY expires LIMIT 4)')
  const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)')
  let mutations = 0
  let closed = false
  function read(key: string, journal: string, max: number) {
    const rows = select.all(namespace, key, journal, Date.now(), Math.min(max, bytes))
    const value = (id: string) => {
      const data = rows.find(row => row.key === id)?.payload
      if (data instanceof Uint8Array) return storedValue(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    }
    return [value(key), key === journal ? undefined : value(journal)] as const
  }
  function replace(key: string, expected: Stored | undefined, value: Stored, ttl: number) {
    if (Buffer.byteLength(value) > bytes) return false
    if ((privateFile(path + '-wal')?.size ?? 0) >= 16 * 1024 * 1024) {
      const status = checkpoint.get()
      if (!status || status.busy !== 0) throw Error('Cache checkpoint delayed')
    }
    const now = Date.now()
    // Bound synchronous maintenance even when every expired payload is large.
    if (mutations++ % 4 === 0) sweep.run(now)
    const data = typeof value === 'string' ? Buffer.from(value) : value
    const result = expected === undefined
      ? insert.run(namespace, key, data, now + ttl, now)
      : update.run(data, now + ttl, namespace, key, now, typeof expected === 'string' ? Buffer.from(expected) : expected)
    return result.changes === 1
  }
  return {
    async get(key, max) { return read(key, key, max)[0] },
    async pair(key, journal, max) { return read(key, journal, max) },
    async replace(...args) { return replace(...args) },
    async set(key, value, ttl) { replace(key, read(key, key, bytes)[0], value, ttl) },
    close() { if (!closed) { closed = true; db.close() } },
  }
}

function configure(options: Options, root: string): CacheProvider {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new OperationError('INVALID_CONFIG', 'Supply SQLite cache options as an object.')
  const { path = '.aonida/cache/cache.db', compression, namespace, secret, ...limits } = options
  if (typeof path !== 'string' || !path.trim() || path.includes('\0') || /^(?:file:|:memory:)/i.test(path) ||
      /[\\/]$/.test(path) || (namespace === undefined) !== (secret === undefined))
    throw new OperationError('INVALID_CONFIG', 'Supply a local SQLite file path and either both namespace and secret or neither.')
  const file = resolve(root, path)
  if (/(?:^|[\\/])(?:public|_assets)[\\/]/i.test(file))
    throw new OperationError('INVALID_CONFIG', 'Choose a private SQLite cache path outside public assets.')
  if (file === resolve(root) || file === dirname(file)) throw new OperationError('INVALID_CONFIG', 'Supply a SQLite cache filename.')
  const provider: CacheProvider = {
    ...limits,
    ...(namespace === undefined ? {} : { identity: () => ({ namespace, secret: secret! }) }),
    open: binaryStore(compression, () => {
      const db = connect(file, timeout)
      try { return storage(db, file, namespace ?? 'local', encodedLimit(bytes, true)) }
      catch (error) { db.close(); throw error }
    }, namespace === undefined ? () => localSecret(file) : undefined),
  }
  const { bytes, timeout } = cacheSettings(provider)
  return provider
}

export function sqliteCache(options: Options = {}): CacheProvider {
  const provider = configure(options, process.cwd())
  roots.set(provider, { ...options })
  return provider
}

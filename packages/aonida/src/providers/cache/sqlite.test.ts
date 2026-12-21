import { afterEach, expect, test } from 'vite-plus/test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createCacheCoordinator, type CacheProvider } from './coordinator.js'
import { atCacheRoot, sqliteCache } from './sqlite.js'

const directories: string[] = []
function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'aonida-sqlite-'))
  directories.push(root)
  return root
}
afterEach(() => {
  for (const root of directories.splice(0)) rmSync(root, { force: true, recursive: true })
})
function app(provider: CacheProvider) {
  const c = createCacheCoordinator(provider, {
    namespace: 'test', representation: '1', dependencies: () => ['products'], identity: () => 'products',
  })
  return { c, cache: c.scope('application', () => false) }
}

test('root-relative defaults, restart, binary integrity and opt-out', async () => {
  const root = temporary()
  const path = join(root, '.aonida/cache/cache.db')
  const first = app(atCacheRoot(sqliteCache(), root))
  const value = 'Łódź 星'.repeat(1000)
  try {
    expect(existsSync(path)).toBe(false)
    expect(await first.cache.remember('list', () => value)).toBe(value)
    expect(first.c.stats().compressed).toBe(1)
    expect(await first.c.scope('inventory', () => false).get('list')).toBeUndefined()
    expect(await first.cache.remember('list', { bypass: true }, () => 1)).toBe(1)
    await expect(first.cache.remember('error', () => { throw Error('loader') })).rejects.toThrow('loader')
  } finally { await first.c.close(); await first.c.close() }
  if (process.platform !== 'win32') {
    for (const file of [path, path + '.key']) expect(statSync(file).mode & 0o077).toBe(0)
  }
  const next = app(sqliteCache({ path, compression: false }))
  const db = new DatabaseSync(path)
  try {
    expect(await next.cache.get('list')).toBe(value)
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
    expect(db.prepare('SELECT max(length(payload)) AS size FROM entries').get()?.size).toBeLessThan(1024)
    db.exec("UPDATE entries SET payload=zeroblob(120) WHERE key NOT LIKE '%:versions'")
    expect(await next.cache.get('list')).toBeUndefined()
    expect(next.c.stats().ttlCorrupt).toBe(1)
    expect(await next.cache.set('list', value)).toBe(true)
    expect(db.prepare('SELECT max(length(payload)) AS size FROM entries').get()?.size).toBeGreaterThan(1024)
    expect(await next.cache.set('oversize', 'a'.repeat(262144))).toBe(false)
  } finally { db.close(); await next.c.close() }
})

test('expired slots, independent namespaces and byte-exact conditional writes', async () => {
  const path = join(temporary(), 'db')
  const secret = crypto.randomUUID()
  const open = (namespace = 'app') => sqliteCache({ path, namespace, secret }).open()
  const a = open(), b = open(), other = open('other')
  try {
    expect(await a.replace!('one', undefined, 'ł', 10000)).toBe(true)
    expect(await other.get('one', 20)).toBeUndefined()
    expect(await b.replace!('one', 'l', 'bad', 10000)).toBe(false)
    expect(await b.replace!('one', 'ł', 'new', 10000)).toBe(true)
    expect(await a.replace!('one', 'ł', 'old', 10000)).toBe(false)
    await a.set('two', 'expired', 1)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(await b.get('two', 20)).toBeUndefined()
    expect(await b.replace!('two', undefined, 'later', 10000)).toBe(true)
    expect(await a.replace!('two', 'expired', 'late', 10000)).toBe(false)
    expect(await a.pair!('one', 'two', 20)).toEqual(['new', 'later'])
  } finally { await Promise.all([a.close(), b.close(), other.close()]) }
})

test('a busy writer falls back and backs off without running a loader under a lock', async () => {
  const path = join(temporary(), 'db')
  const { c, cache } = app(sqliteCache({ path }))
  try {
    expect(await cache.set('x', 1)).toBe(true)
    const lock = new DatabaseSync(path)
    try {
      lock.exec('BEGIN IMMEDIATE')
      expect(await cache.get('x')).toBe(1)
      expect(await cache.remember('busy', () => 7)).toBe(7)
      expect(c.stats().providerErrors).toBe(1)
      expect(await cache.remember('x', () => 2)).toBe(2)
      expect(c.stats().providerErrors).toBe(1)
    } finally { lock.exec('ROLLBACK'); lock.close() }
  } finally { await c.close() }
})

test('refuse unknown databases, symlinks, invalid options and broken identity files', async () => {
  const root = temporary()
  for (const path of ['', ':memory:', 'file:db', 'public/cache.db', 'db/', 'a\0b']) expect(() => sqliteCache({ path })).toThrow()
  expect(() => sqliteCache({ compression: 1 as never })).toThrow()
  expect(() => sqliteCache({ namespace: 'x', secret: 'short' })).toThrow()
  const foreign = join(root, 'foreign')
  const db = new DatabaseSync(foreign)
  db.exec('CREATE TABLE unrelated (id INTEGER)')
  db.close()
  chmodSync(foreign, 0o600)
  const before = readFileSync(foreign)
  const damaged = join(root, 'damaged')
  writeFileSync(damaged, 'broken', { mode: 0o600 })
  const paths = [foreign, damaged]
  if (process.platform !== 'win32') {
    const link = join(root, 'link')
    symlinkSync(foreign, link)
    paths.push(link)
  }
  for (const path of paths) {
    const { c, cache } = app(sqliteCache({ path, namespace: 'test', secret: crypto.randomUUID() }))
    try {
      expect(await cache.remember('value', () => 42)).toBe(42)
      expect(c.stats().providerErrors).toBe(1)
    } finally { await c.close() }
  }
  expect(readFileSync(foreign)).toEqual(before)
  expect(readFileSync(damaged, 'utf8')).toBe('broken')
  const path = join(root, 'other')
  writeFileSync(path + '.key', 'unexpected', { mode: 0o600 })
  const { c, cache } = app(sqliteCache({ path }))
  try {
    expect(await cache.set('value', 123)).toBe(false)
    expect(existsSync(path)).toBe(false)
  } finally { await c.close() }
})

test('strict hits after restart validate the current Content dependency vector', async () => {
  const path = join(temporary(), 'db')
  let revision = 1
  const read = (c: ReturnType<typeof app>['c'], data: string) => c.read('plan', true, {
    version: async () => '00000000-0000-4000-8000-000000000001:1,' + revision,
  }, Date.now() + 1000, () => {}, async () => data)
  const first = app(sqliteCache({ path }))
  const value = 'published'.repeat(500)
  try { expect(await read(first.c, value)).toBe(value) } finally { await first.c.close() }
  const next = app(sqliteCache({ path }))
  try {
    expect(await read(next.c, 'unused')).toBe(value)
    revision++
    expect(await read(next.c, 'new')).toBe('new')
    expect(next.c.stats()).toMatchObject({ hits: 1, fills: 1, validations: 3 })
  } finally { await next.c.close() }
})

test('indexed cleanup is bounded and losing a local key does not rotate it implicitly', async () => {
  const path = join(temporary(), 'db')
  const first = app(sqliteCache({ path }))
  try { expect(await first.cache.set('live', 7)).toBe(true) } finally { await first.c.close() }
  const db = new DatabaseSync(path)
  try {
    const seed = db.prepare("INSERT INTO entries VALUES ('local',?,zeroblob(20),0)")
    for (let i = 0; i < 10; i++) seed.run(String(i))
    const second = app(sqliteCache({ path }))
    try {
      expect(await second.cache.set('another', 8)).toBe(true)
      expect(await second.cache.get('live')).toBe(7)
      expect(db.prepare('SELECT count(*) n FROM entries WHERE expires=0').get()?.n).toBe(6)
    } finally { await second.c.close() }
  } finally { db.close() }
  rmSync(path + '.key')
  const third = app(sqliteCache({ path }))
  try {
    expect(await third.cache.remember('live', () => 10)).toBe(10)
    expect(third.c.stats().providerErrors).toBe(1)
    expect(existsSync(path + '.key')).toBe(false)
  } finally { await third.c.close() }
})

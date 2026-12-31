import { test, expect } from 'vite-plus/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertMigrationStatus, cli, databaseDigest, history } from './review.mjs'

test('migration history digests are stable and change when a saved migration changes', async () => {
  const consumer = await mkdtemp(join(tmpdir(), 'aonida-upgrade-history-'))
  try {
    const directory = join(consumer, 'migrations/orm')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, '002_second.ts'), 'export const second = 2\n')
    await writeFile(join(directory, '001_first.ts'), 'export const first = 1\n')
    const first = await history(consumer)
    expect(Object.keys(first)).toEqual(['001_first.ts', '002_second.ts'])
    expect(await history(consumer)).toEqual(first)
    await writeFile(join(directory, '001_first.ts'), 'export const first = 3\n')
    expect(await history(consumer)).not.toEqual(first)
  } finally {
    await rm(consumer, { recursive: true, force: true })
  }
})

test('malformed database URLs never appear in the error or its properties', () => {
  expect.assertions(3)
  try {
    databaseDigest('/tmp/consumer', 'postgres://user:secret@localhost:bad-port/db')
  } catch (error) {
    expect(error.message).toBe('Expected a disposable local PostgreSQL database')
    expect(error).not.toHaveProperty('input')
    expect(error).not.toHaveProperty('cause')
  }
})

test('database digest rejects non-local or non-disposable database URLs before running pg_dump', () => {
  for (const url of [
    'https://127.0.0.1/aonida_test_0123456789abcdef0123456789abcdef',
    'postgres://user:secret@db.example/aonida_test_0123456789abcdef0123456789abcdef',
    'postgres://user:secret@127.0.0.1/aonida',
    'postgres://user:secret@127.0.0.1/aonida_test_0123456789abcdef0123456789abcdef?sslmode=require',
  ]) {
    expect(() => databaseDigest('/tmp/consumer', url)).toThrow(
      'Expected a disposable local PostgreSQL database',
    )
    expect(() => cli('/tmp/consumer', url, [])).toThrow(
      'Expected a disposable local PostgreSQL database',
    )
  }
})

test('migration status checks every owner and rejects pending work unless it is expected', () => {
  const healthy = {
    state: 'up-to-date',
    owners: [
      { owner: 'native:media', state: 'up-to-date', applied: 3, pending: 0 },
      { owner: 'module:catalog', state: 'up-to-date', applied: 1, pending: 0 },
    ],
  }
  expect(assertMigrationStatus(healthy)).toEqual([
    { owner: 'native:media', state: 'up-to-date', applied: 3, pending: 0 },
    { owner: 'module:catalog', state: 'up-to-date', applied: 1, pending: 0 },
  ])
  const pending = {
    state: 'pending',
    owners: [
      { owner: 'native:media', state: 'pending', applied: 3, pending: 1 },
      { owner: 'module:catalog', state: 'up-to-date', applied: 1, pending: 0 },
    ],
  }
  for (const applied of [undefined, null, -1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    const owners = [healthy.owners[0], { ...healthy.owners[1], applied }]
    expect(() => assertMigrationStatus({ ...healthy, owners })).toThrow('Invalid applied migration count')
  }
  const anonymous = { ...healthy.owners[1], owner: ' ' }
  expect(() => assertMigrationStatus({ ...healthy, owners: [...healthy.owners, anonymous] }))
    .toThrow('Missing migration owner')
  expect(() => assertMigrationStatus(pending)).toThrow()
  expect(assertMigrationStatus(pending, true)).toHaveLength(2)
  expect(() =>
    assertMigrationStatus({ ...healthy, owners: [...healthy.owners, healthy.owners[0]] }),
  ).toThrow()
})

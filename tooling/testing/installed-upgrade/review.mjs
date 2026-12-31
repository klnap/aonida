import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { command, digest } from './artifacts.mjs'

export function cli(consumer, databaseUrl, args, expected = 0) {
  disposableDatabase(databaseUrl)
  let output
  try {
    output = command(consumer, 'bun', ['run', 'aonida', ...args], { DATABASE_URL: databaseUrl })
    assert.equal(expected, 0, 'Expected command to reject an unsafe or unresolved change')
  } catch (error) {
    if (!expected || error.status !== expected) throw error
    output = error.stdout
  }
  return args.includes('--json') ? JSON.parse(output) : output
}

export function status(consumer, databaseUrl, pending = false) {
  const result = cli(consumer, databaseUrl, ['migration:status', '--json'])
  return assertMigrationStatus(result, pending)
}

export function assertMigrationStatus(result, pending = false) {
  assert.equal(result.state, pending ? 'pending' : 'up-to-date')
  assert.ok(result.owners?.length)
  const owners = result.owners.map(({ owner, state, applied, pending }) => ({
    owner,
    state,
    applied,
    pending,
  }))
  assert.equal(new Set(owners.map((row) => row.owner)).size, owners.length)
  for (const row of owners) {
    assert.ok(typeof row.owner === 'string' && row.owner.trim(), 'Missing migration owner')
    assert.ok(Number.isSafeInteger(row.applied) && row.applied >= 0, 'Invalid applied migration count')
    const expected = pending && row.owner === 'native:media'
    assert.equal(row.state, expected ? 'pending' : 'up-to-date')
    assert.equal(row.pending ?? 0, expected ? 1 : 0)
  }
  assert.ok(owners.some((row) => row.owner === 'native:media'))
  assert.ok(owners.some((row) => row.owner === 'module:catalog'))
  return owners
}

export async function history(consumer) {
  const directory = join(consumer, 'migrations/orm')
  const files = (await readdir(directory)).filter((name) => name.endsWith('.ts')).sort()
  return Object.fromEntries(
    await Promise.all(
      files.map(async (name) => [name, digest(await readFile(join(directory, name)))]),
    ),
  )
}

// Compare the full schema, journals and stored rows, including data hidden by API projections.
function disposableDatabase(databaseUrl) {
  let url
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new Error('Expected a disposable local PostgreSQL database')
  }
  assert.ok(
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
      !url.search &&
      !url.hash &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      /^\/aonida_test_[a-f0-9]{32}$/.test(url.pathname),
    'Expected a disposable local PostgreSQL database',
  )
  return url
}

export function databaseDigest(consumer, databaseUrl) {
  const url = disposableDatabase(databaseUrl)
  const dump = command(
    consumer,
    'pg_dump',
    [
      '--no-owner',
      '--no-privileges',
      '--no-password',
      '--host',
      url.hostname.replace(/^\[|\]$/g, ''),
      '--port',
      url.port || '5432',
      '--username',
      decodeURIComponent(url.username),
      '--dbname',
      url.pathname.slice(1),
    ],
    { PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: 'disable' },
  )
  return digest(dump.replace(/^\\(?:un)?restrict .*$/gm, ''))
}

export async function stoppedUpgrade(consumer, databaseUrl) {
  const before = databaseDigest(consumer, databaseUrl)
  const refusal = await command(
    consumer,
    'bun',
    [
      '-e',
      `
    import { createApp } from 'aonida'
    import config from './app.config.ts'
    try {
      const app = await createApp(config, { production: false })
      await app.close()
      process.exit(1)
    } catch (error) {
      if (error.code !== 'DATABASE_MIGRATION_ERROR') throw error
      console.log(error.code)
    }
  `,
    ],
    { DATABASE_URL: databaseUrl },
  )
  assert.match(refusal, /DATABASE_MIGRATION_ERROR/)
  assert.equal(databaseDigest(consumer, databaseUrl), before)
}

export async function refuseUnsafeChange(consumer, databaseUrl) {
  const before = databaseDigest(consumer, databaseUrl)
  const original = await readFile(join(consumer, 'app.config.ts'), 'utf8')
  const proposed = original.replace(
    /upgradeNote:\s*text\(\{\s*required:\s*false\s*\}\)/,
    'upgradeNote: text({ required: true })',
  )
  assert.notEqual(proposed, original)
  const prior = cli(consumer, databaseUrl, ['migration:review', '--json'], 2)
  await writeFile(join(consumer, 'prior.json'), JSON.stringify(prior))
  try {
    await writeFile(join(consumer, 'app.config.ts'), proposed)
    const result = cli(
      consumer,
      databaseUrl,
      ['migration:review', 'prior.json', '--database', '--json'],
      1,
    )
    assert.equal(result.status, 'blocked')
    const change = result.changes.find(
      (entry) => entry.model === 'article' && entry.path === 'upgradeNote',
    )
    assert.ok(change.measurement.missingRecords > 0)
    assert.match(change.action, /backfill/i)
    assert.equal(databaseDigest(consumer, databaseUrl), before)
    return {
      status: result.status,
      action: change.action,
      missing: change.measurement.missingRecords,
    }
  } finally {
    await writeFile(join(consumer, 'app.config.ts'), original)
  }
}

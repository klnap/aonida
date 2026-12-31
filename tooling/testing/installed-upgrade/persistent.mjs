import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { command, digest } from './artifacts.mjs'
import { prepareConsumer, replaceFramework } from './consumer.mjs'
import { cli, databaseDigest, history, status, stoppedUpgrade } from './review.mjs'

function products(consumer, databaseUrl, seed = '') {
  const output = command(
    consumer,
    'bun',
    [
      '-e',
      `
    import { createApp } from 'aonida'
    import config from './app.config.ts'
    const sql = new Bun.SQL(process.env.DATABASE_URL)
    try {
      if (process.env.SEED_ID) {
        await sql\`INSERT INTO public.product (id, title) VALUES (\${process.env.SEED_ID}, 'Original product')\`
      }
      const app = await createApp(config, { production: false })
      try {
        if (!app.modules.has('catalog')) throw new Error('Installed catalog module was not registered.')
        const stored = await sql\`SELECT id, title, version FROM public.product\`
        console.log(JSON.stringify(stored))
      } finally {
        await app.close()
      }
    } finally {
      await sql.close()
    }
  `,
    ],
    { DATABASE_URL: databaseUrl, SEED_ID: seed },
  )
  return JSON.parse(output)
}

// The caller owns the disposable cluster, including both databases, and the fresh artifact directory.
export async function rehearseCatalog(directory, previous, candidate, source) {
  const installation = await prepareConsumer(directory, previous, source)
  const { consumer } = installation
  const initial = cli(consumer, source, ['migration:status', '--json'])
  assert.equal(initial.state, 'pending')
  assert.ok(initial.owners.every((owner) => owner.applied === 0))
  cli(consumer, source, ['migrate'])
  const baseline = await history(consumer)
  cli(consumer, source, ['migration:create', 'upgrade_fixture'])
  const files = Object.keys(await history(consumer)).filter((name) => !(name in baseline))
  assert.equal(files.length, 1)
  const migration = await readFile(join(consumer, 'migrations/orm', files[0]), 'utf8')
  // Only the generated class timestamp varies in the reviewed Article and Asset baseline.
  assert.equal(
    digest(migration.replace(/export class Migration\d{14}_/, 'export class Migration_')),
    '91837cd8c09a269ae4469636d57151246b81199f1988dbd6608223181abfad45',
  )
  cli(consumer, source, ['migrate'])
  const owners = status(consumer, source)
  const original = [{ id: randomUUID(), title: 'Original product', version: 1 }]
  assert.deepEqual(products(consumer, source, original[0].id), original)
  const snapshot = databaseDigest(consumer, source)
  const url = new URL(source)
  const database = 'aonida_test_' + randomUUID().replaceAll('-', '')
  command(
    consumer,
    'createdb',
    [
      '--no-password',
      '--host',
      url.hostname.replace(/^\[|\]$/g, ''),
      '--port',
      url.port || '5432',
      '--username',
      decodeURIComponent(url.username),
      '--template',
      url.pathname.slice(1),
      database,
    ],
    { PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: 'disable' },
  )
  url.pathname = database
  const copy = url.href
  assert.equal(databaseDigest(consumer, copy), snapshot)
  const upgraded = await replaceFramework(installation, candidate, copy)
  const pending = status(consumer, copy, true)
  assert.deepEqual(
    pending,
    owners.map((row) =>
      row.owner === 'native:media' ? { ...row, state: 'pending', pending: 1 } : row,
    ),
  )
  await stoppedUpgrade(consumer, copy)
  // Pin the reviewed owner manifest, including the SQL and ordered media history.
  const manifest = await readFile(
    join(consumer, 'node_modules/aonida/dist/packages/aonida/src/database/postgres/native-owners.js'),
    'utf8',
  )
  assert.match(manifest, /const sourceMigration = 'Native0002_media'/)
  assert.equal(
    digest(manifest),
    'd6ee9196b043f1886c2b2adb1df3b22ed2513ac2b70e69a092b4ea291503082d',
    'Review the installed Native0002_media manifest before applying migrations',
  )
  cli(consumer, copy, ['migrate'])
  const expected = owners.map((row) =>
    row.owner === 'native:media' ? { ...row, applied: row.applied + 1 } : row,
  )
  const applied = await history(consumer)
  const after = databaseDigest(consumer, copy)
  for (let pass = 0; pass < 2; pass++) {
    assert.deepEqual(status(consumer, copy), expected)
    cli(consumer, copy, ['migration:create', 'check_upgrade'])
    assert.deepEqual(await history(consumer), applied)
    assert.deepEqual(products(consumer, copy), original)
    assert.equal(databaseDigest(consumer, copy), after)
  }
  assert.equal(databaseDigest(consumer, source), snapshot)
  return { installed: installation.installed, upgraded, original, owners, pending, expected }
}

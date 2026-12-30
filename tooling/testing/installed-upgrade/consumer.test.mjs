import { expect, test } from 'vite-plus/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { candidate, pack, previous } from './artifacts.mjs'
import { prepareConsumer, replaceFramework } from './consumer.mjs'
import { cli } from './review.mjs'

test('the external catalog carries its public entry point and owned migration together', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-upgrade-catalog-'))
  try {
    const catalog = await pack(fileURLToPath(new URL('./catalog/', import.meta.url)), join(directory, 'catalog.tgz'))
    expect(catalog.name).toBe('@fixture/catalog')
    expect(catalog.files).toEqual([
      'index.js',
      'migrations/orm/Migration20261221000000_initial.js',
      'migrations/orm/Migration20261230051252_products.js',
      'package.json',
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a same-version upgrade replaces the framework but keeps the catalog and applied files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-upgrade-consumer-'))
  const url = 'postgres://127.0.0.1:1/aonida_test_' + crypto.randomUUID().replaceAll('-', '')
  async function fixture(revision) {
    const root = join(directory, revision)
    await mkdir(join(root, 'migrations/orm'), { recursive: true })
    await writeFile(join(root, 'migrations/orm/initial.ts'), 'export {}')
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'aonida', version: '0.1.0', bin: { aonida: 'cli.js' },
    }))
    await writeFile(join(root, 'cli.js'), `#!/usr/bin/env node
if (process.argv[2] !== 'config:validate') process.exit(1)
console.log(JSON.stringify({ revision: '${revision}' }))
`, { mode: 0o755 })
    return { revision, packages: [await pack(root, join(directory, revision + '.tgz'))] }
  }
  try {
    const a = await fixture(previous)
    const b = await fixture(candidate)
    // Keep the catalog peer local; this test exercises installation, not schema validation.
    const peer = join(directory, 'peer')
    await mkdir(peer)
    await writeFile(join(peer, 'package.json'), JSON.stringify({ name: 'zod', version: '4.6.6' }))
    await writeFile(join(peer, 'index.js'), 'export {}')
    const zod = await pack(peer, join(directory, 'peer.tgz'))
    a.packages.push(zod)
    b.packages.push(zod)
    const prepared = await prepareConsumer(directory, a, url)
    const originalLock = await readFile(join(prepared.consumer, 'bun.lock'))
    const revision = () => cli(prepared.consumer, url, ['config:validate', '--json']).revision
    expect(revision()).toBe(previous)
    await expect(replaceFramework(prepared, { ...a, revision: candidate }, url)).rejects.toThrow('different framework contents')
    const upgraded = await replaceFramework(prepared, b, url)
    expect(revision()).toBe(candidate)
    expect(await readFile(prepared.originalLock)).toEqual(originalLock)
    expect(upgraded.installed.at(-1)).toEqual(prepared.installed.installed.at(-1))
    expect(await readFile(join(prepared.consumer, 'node_modules/aonida/cli.js'), 'utf8')).toContain(candidate)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

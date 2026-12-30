import assert from 'node:assert/strict'
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { candidate, digest, install, pack, previous } from './artifacts.mjs'
import { cli, history } from './review.mjs'

export async function prepareConsumer(directory, artifacts, databaseUrl) {
  assert.equal(artifacts.revision, previous)
  const consumer = join(directory, 'consumer')
  await mkdir(consumer)
  const catalog = await pack(fileURLToPath(new URL('./catalog/', import.meta.url)), join(directory, 'catalog.tgz'))
  await writeFile(join(consumer, 'package.json'), JSON.stringify({
    private: true, type: 'module', dependencies: { zod: '^4.6.6' },
  }))
  await copyFile(new URL('./app.config.ts.txt', import.meta.url), join(consumer, 'app.config.ts'))
  await cp(join(directory, previous, 'migrations'), join(consumer, 'migrations'), { recursive: true })
  const installed = await install(consumer, artifacts, catalog)
  cli(consumer, databaseUrl, ['config:validate', '--json'])
  const originalLock = join(directory, 'previous.bun.lock')
  await copyFile(join(consumer, 'bun.lock'), originalLock)
  return { consumer, catalog, installed, originalLock }
}

export async function replaceFramework({ consumer, catalog, installed }, artifacts, databaseUrl) {
  assert.equal(installed.revision, previous)
  assert.equal(artifacts.revision, candidate)
  const configuration = async () => digest(await readFile(join(consumer, 'app.config.ts')))
  const before = await configuration()
  const migrations = await history(consumer)
  const original = installed.installed.find(item => item.name === 'aonida')
  const replacement = artifacts.packages.find(item => item.name === 'aonida')
  assert.ok(original && replacement && original.contentDigest !== replacement.contentDigest,
    'Expected different framework contents for the upgrade')
  const upgraded = await install(consumer, artifacts, catalog)
  cli(consumer, databaseUrl, ['config:validate', '--json'])
  assert.deepEqual(upgraded.installed.at(-1), installed.installed.at(-1))
  assert.equal(await configuration(), before)
  assert.deepEqual(await history(consumer), migrations)
  return upgraded
}

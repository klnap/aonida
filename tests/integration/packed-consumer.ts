import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from 'vite-plus/test'
import { aonidaRepositoryRoot } from '../../tooling/testing/postgres/support.js'

export async function installPackedConsumer(temp: string): Promise<void> {
  const archive = join(temp, 'aonida.tgz')
  const workspace = join(aonidaRepositoryRoot, 'packages/aonida')
  execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', archive], {
    cwd: workspace, stdio: 'pipe', timeout: 30_000,
  })
  await writeFile(join(temp, 'package.json'), JSON.stringify({
    name: 'installed-test-consumer', private: true, type: 'module',
    dependencies: { aonida: 'file:./aonida.tgz' },
  }))
  execFileSync('bun', ['install', '--ignore-scripts', '--no-progress'], {
    cwd: temp, stdio: 'pipe', timeout: 90_000, env: { PATH: process.env.PATH, HOME: temp },
  })
  const installed = JSON.parse(await readFile(join(temp, 'node_modules/aonida/package.json'), 'utf8'))
  const source = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'))
  expect(installed.name).toBe('aonida')
  expect(installed.version).toBe(source.version)
}

import { spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const args = process.argv.slice(2)
const nx = join(root, 'node_modules/nx/dist/bin/nx.js')

// All framework writers share one output tree. Keep the lock outside Nx's resettable cache.
function build() {
  const lock = join(root, 'node_modules/.aonida-build')
  const linux = process.platform === 'linux'
  const fd = linux ? openSync(root, 'r') : undefined
  if (linux) {
    const acquired = spawnSync('flock', ['-xn', '3'], {
      stdio: ['ignore', 'ignore', 'inherit', fd],
    })
    if (acquired.error) throw acquired.error
    if (acquired.status !== 0)
      throw Error('A build already owns this checkout. Use another worktree.')
  } else mkdirSync(lock)
  try {
    const result = spawnSync(process.execPath, [nx, ...args], { cwd: root, stdio: 'inherit' })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    if (linux) closeSync(fd)
    else rmdirSync(lock)
  }
}

build()

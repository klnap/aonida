import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { tokenHash } from './github-claim.mjs'

// Bind local evidence to the persistent worker, never its short-lived command shell.
function worker() {
  let pid = process.ppid
  while (pid > 1) {
    const [parent, name] = execFileSync('ps', ['-p', String(pid), '-o', 'ppid=,comm='], {
      encoding: 'utf8',
    })
      .trim()
      .split(/\s+/)
    if (['codex', 'claude', 'opencode'].includes(name)) return pid
    pid = Number(parent)
  }
  return null
}

export function localOwner(cwd, key, hash, action, pid = worker()) {
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd,
    encoding: 'utf8',
  }).trim()
  const directory = join(common, 'aonida-tickets')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  function safe(path, dir = false) {
    const stat = lstatSync(path)
    if (
      !(dir ? stat.isDirectory() : stat.isFile()) ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid() ||
      (!dir && stat.size > 512)
    )
      throw Error('Unsafe local reservation file')
  }
  safe(directory, true)
  if (hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid owner hash')
    const candidates = lstatSync(join(directory, hash), { throwIfNoEntry: false })
      ? [hash]
      : action === 'handoff'
        ? readdirSync(directory).filter((name) => /^[a-f0-9]{32}$/.test(name))
        : []
    for (const name of candidates) {
      const path = join(directory, name)
      safe(path)
      const saved = JSON.parse(readFileSync(path, 'utf8'))
      if (saved.key !== key || tokenHash(key, saved.token) !== hash) continue
      if (saved.host === hostname() && Number.isSafeInteger(saved.pid) && saved.pid > 1) {
        try {
          process.kill(saved.pid, 0)
          if (action === 'release' && saved.pid === pid) return saved.token
          throw Error('Another worker holds this issue')
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      } else if (
        action !== 'handoff' &&
        !(action === 'release' && saved.host === hostname() && saved.pid === null)
      ) {
        throw Error('Confirm the previous worker stopped before handoff')
      }
      return saved.token
    }
    throw Error('No matching local ownership evidence')
  }
  const token = randomBytes(32).toString('hex')
  writeFileSync(
    join(directory, tokenHash(key, token)),
    JSON.stringify({ key, token, host: hostname(), pid }),
    { flag: 'wx', mode: 0o600 },
  )
  return token
}

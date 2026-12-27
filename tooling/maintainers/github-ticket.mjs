import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Each invocation that starts work receives a distinct local handle. Never
// silently adopt another session's file, even under the same OS account.
export function ticket(cwd, key, handle) {
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd,
    encoding: 'utf8',
  }).trim()
  const directory = join(common, 'aonida-tickets')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const safe = (path, dir = false) => {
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
  if (handle === undefined) {
    handle = randomBytes(16).toString('hex')
    const token = randomBytes(32).toString('hex')
    writeFileSync(join(directory, handle), JSON.stringify({ key, token }), {
      flag: 'wx',
      mode: 0o600,
    })
    console.error('Private local ticket for ' + key + ' (retain for recovery): ' + handle)
    return token
  }
  if (!/^[a-f0-9]{32}$/.test(handle)) throw Error('Expected the original local ticket handle')
  const path = join(directory, handle)
  safe(path)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  if (saved.key !== key || !/^[a-f0-9]{64}$/.test(saved.token))
    throw Error('Incorrect reservation ticket')
  return saved.token
}

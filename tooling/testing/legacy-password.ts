import { randomBytes, scryptSync } from 'node:crypto'

/** Historical account format for disposable migration fixtures only. */
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password.normalize('NFKC'), salt, 64, { N: 16384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 })
  return salt + ':' + hash.toString('hex')
}

import { expect, test } from 'vite-plus/test'
import { exchange, issue, readSession } from './protocol.js'

const secret = 'a'.repeat(32)
const current = 'b'.repeat(32)
const scope = { iss: 'https://cms.example', aud: 'https://web.example' }
const input = { ...scope, model: 'article', documentId: '42', locale: 'pl', params: { slug: 'first' }, perspective: 'draft', mode: 'live' } as const
const allow = async () => true

test('reject invalid tokens before consumption and consume a live token once', async () => {
  const { token } = issue(secret, input, 100, 86400)
  const used = new Set<string>()
  const consume = async ({ jti }: { jti: string }) => {
    if (used.has(jti)) return false
    used.add(jti)
    return true
  }
  for (const invalid of [token + 'a', token.slice(1), '', token + '.']) {
    expect(await exchange(invalid, [secret], scope, 100, consume)).toBeNull()
  }
  for (const now of [99, 160]) expect(await exchange(token, [secret], scope, now, consume)).toBeNull()
  for (const mismatch of [{ ...scope, iss: scope.aud }, { ...scope, aud: scope.iss }]) {
    expect(await exchange(token, [secret], mismatch, 100, consume)).toBeNull()
  }
  expect(used.size).toBe(0)
  const result = await exchange(token, [current, secret], scope, 100, consume)
  expect(await exchange(token, [secret], scope, 100, consume)).toBeNull()
  const cookie = result?.cookie ?? ''
  expect(await readSession(cookie, [current], scope, 101, allow)).toMatchObject({ documentId: '42', writeTarget: 'draft', exp: 3700 })
  expect(await readSession(cookie, [secret], scope, 101, allow)).toBeNull()
  expect(await readSession(cookie, [current], scope, 3700, allow)).toBeNull()
  expect(await readSession(cookie, [current], scope, 101, async () => false)).toBeNull()
})

test('share retains expiry, checks revocation and cannot write', async () => {
  const { token } = issue(secret, { ...input, mode: 'share' }, 100, 86400)
  const cookie = (await exchange(token, [secret], scope, 200, allow))?.cookie ?? ''
  expect(await readSession(cookie, [current, secret], scope, 300, allow)).toMatchObject({ exp: 86500, writeTarget: null })
  expect(await readSession(cookie, [secret], scope, 300, async () => false)).toBeNull()
  expect(await exchange(token, [secret], scope, 300, async () => false)).toBeNull()
})

test('published redirect has no cookie and time simulation has no write target', async () => {
  const published = issue(secret, { ...input, mode: 'published' }, 100, 1)
  expect((await exchange(published.token, [secret], scope, 100, allow))?.cookie).toBeNull()
  const simulation = issue(secret, { ...input, perspective: { at: '2027-01-01T00:00:00Z' } }, 100, 1)
  const cookie = (await exchange(simulation.token, [secret], scope, 100, allow))?.cookie ?? ''
  expect((await readSession(cookie, [secret], scope, 101, allow))?.writeTarget).toBeNull()
})

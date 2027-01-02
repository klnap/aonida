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

test('issuer serializes concurrent exchanges, rejects revoked sessions and limits issuance', async () => {
  const { PresentationLedger } = await import('./ledger.js')
  let now = 100
  const ledger = new PresentationLedger(() => now)
  const { claims } = issue(secret, input, now, 24)
  let permitted = true
  ledger.record(claims, 'editor', {}, async () => permitted)
  expect(await Promise.all([ledger.consume(claims.jti), ledger.consume(claims.jti)])).toEqual([true, false])
  now += 61
  expect(await ledger.active(claims.jti)).toBe(true)
  permitted = false
  expect(await ledger.active(claims.jti)).toBe(false)
  const share = issue(secret, { ...input, mode: 'share' }, now, 24).claims
  ledger.record(share, 'editor', { limit: 1, password: 'pass' }, allow)
  expect(await ledger.consume(share.jti, 'wrong')).toBe(false)
  expect(await ledger.consume(share.jti, 'pass')).toBe(true)
  expect(await ledger.consume(share.jti, 'pass')).toBe(false)
  expect(ledger.list('editor')).toMatchObject([{ uses: 1 }])
  expect(ledger.revoke(share.jti, 'other')).toBe(false)
  expect(ledger.revoke(share.jti, 'editor')).toBe(true)
  expect(await ledger.active(share.jti)).toBe(false)
  for (let i = 0; i < 30; i++) expect(ledger.allow('editor')).toBe(true)
  expect(ledger.allow('editor')).toBe(false)
  now += 60
  expect(ledger.allow('editor')).toBe(true)
})

test('reads fixed NDM1 and NDS2 wire vectors across versions', async () => {
  const token = 'NDM1.eyJtb2RlIjoibGl2ZSIsIm1vZGVsIjoiYXJ0aWNsZSIsImRvY3VtZW50SWQiOiI0MiIsImxvY2FsZSI6InBsIiwicGVyc3BlY3RpdmUiOiJkcmFmdCIsImlzcyI6Imh0dHBzOi8vY21zLmV4YW1wbGUiLCJhdWQiOiJodHRwczovL3dlYi5leGFtcGxlIiwianRpIjoiMjQxYzNkNTctYjFkMS00MjZhLThiYWEtZmEwNTZjNWJmNDg5IiwiZXhwIjoxNjAsInYiOjEsImlhdCI6MTAwLCJwYXJhbXMiOnsic2x1ZyI6ImZpcnN0In19.sFhy9ba-BpjzRB1YrMoKm8qnKekitQwXlWV35Hc5Hnw'
  const cookie = 'NDS2.YYnHZazfUQfOveBuXUU3WphY6elUzMbvNzG9S9vIQi5qYvdLidMy3dhsudW0GBmZmdEXQwAiZ541Rmo-c4R01LMprpEVPReJ_a-yrPbipNvga784Kw80_lDISj25wctHNg6pbgmJv9PyFxHO0tnjcA5xjLjfiHvpw15943uBncxKW7lU-ToU2ygqIbHqxhb8vselhnw_Iy_-lWi25ZOZNDsykXNKNrG4w97zpA7IdNGOjdtbWdbOcEp1_o_atZRcMSXFYXThUGz2VAlhH8gWFDxUzg3zPBd2zF7_LOONBB4N8zcAWUCdNtiV84UKLFl3RkUS3E_9gJQ8.SZQd_Ee-ZaR-Z2m1m5-iPahNeTRLvJD2-_jF-I4raO4'
  expect((await exchange(token, [secret], scope, 100, allow))?.claims).toMatchObject(input)
  expect(await readSession(cookie, [secret], scope, 101, allow)).toMatchObject({ model: 'article', locale: 'pl', documentId: '42', exp: 3700 })
  expect(await readSession(cookie.slice(0, -4) + 'AAAA', [secret], scope, 101, allow)).toBeNull()
})

test('activity refreshes a live session under the current secret but cannot extend a share', async () => {
  const { refreshLive } = await import('./protocol.js')
  const live = issue(secret, input, 100, 1)
  const cookie = (await exchange(live.token, [secret], scope, 100, allow))!.cookie!
  const renewed = await refreshLive(cookie, [current, secret], scope, 3600, allow)
  expect(await readSession(renewed!, [current], scope, 4000, allow)).toMatchObject({ exp: 7200 })
  expect(await refreshLive(cookie, [secret], scope, 3700, allow)).toBeNull()
  const share = issue(secret, { ...input, mode: 'share' }, 100, 86400)
  const shared = (await exchange(share.token, [secret], scope, 100, allow))!.cookie!
  expect(await refreshLive(shared, [secret], scope, 3600, allow)).toBeNull()
})

import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { hashPassword } from '../../../tooling/testing/legacy-password.js'
import { passwordBaseline } from './password-baseline.js'
import { createPasswordCodec, passwordScreen } from './password.js'

afterEach(() => vi.unstubAllGlobals())

test('legacy verification expires across restarts without changing a credential', async () => {
  const password = crypto.randomUUID()
  const legacy = { password, hash: await hashPassword(password) }
  const current = { password, hash: await createPasswordCodec().hash(password) }
  const deadline = new Date(Date.now() + 60_000)
  const transition = createPasswordCodec(deadline.toISOString())
  expect(await createPasswordCodec().verify(legacy)).toBe(false)
  expect(await transition.verify(legacy)).toBe(true)
  expect(() => createPasswordCodec('invalid')).toThrow()
  expect(() => createPasswordCodec(new Date(Date.now() + 31 * 86400000).toISOString())).toThrow()
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(deadline)
    expect(await transition.verify(legacy)).toBe(false)
    expect(await createPasswordCodec(deadline.toISOString()).verify(legacy)).toBe(false)
    expect(await transition.verify(current)).toBe(true)
  } finally { vi.useRealTimers() }
})

test('remote screening requires opt-in and does not silently allow an unavailable result', async () => {
  const lookup = vi.fn()
  vi.stubGlobal('fetch', lookup)
  const sample = crypto.randomUUID()
  expect(await passwordScreen('localhost')(sample)).toBe(false)
  expect(lookup).not.toHaveBeenCalled()
  const screen = passwordScreen('localhost', [], true)
  const digest = createHash('sha1').update(sample).digest('hex').toUpperCase()
  lookup.mockResolvedValueOnce(new Response(digest.slice(5) + ':1\r\n'))
    .mockResolvedValueOnce(new Response(digest.slice(5) + ':0'))
    .mockRejectedValueOnce(new Error('offline'))
  expect(await screen(sample)).toBe(true)
  expect(await screen(sample)).toBe(false)
  expect(lookup).toHaveBeenCalledWith('https://api.pwnedpasswords.com/range/' + digest.slice(0, 5),
    expect.objectContaining({ redirect: 'error', headers: expect.objectContaining({ 'Add-Padding': 'true' }) }))
  await expect(screen(sample)).rejects.toThrow('offline')
  for (const response of [new Response(''), new Response('invalid'), new Response('x'.repeat(262145)), new Response(null, { status: 429 })]) {
    lookup.mockResolvedValueOnce(response)
    await expect(screen(sample)).rejects.toThrow('unavailable')
  }
})

test('configured exclusions check every digest independently of online screening', async () => {
  // Synthetic additions exercise operator membership independently of the baseline.
  const values = Array.from({ length: 3000 }, () => crypto.randomUUID())
  const hashes = values.map(value => createHash('sha256').update(value).digest('hex'))
  const screen = passwordScreen('localhost', hashes)
  expect((await Promise.all(values.map(screen))).every(Boolean)).toBe(true)
  expect(await screen(crypto.randomUUID())).toBe(false)
  expect(() => passwordScreen('localhost', [...hashes, 'invalid'])).toThrow('SHA-256')
})

test('invalid configuration cannot silently disable local password checks', () => {
  for (const invalid of [null, '', new Set(), ['x'.repeat(64)], ['0'.repeat(64), 1]]) {
    expect(() => passwordScreen('localhost', invalid as never)).toThrow('SHA-256')
  }
  expect(() => createPasswordCodec('2024-02-31T00:00:00Z')).toThrow()
})

test('context terms are normalized for screening but exact exclusions are not folded or sent online', async () => {
  const password = crypto.randomUUID().toLowerCase()
  const digest = createHash('sha256').update(password).digest('hex')
  const local = passwordScreen('editor.example.test', [digest])
  expect(await local(password.toUpperCase())).toBe(false)
  const lookup = vi.fn()
  vi.stubGlobal('fetch', lookup)
  const screen = passwordScreen('editor.example.test', [digest], true)
  for (const value of [password, 'ＥｄＩｔｏＲ', 'ＡＯＮＩＤＡ']) expect(await screen(value)).toBe(true)
  expect(lookup).not.toHaveBeenCalled()
})

test('Argon2id salts are independent and only reviewed parameter sets reach verification', async () => {
  const codec = createPasswordCodec()
  const password = 'Ａ' + crypto.randomUUID()
  const hash = await codec.hash(password)
  expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true)
  expect(hash === await codec.hash(password)).toBe(false)
  expect(await codec.verify({ hash, password })).toBe(true)
  expect(await codec.verify({ hash, password: password.normalize('NFKC') })).toBe(false)
  for (const invalid of ['', hash.replace('m=19456', 'm=19457'), hash.slice(0, -1), hash.slice(0, -1) + '/', 'exact-v1:bad']) {
    expect(await codec.verify({ hash: invalid, password })).toBe(false)
  }
  const old = 'exact-v1:' + await hashPassword(Buffer.from(password, 'utf16le').toString('base64'))
  const transition = createPasswordCodec(new Date(Date.now() + 60_000).toISOString())
  expect(await codec.verify({ hash: old, password })).toBe(false)
  expect(await transition.verify({ hash: old, password })).toBe(true)
  expect(await transition.verify({ hash: old, password: password.normalize('NFKC') })).toBe(false)
})

test('multiple codec instances share bounded admission and recover after saturation', async () => {
  const attempts = await Promise.allSettled(Array.from({ length: 19 }, () => createPasswordCodec().hash(crypto.randomUUID())))
  expect(attempts.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(typeof await createPasswordCodec().hash(crypto.randomUUID())).toBe('string')
})

test('offline defaults survive extensions and reject incomplete replacements', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const sample = '1'.repeat(15)
  const extra = crypto.randomUUID()
  const digest = createHash('sha256').update(extra).digest('hex')
  expect(new Set(passwordBaseline).size).toBe(5404)
  expect(createHash('sha256').update(passwordBaseline.join('')).digest('hex'))
    .toBe('15e54731ddb2472131ee9e82b7b40294c1653bc0211bc2fe62d88c7a4ae0fb0e')
  expect(await passwordScreen('localhost')(sample)).toBe(true)
  expect(await passwordScreen('localhost', [])(sample)).toBe(true)
  expect(await passwordScreen('localhost', [digest])(sample)).toBe(true)
  expect(await passwordScreen('localhost')(extra)).toBe(false)
  const supplied = [...passwordBaseline, digest]
  const screen = passwordScreen('localhost', [], false, supplied)
  supplied.length = 0
  expect(await screen(sample)).toBe(true)
  expect(await screen(extra)).toBe(true)
  for (const invalid of [[], [...passwordBaseline.slice(1), digest], [...passwordBaseline, 'invalid']])
    expect(() => passwordScreen('localhost', [], false, invalid)).toThrow('complete baseline')
  expect(request).not.toHaveBeenCalled()
})

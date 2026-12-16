import { createHash } from 'node:crypto'
import { expect, test, vi } from 'vite-plus/test'
import { hashPassword } from 'better-auth/crypto'
import { isPasswordCompromised } from 'better-auth/plugins/haveibeenpwned'
import { createPasswordCodec, passwordScreen } from './password.js'

vi.mock('better-auth/plugins/haveibeenpwned', () => ({ isPasswordCompromised: vi.fn() }))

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
  const sample = crypto.randomUUID()
  expect(await passwordScreen('localhost')(sample)).toBe(false)
  expect(isPasswordCompromised).not.toHaveBeenCalled()
  const screen = passwordScreen('localhost', [], true)
  vi.mocked(isPasswordCompromised).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'))
  expect(await screen(sample)).toBe(true)
  expect(await screen(sample)).toBe(false)
  await expect(screen(sample)).rejects.toThrow('offline')
})

test('configured exclusions check every digest independently of online screening', async () => {
  // Synthetic membership only. There is no ranked corpus in the distribution.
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
  vi.mocked(isPasswordCompromised).mockClear()
  const screen = passwordScreen('editor.example.test', [digest], true)
  for (const value of [password, 'ＥｄＩｔｏＲ', 'ＡＯＮＩＤＡ']) expect(await screen(value)).toBe(true)
  expect(isPasswordCompromised).not.toHaveBeenCalled()
})

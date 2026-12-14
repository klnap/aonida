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

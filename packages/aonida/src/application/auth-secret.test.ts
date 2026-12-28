import { afterEach, expect, test, vi } from 'vite-plus/test'
import { authenticationSecret } from './auth-secret.js'

afterEach(() => vi.unstubAllEnvs())

test('native authentication preserves explicit key bytes and resolves the environment only as fallback', () => {
  const explicit = ' ' + 'x'.repeat(32)
  const environment = 'y'.repeat(32)
  vi.stubEnv('AONIDA_AUTH_SECRET', environment)
  expect(authenticationSecret(explicit, true)).toBe(explicit)
  expect(authenticationSecret(undefined, true)).toBe(environment)
  expect(() => authenticationSecret('', true)).toThrow('requires AONIDA_AUTH_SECRET')
  expect(() => authenticationSecret(' '.repeat(32), false)).toThrow('at least 32')
  expect(() => authenticationSecret('x'.repeat(31), false)).toThrow('at least 32')
})

test('only development permits an ephemeral secret', () => {
  vi.stubEnv('AONIDA_AUTH_SECRET', undefined)
  expect(authenticationSecret(undefined, false)).toBeUndefined()
  expect(() => authenticationSecret(undefined, true)).toThrow('requires AONIDA_AUTH_SECRET')
  vi.stubEnv('AONIDA_AUTH_SECRET', '')
  expect(() => authenticationSecret(undefined, true)).toThrow('requires AONIDA_AUTH_SECRET')
})

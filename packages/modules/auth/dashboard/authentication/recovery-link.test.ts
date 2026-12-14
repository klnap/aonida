import { expect, test } from 'vite-plus/test'
import { recoveryToken } from './recovery-link.js'

test('Dashboard recovery reads new and outstanding links only on the reset page', () => {
  const page = 'https://cms.example.test/control/reset-password'
  expect(recoveryToken(new URL(page + '#token=first%2Bsecond'))).toBe('first+second')
  expect(recoveryToken(new URL(page + '?token=legacy'))).toBe('legacy')
  expect(recoveryToken(new URL(page + '?token=legacy#token=current'))).toBe('current')
  expect(recoveryToken(new URL(page))).toBeNull()
  expect(recoveryToken(new URL('https://cms.example.test/control/?token=legacy'))).toBeNull()
})

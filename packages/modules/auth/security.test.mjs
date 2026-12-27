import { expect, test, vi } from 'vite-plus/test'
import { securityComposition } from './security.js'

const { auth } = securityComposition(declaration => declaration)

test('profile identity and cache belong to the issuing App', () => {
  const user = { type: 'user', id: 'user:1', name: 'Ada', email: 'ada@example.test' }
  const profileNames = vi.fn(() => ({ firstName: 'Ada' }))
  const api = auth.bindIdentity({ isTrustedActor: actor => actor === user, profileNames }, [])
  const other = auth.bindIdentity({ isTrustedActor: () => false, profileNames }, [])
  expect(api.profile({ ...user })).toBeUndefined()
  expect(api.profile()).toBeUndefined()
  expect(other.profile(user)).toBeUndefined()
  const profile = api.profile(user)
  expect(profile).toMatchObject({ firstName: 'Ada' })
  expect(Object.isFrozen(profile)).toBe(true)
  expect(api.profile(user)).toBe(profile)
  expect(profileNames).toHaveBeenCalledTimes(1)
})

test('only a forbidden browser identity can fall back to role authentication', async () => {
  const roleActor = vi.fn(() => ({ status: 'unauthenticated' }))
  const actor = vi.fn(() => ({ status: 'forbidden' }))
  const external = vi.fn(() => ({ status: 'forbidden' }))
  const api = auth.bindIdentity({ actor, external, roleActor }, [])
  const request = new Request('https://example.test')
  await api.authenticate(request, 'provider')
  expect(external).toHaveBeenCalledWith(request, 'provider')
  expect(actor).not.toHaveBeenCalled()
  await api.authenticate(new Request(request, { headers: { 'x-api-key': '' } }))
  actor.mockReturnValueOnce({ status: 'unavailable' })
  await expect(api.authenticate(request)).resolves.toEqual({ status: 'unavailable' })
  expect(roleActor).not.toHaveBeenCalled()
  await api.authenticate(request)
  expect(roleActor).toHaveBeenCalledExactlyOnceWith(request)
})

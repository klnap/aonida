import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const accessManagement = { userFields: [{ name: 'bio', type: 'textarea' }] }
test(
  'the profile limit measures serialized UTF-8 bytes without advancing the rejected version',
  () =>
    scenario(
      async ({ dashboard, services }) => {
        const client = await dashboard()
        const original = await client.getOwnProfile()
        const api = services.accessManagement
        const userId = original.userId
        const input = {
          userId,
          actorId: userId,
          firstName: 'Test',
          lastName: 'Owner',
          expectedVersion: original.version,
        }
        const capacity = 32768 - Buffer.byteLength(JSON.stringify({ bio: '' }))
        const bio = 'ł'.repeat(Math.floor(capacity / 2)) + 'x'.repeat(capacity % 2)
        expect(Buffer.byteLength(JSON.stringify({ bio }))).toBe(32768)
        const saved = await api.updateOwnProfile({ ...input, profile: { bio } })
        expect((await client.getOwnProfile()).profile.bio === bio).toBe(true)
        const attempt = api.updateOwnProfile({
          ...input,
          expectedVersion: saved.version,
          profile: { bio: bio + 'y' },
        })
        const outcome = await attempt.then(
          () => 'saved',
          (error) => error.code,
        )
        expect.soft(outcome).toBe('INVALID_OPERATION')
        const after = await api.getOwnProfile(userId)
        expect.soft(after.version).toBe(saved.version)
        expect(after.profile.bio === bio).toBe(true)
      },
      [],
      undefined,
      undefined,
      undefined,
      { accessManagement },
    ),
  30000,
)

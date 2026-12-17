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

test(
  'profile validation rejects lossy input without invoking accessors or consuming an edit version',
  () =>
    scenario(
      async ({ dashboard, services }) => {
        const client = await dashboard()
        const original = await client.getOwnProfile()
        const api = services.accessManagement
        const userId = original.userId
        const save = (profile) =>
          api.updateOwnProfile({
            userId,
            actorId: userId,
            expectedVersion: original.version,
            firstName: 'New',
            lastName: 'Name',
            profile,
          })
        let reads = 0
        const cyclic = {}
        cyclic.self = cyclic
        const decorated = Object.assign(['ok'], { note: 'lost' })
        for (const profile of [
          {
            get bio() {
              reads++
              return 'side effect'
            },
          },
          Object.defineProperty({}, 'bio', { value: 'non-enumerable' }),
          { bio: cyclic },
          { bio: decorated },
          { bio: ['first', , 'last'] },
          { bio: Infinity },
          { bio: undefined },
          { bio: new Date(0) },
          { bio: 'ok', [Symbol('hidden')]: 'lost' },
          { bio: Array.from({ length: 33 }).reduce((value) => [value], 'deep') },
        ])
          await expect(save(profile)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(reads).toBe(0)
        expect(await client.getOwnProfile()).toEqual(original)
        const attempts = await Promise.allSettled(['first', 'second'].map((bio) => save({ bio })))
        const accepted = attempts.filter((result) => result.status === 'fulfilled')
        expect(accepted).toHaveLength(1)
        expect(attempts.find((result) => result.status === 'rejected').reason.code).toBe(
          'CONCURRENCY_CONFLICT',
        )
        expect(await client.getOwnProfile()).toMatchObject({
          version: original.version + 1,
          profile: accepted[0].value.profile,
        })
      },
      [],
      undefined,
      undefined,
      undefined,
      { accessManagement },
    ),
  30000,
)

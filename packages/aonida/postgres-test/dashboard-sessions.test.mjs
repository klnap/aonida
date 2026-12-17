import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test(
  'Dashboard sessions identify the current device and revoke only the selected login across API boundaries',
  () =>
    scenario(async ({ dashboard, password }) => {
      const desk = await dashboard()
      const mobile = await dashboard()
      const current = async (client) => {
        const sessions = await client.listSessions()
        expect(sessions.filter((s) => s.current).length).toBe(1)
        return sessions.find((s) => s.current).token
      }
      const [deskToken, mobileToken] = await Promise.all([current(desk), current(mobile)])
      expect(deskToken === mobileToken).toBe(false)
      const visible = async () =>
        (await desk.listSessions()).some((s) => !s.current && s.token === mobileToken)
      expect(await visible()).toBe(true)
      await expect(desk.revokeSession(mobileToken, crypto.randomUUID())).rejects.toMatchObject({
        status: 400,
      })
      expect(await visible()).toBe(true)
      expect((await mobile.getOwnProfile()).userId).toBe((await desk.getOwnProfile()).userId)
      await desk.revokeSession(mobileToken, password)
      expect(await visible()).toBe(false)
      await expect(mobile.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      expect((await current(desk)) === deskToken).toBe(true)
      const tablet = await dashboard()
      await desk.revokeOtherSessions(password)
      await expect(tablet.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      expect((await desk.listSessions()).map((s) => s.current)).toEqual([true])
      await desk.signOut()
      await expect(desk.getOwnProfile()).rejects.toMatchObject({ status: 401 })
    }),
  30000,
)

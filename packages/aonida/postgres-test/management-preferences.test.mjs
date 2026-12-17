import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test(
  'two active tabs cannot overwrite a saved query using the same reviewed revision',
  () =>
    scenario(
      async ({ dashboard }) => {
        const first = await dashboard(),
          second = await dashboard()
        const initial = await first.queryPlayground()
        expect(initial.presets).toEqual([])
        expect(initial.schema.locales).toContain('en')
        const {
          groups: [group],
        } = await first.updateQueryPlayground({ action: 'createGroup', name: 'Morning' })
        const result = await first.updateQueryPlayground({
          action: 'createPreset',
          name: 'Drafts',
          groupId: group.id,
          source: 'query drafts',
          variables: '{}',
        })
        const [original] = result.presets
        expect(original.id).toBe(result.createdPresetId)
        const choices = ['Home', 'Archive']
        const actions = await Promise.allSettled(
          [first, second].map((client, i) =>
            client.updateQueryPlayground({
              action: 'renamePreset',
              id: original.id,
              version: original.version,
              name: choices[i],
            }),
          ),
        )
        const winner = actions.findIndex((item) => item.status === 'fulfilled')
        expect(winner).toBeGreaterThanOrEqual(0)
        expect(actions[1 - winner]).toMatchObject({
          status: 'rejected',
          reason: { status: 409, code: 'PRESET_CONFLICT' },
        })
        const [saved] = (await second.queryPlayground()).presets
        expect(saved).toMatchObject({
          id: original.id,
          name: choices[winner],
          version: original.version + 1,
          source: original.source,
        })
        await first.updateQueryPlayground({
          action: 'deleteGroup',
          id: group.id,
          version: group.version,
        })
        await expect(
          second.updateQueryPlayground({
            action: 'deletePreset',
            id: saved.id,
            version: saved.version,
          }),
        ).rejects.toMatchObject({ status: 409 })
        expect((await first.queryPlayground()).presets).toMatchObject([
          { id: original.id, groupId: null, name: choices[winner] },
        ])
      },
      [],
      undefined,
      undefined,
      undefined,
      { queryPlayground: true },
    ),
  60000,
)

test(
  'a rejected scheduling timezone leaves the previous setting intact for another session',
  () =>
    scenario(async ({ dashboard }) => {
      const first = await dashboard(),
        second = await dashboard()
      expect(await first.getSchedulingSettings()).toMatchObject({ defaultTimeZone: null })
      await first.updateSchedulingSettings('Europe/Warsaw')
      await expect(second.updateSchedulingSettings('Mars/Base')).rejects.toMatchObject({
        status: 400,
      })
      expect(await second.getSchedulingSettings()).toMatchObject({
        defaultTimeZone: 'Europe/Warsaw',
      })
    }),
  60000,
)

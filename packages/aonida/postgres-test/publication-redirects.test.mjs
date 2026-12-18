import { expect, test } from 'vite-plus/test'
import { createAppServices } from 'aonida/internal'
import { migrate, postgres } from 'aonida/database/postgres'
import { redirectsModule } from '../../modules/redirects/module.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('publication commits all redirect scopes together and preserves the previous public snapshot on failure', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const runtime = await createAppServices({
      models: [
        {
          id: 'categories',
          lifecycle: { drafts: true, revisions: true },
          localization: 'field',
          fields: [
            { name: 'name', type: 'text', localized: true, required: true },
            { name: 'identifier', type: 'text', localized: false },
          ],
        },
      ],
      modules: [
        redirectsModule({
          localePrefixes: { en: '/en' },
          paths: {
            categories: {
              scopes: {
                default: { path: '/news/[name]' },
                guide: { path: '/guide/[name]', localePrefixes: { en: '/english' } },
              },
            },
          },
        }),
      ],
      database: postgres({ url, maxConnections: 4 }),
    })
    try {
      const { api, redirects } = runtime
      const model = 'categories',
        locale = 'en'
      const first = await api.create({
        model,
        locale,
        data: { name: 'first', identifier: 'alpha' },
      })
      const target = { model, locale, id: first.id }
      const live = () => api.findById({ ...target, stage: 'published' })
      const publish = (version) => api.publish({ ...target, expectedVersion: version })
      const rename = (version, name) =>
        api.update({ ...target, scope: 'localized', expectedVersion: version, data: { name } })
      const rules = () =>
        sql`SELECT source_path, destination_path, origin FROM public.cms_redirect_rule ORDER BY source_path COLLATE "C"`
      await expect(publish(first.version)).rejects.toMatchObject({
        code: 'INVALID_CONFIG',
        message: expect.stringContaining('guide'),
      })
      expect(await live()).toBeNull()
      expect(await rules()).toHaveLength(0)
      await redirects.scopes.create({ key: 'guide', name: 'Guide' })
      const initial = await publish(first.version)
      expect((await live()).name).toBe('first')
      expect((await publish(initial.version)).version).toBe(initial.version)
      expect(await rules()).toHaveLength(0)
      const edited = await rename(initial.version, 'second')
      expect((await live()).name).toBe('first')
      await expect(
        api.transaction(async (tx) => {
          await tx.publish({ ...target, expectedVersion: edited.version })
          throw new Error('cancel publication')
        }),
      ).rejects.toThrow('cancel publication')
      expect(await rules()).toHaveLength(0)
      expect((await live()).name).toBe('first')
      expect((await api.findById(target)).name).toBe('second')
      const second = await publish(edited.version)
      expect(await rules()).toMatchObject([
        { source_path: '/en/news/first', destination_path: '/en/news/second', origin: 'automatic' },
        {
          source_path: '/english/guide/first',
          destination_path: '/english/guide/second',
          origin: 'automatic',
        },
      ])
      await redirects.create({
        scopeKey: 'default',
        sourcePath: '/en/news/second',
        destinationPath: '/manual',
        statusCode: 302,
        enabled: true,
      })
      const third = await rename(second.version, 'third')
      await publish(third.version)
      expect((await live()).name).toBe('third')
      expect(await redirects.resolve({ scope: 'default', path: '/en/news/second' })).toEqual({
        destinationPath: '/manual',
        statusCode: 302,
      })
      expect(await redirects.resolve({ scope: 'guide', path: '/english/guide/second' })).toEqual({
        destinationPath: '/english/guide/third',
        statusCode: 301,
      })
    } finally {
      await runtime.close()
    }
  })
}, 60000)

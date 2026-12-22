import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Operation, Workflow, Model } from '../src/index.js'
import { text } from '../src/fields.js'
import { fixture, processReady } from './testing/workflows.js'

test('workflow publication rolls back a complete sibling and can be resubmitted after localized repair', async () => {
  const model = 'bulletins'
  const declaration = Model.collection({
    name: model,
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    fields: { title: text({ localized: true, required: true }) },
  })
  const input = z.object({ id: z.string(), expectedVersion: z.number() })
  const access = { permission: 'publication:publish' }
  const publish = Operation.mutation({
    name: 'bulletins.publish',
    workflow: 'transactional',
    access,
    input,
    async run({ ctx, input }) {
      const result = await ctx.documents.publishAll({ model, ...input, confirmShared: true })
      return result.publishedLocales
    },
  })
  const flow = Workflow({
    name: 'bulletins.release',
    version: 1,
    access,
    input,
    async run({ step, input }) {
      return step.run('release', publish, input)
    },
  })
  await fixture(
    { name: 'bulletins', models: [declaration], operations: [publish], workflows: [flow] },
    async ({ app, actor, host }) => {
      const { api } = host.services
      const en = await api.create({ model, locale: 'en', data: { title: 'Ready' } })
      const key = { model, id: en.id }
      const pl = await api.createLocale({
        ...key,
        locale: 'pl',
        expectedVersion: en.version,
        data: { title: '   ' },
      })
      const execute = async (expectedVersion) => {
        const id = await app.workflows.start(flow, { id: en.id, expectedVersion }, { actor })
        await processReady(app)
        return app.workflows.get(id, { actor })
      }
      expect(await execute(pl.version)).toMatchObject({ status: 'failed' })
      for (const locale of ['en', 'pl']) {
        expect(await api.findById({ ...key, locale, stage: 'published' })).toBeNull()
        expect((await api.findById({ ...key, locale })).version).toBe(pl.version)
      }
      const fixed = await api.update({
        ...key,
        locale: 'pl',
        scope: 'localized',
        data: { title: 'Gotowe' },
        expectedVersion: pl.version,
      })
      expect(await execute(fixed.version)).toMatchObject({
        status: 'succeeded',
        output: expect.arrayContaining(['en', 'pl']),
      })
      for (const [locale, title] of [
        ['pl', 'Gotowe'],
        ['en', 'Ready'],
      ])
        expect(await api.findById({ ...key, locale, stage: 'published' })).toMatchObject({ title })
    },
  )
}, 60000)

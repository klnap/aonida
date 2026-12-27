import { array, Model, group, text } from '../src/models/declarations.js'
import { expect, test } from 'vite-plus/test'
import { deterministicTranslationProvider } from '../src/application/app-services.js'
import { scenario } from './testing/management.mjs'
const provider = deterministicTranslationProvider()
const model = 'categories',
  sourceLocale = 'en',
  targetLocale = 'pl'
async function translate(exercise, translation = provider) {
  return scenario(
    async ({ request, services: { api } }) => {
      const source = await api.create({
        model,
        locale: sourceLocale,
        data: {
          identifier: 'hero',
          slug: 'hero',
          name: "Hello {{ $& }} {{ $$ }} %1$s {user.name} {{ $' }}!",
        },
      })
      const document = 'models/categories/documents/' + source.id
      const suggest = (mode, patch = {}, status = 200) =>
        request(
          document + '/translation/' + mode,
          'POST',
          { sourceLocale, targetLocale, ...patch },
          status,
        )
      const editor = (mode, patch = {}, status = 200) =>
        request(
          '/api/admin/' + document + '/translate',
          'POST',
          { mode, sourceLocale, targetLocale, ...patch },
          status,
        )
      const read = async (locale) => (await request(document + '?locale=' + locale)).document
      await exercise({ api, source, suggest, editor, read })
    },
    [],
    undefined,
    undefined,
    { translation },
  )
}
test(
  'translation preserves template placeholders literally, excludes slugs and proposes without persisting',
  () =>
    translate(async ({ suggest, source, editor, read }) => {
      const result = (await suggest('document', { fields: ['name', 'slug'] })).suggestion
      expect(result).toMatchObject({
        id: source.id,
        version: source.version,
        targetExists: false,
        values: { name: '[pl] ' + source.name },
        usage: { requests: 1, units: 1 },
      })
      expect(result.fields).toContainEqual({ field: 'slug', status: 'skipped', reason: 'excluded' })
      expect(result.values).not.toHaveProperty('slug')
      expect(await editor('document', { fields: ['name', 'slug'] })).toEqual(result)
      expect(await read('en')).toMatchObject({ version: source.version, name: source.name })
    }),
  30000,
)

test('existing target values are only proposed for replacement on explicit overwrite and are never saved by suggestion', async () => {
  const calls = []
  await translate(
    async ({ api, source, suggest, editor, read }) => {
      const pl = await api.createLocale({
        model,
        id: source.id,
        locale: 'pl',
        expectedVersion: source.version,
        data: { name: 'Własny tekst', slug: 'tekst' },
      })
      for (const op of [editor, async (...args) => (await suggest(...args)).suggestion]) {
        const missing = await op('missing', { fields: ['name'] })
        expect(missing).toMatchObject({
          targetExists: true,
          values: {},
          usage: { requests: 0 },
          fields: [{ field: 'name', reason: 'existing-target' }],
        })
      }
      expect(calls).toHaveLength(0)
      const proposal = await editor('field', { field: 'name', overwrite: true })
      expect(proposal.fields).toMatchObject([{ current: pl.name, proposed: '[pl] ' + source.name }])
      expect(calls).toHaveLength(1)
      expect(calls[0].units[0].text).not.toContain('{{')
      expect(await read('pl')).toMatchObject({ version: pl.version, name: pl.name, slug: pl.slug })
    },
    {
      ...provider,
      translate(input) {
        calls.push(input)
        return provider.translate(input)
      },
    },
  )
}, 30000)

test('invalid translation modes, locales and shared fields fail before contacting the provider', async () => {
  let calls = 0
  await translate(
    async ({ suggest, editor }) => {
      for (const [mode, patch] of [
        ['field', {}],
        ['field', { field: 'name', fields: ['slug'] }],
        ['field', { field: 'identifier' }],
        ['missing', { overwrite: false }],
        ['document', { field: 'name' }],
        ['document', { fields: ['name', 'name'] }],
        ['document', { targetLocale: 'en' }],
        ['document', { targetLocale: 'fr' }],
        ['document', { fields: [1] }],
      ]) {
        for (const op of [suggest, editor]) await op(mode, patch, 400)
      }
      expect(calls).toBe(0)
    },
    {
      ...provider,
      translate(input) {
        calls++
        return provider.translate(input)
      },
    },
  )
}, 30000)

test('invalid or failed provider output never leaks private errors and can be retried without modifying source data', async () => {
  let attempt = 0
  await translate(
    async ({ source, suggest, read }) => {
      for (let i = 0; i < 3; i++) {
        const response = await suggest('field', { field: 'name' }, 502)
        expect(response.error.code).toBe('TRANSLATION_FAILED')
        expect(JSON.stringify(response)).not.toContain('private endpoint')
      }
      expect((await suggest('field', { field: 'name' })).suggestion.values).toEqual({
        name: '[pl] ' + source.name,
      })
      expect(await read('en')).toMatchObject({ name: source.name, version: source.version })
    },
    {
      ...provider,
      async translate(input) {
        switch (++attempt) {
          case 1:
            throw new Error('private endpoint')
          case 2:
            return { units: [] }
          case 3:
            return { units: [{ id: input.units[0].id, text: 'lost placeholders' }] }
          default:
            return provider.translate(input)
        }
      },
    },
  )
}, 30000)

test('a concurrent source change invalidates a pending translation and retry uses the new version', async () => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  await translate(
    async ({ source, api, suggest }) => {
      const pending = suggest('field', { field: 'name' }, 409)
      await Promise.race([started.promise, pending])
      try {
        await api.update({
          model,
          id: source.id,
          locale: 'en',
          expectedVersion: source.version,
          data: { name: 'Revised' },
        })
      } finally {
        release.resolve()
      }
      expect((await pending).error.code).toBe('CONCURRENCY_CONFLICT')
      expect((await suggest('field', { field: 'name' })).suggestion).toMatchObject({
        version: source.version + 1,
        values: { name: '[pl] Revised' },
      })
    },
    {
      ...provider,
      async translate(input) {
        started.resolve()
        await release.promise
        return provider.translate(input)
      },
    },
  )
}, 30000)

test('nested translation opt-outs never reach the provider, even within an otherwise translatable row', async () => {
  const entries = Model({
    name: 'entries',
    localization: 'document',
    schema: {
      rows: array({
        required: false,
        fields: {
          label: text({ required: false }),
          notes: group({ required: false, dashboard: { translate: false }, fields: { body: text({ required: false }) } }),
        },
      }),
    },
  })
  const sent = []
  const translation = {
    ...provider,
    translate(input) {
      sent.push(...input.units.map((unit) => unit.text))
      return provider.translate(input)
    },
  }
  await scenario(
    async ({ request, services: { api } }) => {
      const row = { label: 'Public', notes: { body: 'Do not send' } }
      const source = await api.create({ model: 'entries', locale: 'en', data: { rows: [row] } })
      const { suggestion } = await request(
        'models/entries/documents/' + source.id + '/translation/document',
        'POST',
        { sourceLocale, targetLocale },
      )
      expect(sent).toEqual(['Public'])
      expect(suggestion.values.rows).toEqual([{ ...source.rows[0], label: '[pl] Public' }])
    },
    [],
    undefined,
    undefined,
    { translation },
    { models: [entries] },
  )
}, 30000)

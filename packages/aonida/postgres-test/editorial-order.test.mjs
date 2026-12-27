import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text, reference } from '../src/models/declarations.js'

const section = Model({ name: 'section', localization: 'none', schema: { title: text({ required: false }) } })
const model = 'story'
const story = Model({
  name: model,
  orderable: true,
  lifecycle: { drafts: true, revisions: true },
  localization: 'field',
  schema: {
    title: text({ required: false, localized: true }),
    sections: reference('section', { required: false, many: true }),
  },
})
const ids = (snapshot) => snapshot.items.map((item) => item.id)

function ordered(run) {
  return customScenario([section, story], async ({ dashboard, services, request }) => {
    const client = await dashboard()
    const { api } = services
    const news = await api.create({ model: 'section', data: { title: 'News' } })
    const sport = await api.create({ model: 'section', data: { title: 'Sport' } })
    const records = []
    for (const [title, sections] of [
      ['Race', [news.id, sport.id]],
      ['Election', [news.id]],
      ['Results', [sport.id]],
    ]) {
      const doc = await api.create({ model, locale: 'en', data: { title, sections } })
      await api.createLocale({
        model,
        id: doc.id,
        expectedVersion: doc.version,
        locale: 'pl',
        data: { title: 'PL ' + title },
      })
      records.push(doc.id)
    }
    await run({ client, records, news, sport, request })
  })
}

test(
  'changing shared order to per-language isolates moves and uses the selected reference on merge',
  () =>
    ordered(async ({ client, records }) => {
      const read = (locale) => client.ordering(model, { locale })
      const initial = await read('en')
      expect(ids(initial).sort()).toEqual([...records].sort())
      const [a, b, c] = ids(initial)
      const split = await client.setOrderingMode(model, {
        mode: 'per-locale',
        locale: 'en',
        expectedVersion: initial.modeVersion,
      })
      const move = {
        locale: 'en',
        expectedVersion: split.version,
        placements: [{ id: c, beforeId: a }],
      }
      const changed = await client.saveOrdering(model, move)
      expect(ids(changed)).toEqual([c, a, b])
      expect(ids(await read('pl'))).toEqual([a, b, c])
      await expect(
        client.saveOrdering(model, { ...move, placements: [{ id: b, beforeId: c }] }),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(ids(await client.ordering(model, { locale: 'en', limit: 1, offset: 1 }))).toEqual([a])
      const merged = await client.setOrderingMode(model, {
        mode: 'global',
        locale: 'en',
        referenceLocale: 'en',
        expectedVersion: changed.modeVersion,
      })
      expect(merged.mode).toBe('global')
      expect(ids(await read('pl'))).toEqual([c, a, b])
    }),
  30000,
)

test(
  'relationship rankings reject foreign placements atomically and honor source revisions',
  () =>
    ordered(async ({ client, news, sport, records }) => {
      const source = 'out:story:sections'
      const settings = await client.orderingSources(model)
      const configure = {
        enabled: [source],
        globalEnabled: true,
        expectedVersion: settings.version,
      }
      const enabled = await client.configureOrderingSources(model, configure)
      expect(enabled.sources).toContainEqual(
        expect.objectContaining({ key: source, enabled: true }),
      )
      await expect(
        client.configureOrderingSources(model, { ...configure, enabled: [] }),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      const filtered = await client.orderingContexts(model, {
        source,
        search: 'Spor',
        offset: 0,
        limit: 1,
      })
      expect(filtered.total).toBe(1)
      expect(filtered.contexts[0].id).toBe(sport.id)
      const scope = { source, contextId: news.id, locale: 'en' }
      const read = () => client.ordering(model, scope)
      const current = await read()
      expect(ids(current).sort()).toEqual(records.slice(0, 2).sort())
      const [a, b] = ids(current)
      const swap = { id: b, beforeId: a }
      const save = (placements) =>
        client.saveOrdering(model, { ...scope, placements, expectedVersion: current.version })
      await expect(save([swap, { id: records[2], afterId: b }])).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
      })
      expect(await read()).toEqual(current)
      expect(ids(await save([swap]))).toEqual([b, a])
      expect(ids(await client.ordering(model, { ...scope, contextId: sport.id })).sort()).toEqual(
        [records[0], records[2]].sort(),
      )
      await client.configureOrderingSources(model, {
        ...configure,
        enabled: [],
        expectedVersion: enabled.version,
      })
      await expect(read()).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    }),
  30000,
)

test(
  'invalid pagination, placements and mode changes cannot mutate the ordering',
  () =>
    ordered(async ({ client, request }) => {
      const path = '/api/admin/models/story/ordering'
      const state = await client.ordering(model, { locale: 'en' })
      const [a, b] = ids(state)
      for (const query of ['limit=101', 'offset=-1', 'offset=9007199254740992']) {
        expect((await request(path + '?' + query, 'GET', undefined, 400)).error.code).toBe(
          'QUERY_VALIDATION_ERROR',
        )
      }
      for (const placements of [
        [null],
        [{ id: a, beforeId: 1 }],
        Array(101).fill({ id: a, afterId: b }),
      ]) {
        expect(
          (await request(path, 'PUT', { expectedVersion: state.version, placements }, 400)).error
            .code,
        ).toBe('INVALID_OPERATION')
      }
      for (const [suffix, body] of [
        ['mode', { mode: 'unknown' }],
        ['sources', { enabled: [null], globalEnabled: true }],
      ]) {
        expect(
          (
            await request(
              path + '/' + suffix,
              'PUT',
              { expectedVersion: state.modeVersion, ...body },
              400,
            )
          ).error.code,
        ).toBe('INVALID_OPERATION')
      }
      expect(await client.ordering(model, { locale: 'en' })).toEqual(state)
    }),
  30000,
)

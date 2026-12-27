import { expect, test } from 'vite-plus/test'
import {
  Model,
  group,
  number,
  computed,
  generated,
  reference,
  text,
} from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'
const ref = (path) => ({ op: 'field', path })
const double = (path) => ({
  resultType: 'number',
  expression: { op: 'add', left: ref(path), right: ref(path) },
})
const model = 'estimates'
const estimates = Model({
  name: model,
  localization: 'none',
  schema: {
    label: text({ required: false }),
    units: number({ required: false }),
    subtotal: computed(double('units')),
    total: generated(double('subtotal')),
    breakdown: group({ required: false, fields: { note: text({ required: false }), charge: generated(double('units')) } }),
  },
})
test(
  'generated prices are materialized at their declared depth and follow virtual dependencies across partial updates',
  () =>
    customScenario([estimates], async ({ services: { api } }) => {
      const item = await api.create({
        model,
        data: { label: 'Quote', units: 3, breakdown: { note: 'net' } },
      })
      const key = { model, id: item.id }
      const expected = {
        label: 'Quote',
        units: 3,
        subtotal: 6,
        total: 12,
        breakdown: { note: 'net', charge: 6 },
      }
      expect(item).toMatchObject(expected)
      expect((await api.findById(key)).breakdown).toEqual(expected.breakdown)
      const next = await api.update({ ...key, expectedVersion: item.version, data: { units: 5 } })
      expect(next).toMatchObject({
        units: 5,
        subtotal: 10,
        total: 20,
        breakdown: { note: 'net', charge: 10 },
      })
      expect(
        (await api.find({ model, where: { total: { eq: 20 } } })).results.map((d) => d.id),
      ).toEqual([item.id])
      expect((await api.find({ model, where: { total: { eq: 12 } } })).results).toEqual([])
    }),
  30000,
)

test(
  'client-supplied generated values are rejected at every depth without overwriting persisted inputs',
  () =>
    customScenario([estimates], async ({ services: { api } }) => {
      const item = await api.create({ model, data: { units: 4, label: 'Original' } })
      const key = { model, id: item.id }
      for (const forged of [{ total: 1 }, { breakdown: { charge: 1 } }]) {
        await expect(api.update({ ...key, expectedVersion: item.version, data: { units: 10, ...forged } })).rejects.toMatchObject({
          code: 'INVALID_OPERATION',
        })
        await expect(api.create({ model, data: { units: 10, ...forged } })).rejects.toMatchObject({
          code: 'INVALID_OPERATION',
        })
      }
      const { results: docs } = await api.find({ model })
      expect(docs).toMatchObject([{ id: item.id, units: 4, total: 16, breakdown: { charge: 8 } }])
    }),
  30000,
)

const catalog = Model({
  name: 'offers',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    stock: number({ required: false, localized: false }),
    price: number({ required: false, localized: true }),
    costs: group({
      required: false,
      fields: {
        shared: generated({ ...double('stock'), localized: false }),
        local: generated({ ...double('price'), localized: true }),
      },
    }),
  },
})
test(
  'localized generated amounts change independently of shared quantities and retain their published snapshot',
  () =>
    customScenario([catalog], async ({ services: { api } }) => {
      const model = 'offers'
      const saved = await api.create({ model, locale: 'en', data: { stock: 5, price: 7 } })
      const key = { model, id: saved.id }
      const pl = await api.createLocale({
        ...key,
        locale: 'pl',
        expectedVersion: saved.version,
        data: { price: 31 },
      })
      const read = async (locale, stage = 'draft') =>
        (await api.findById({ ...key, locale, stage })).costs
      expect(await read('en')).toEqual({ shared: 10, local: 14 })
      expect(await read('pl')).toEqual({ shared: 10, local: 62 })
      const live = await api.publish({ ...key, locale: 'pl', expectedVersion: pl.version })
      const changed = await api.update({
        ...key,
        locale: 'pl',
        scope: 'localized',
        expectedVersion: live.version,
        data: { price: 37 },
      })
      await api.update({
        ...key,
        scope: 'shared',
        expectedVersion: changed.version,
        data: { stock: 6 },
      })
      expect(await read('pl')).toEqual({ shared: 12, local: 74 })
      expect(await read('pl', 'published')).toEqual({ shared: 10, local: 62 })
      expect(await read('en')).toEqual({ shared: 12, local: 14 })
    }),
  30000,
)

test(
  'stored generated values do not obstruct trash recovery or misclassify unrelated revision history',
  () =>
    customScenario([catalog], async ({ services: { api } }) => {
      const model = 'offers'
      const create = (price) => api.create({ model, locale: 'en', data: { stock: 2, price } })
      const keep = await create(15)
      const item = await create(8)
      const key = { model, id: item.id }
      await api.delete({ ...key, expectedVersion: item.version })
      const {
        results: [receipt],
      } = await api.listTrash({ pagination: { total: true }, model, query: item.id })
      const restore = await api.previewImpact({ ...key, operation: 'restore' })
      const purge = await api.previewImpact({ ...key, operation: 'purge' })
      expect({ restore: restore.issues, purge: purge.issues }).toEqual({ restore: [], purge: [] })
      expect(purge.permanentDeletion.historicalReferences).toBe(0)
      await api.restoreTrash({
        ...key,
        trashedAt: receipt.trashedAt,
        expectedVersion: receipt.version,
        impactToken: restore.token,
      })
      for (const [id, local] of [
        [item.id, 16],
        [keep.id, 30],
      ]) {
        expect((await api.findById({ model, id, locale: 'en' })).costs).toEqual({
          shared: 4,
          local,
        })
      }
    }),
  30000,
)

test('generated documents still block deleting live dependencies and report retained historical references after unlinking', () => {
  const orders = Model({
    name: 'quotes',
    lifecycle: { drafts: true, revisions: true },
    localization: 'none',
    schema: {
      count: number({ required: false }),
      amount: generated(double('count')),
      offer: reference('offers', { required: false }),
    },
  })
  return customScenario([catalog, orders], async ({ services: { api } }) => {
    const target = await api.create({ model: 'offers', locale: 'en', data: { stock: 2, price: 8 } })
    const key = { model: 'offers', id: target.id }
    const quote = await api.create({ model: 'quotes', data: { count: 3, offer: target.id } })
    const impact = await api.previewImpact({ ...key, operation: 'trash' })
    expect(impact.status).toBe('blocked')
    expect(impact.issues).toContainEqual(expect.objectContaining({ reason: 'TRASH_REFERENCED' }))
    await api.update({
      model: 'quotes',
      id: quote.id,
      expectedVersion: quote.version,
      data: { offer: null },
    })
    await api.delete({ ...key, expectedVersion: target.version })
    const purge = await api.previewImpact({ ...key, operation: 'purge' })
    expect(purge.status).toBe('warnings')
    expect(purge.issues).toContainEqual(
      expect.objectContaining({ reason: 'HISTORICAL_REFERENCES' }),
    )
    expect(purge.permanentDeletion.historicalReferences).toBe(1)
  })
}, 30000)

test(
  'revision restore and discard recompute only the chosen scope and never change the published prices',
  () =>
    customScenario([catalog], async ({ services: { api }, sql }) => {
      const model = 'offers'
      const saved = await api.create({ model, locale: 'en', data: { stock: 2, price: 7 } })
      const key = { model, id: saved.id }
      const en = { ...key, locale: 'en' }
      const pl = await api.createLocale({
        ...key,
        locale: 'pl',
        expectedVersion: saved.version,
        data: { price: 31 },
      })
      const initial = (await api.findRevisions(en)).results.find((r) => r.operation === 'create')
      const localRevision = initial.id
      expect(await api.findRevision({ ...key, revisionId: localRevision }))
        .toMatchObject({ snapshot: { stock: 2, price: 7 } })
      const changed = await api.update({
        ...en,
        expectedVersion: pl.version,
        data: { price: 11, stock: 5 },
      })
      const published = await api.publish({
        ...en,
        expectedVersion: changed.version,
        includeShared: true,
      })
      const edit = await api.update({
        ...en,
        expectedVersion: published.version,
        data: { price: 13, stock: 8 },
      })
      const restore = { ...en, expectedVersion: edit.version, revisionId: localRevision }
      await expect(api.restoreRevision({ ...restore, locale: 'pl' })).rejects.toMatchObject({
        code: 'INVALID_REVISION',
      })
      const restored = await api.restoreRevision(restore)
      expect(restored).toMatchObject({ price: 7, stock: 8, costs: { local: 14, shared: 16 } })
      const shared = await api.restoreRevision({
        ...en,
        revisionId: localRevision,
        includeShared: true,
        expectedVersion: restored.version,
      })
      expect(shared).toMatchObject({ stock: 2, costs: { shared: 4 } })
      expect(await api.findById({ ...key, locale: 'pl' })).toMatchObject({
        price: 31,
        costs: { local: 62, shared: 4 },
      })
      const live = { price: 11, stock: 5, costs: { local: 22, shared: 10 } }
      expect(await api.findById({ ...en, stage: 'published' })).toMatchObject(live)
      const discarded = await api.discardDraft({ ...en, expectedVersion: shared.version })
      expect(discarded).toMatchObject({ price: 11, stock: 2, costs: { local: 22, shared: 4 } })
      const active = () => sql`SELECT snapshot, base_version FROM offers_revisions
        WHERE document_id = ${saved.id} AND locale = 'en' AND status = 'draft'`
      expect(await active()).toMatchObject([{ snapshot: { price: 11, stock: 2 }, base_version: published.version }])
      await api.discardDraft({ ...en, expectedVersion: discarded.version, includeShared: true })
      expect(await active()).toEqual([])
      expect(await api.findById(en)).toMatchObject(live)
      expect(await api.findById({ ...key, locale: 'pl' })).toMatchObject({
        price: 31,
        costs: { local: 62, shared: 10 },
      })
    }),
  30000,
)

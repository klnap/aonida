import { expect, test } from 'vite-plus/test'
import { whereFor } from '../../packages/aonida/src/application/document-api.js'
import { Model, boolean, number, reference, text } from '../../packages/aonida/src/models/declarations.js'
import { withModel } from './with-document-model.mjs'

const model = 'exhibit'
const exhibit = Model({ name: model, localization: 'none', schema: {
  title: text({ required: true }), weight: number({ required: false }), retired: boolean(),
} })

test('nested predicates agree for list and count and preserve SQL unknown under NOT', () =>
  withModel(exhibit, async (api, actor) => {
    const ids = []
    for (const [title, weight, retired] of [['A', 0, false], ['B', 5, true], ['C', 9, false], ['D', undefined, false]]) {
      const row = await api.create({ model, data: { title, ...(weight !== undefined && { weight }), retired } }, { actor })
      ids.push(row.id)
    }
    const rule = { and: [
      { or: [{ weight: { eq: 0 } }, { weight: { gte: 4, lte: 8 } }] },
      { not: { retired: { eq: true } } },
    ] }
    const q = whereFor()(model)
    const composed = q.and(q.or({ weight: { eq: 0 } }, { weight: { gte: 4, lte: 8 } }), q.not({ retired: { eq: true } }))
    expect(composed).toEqual(rule)
    for (const where of [composed, rule, JSON.parse(JSON.stringify(rule)), { ...rule.and[0], ...rule.and[1] }]) {
      const page = await api.find({ model, where, sort: 'title' }, { actor })
      expect(page.results.map(row => row.id)).toEqual([ids[0]])
      expect(await api.count({ model, where }, { actor })).toBe(1)
    }
    expect((await api.findOne({ model, where: composed }, { actor })).id).toBe(ids[0])
    const seen = []
    for await (const row of api.paginate({ model, where: composed, pagination: { mode: 'page', limit: 1 } }, { actor })) {
      seen.push(row.id)
    }
    expect(seen).toEqual([ids[0]])
    expect(await api.count({ model, where: { not: { weight: { eq: 0 } } } }, { actor })).toBe(2)
    expect(await api.count({ model, where: { weight: { isNull: true } } }, { actor })).toBe(1)
  }))

test('authorized pagination through self-references preserves each matching root once', () => {
  const model = 'folder'
  const folder = Model({ name: model, localization: 'none', schema: {
    title: text(), children: reference(model, { many: true, required: false }),
  } })
  return withModel(folder, async (api, actor) => {
    const create = (title, children = []) => api.create({ model, data: { title, children } }, { actor })
    const one = await create('Leaf A')
    const two = await create('Leaf B')
    const first = await create('First', [one.id, two.id])
    const second = await create('Second', [two.id])
    await create('Parent', [first.id])
    const where = { children: { some: { title: { startsWith: 'Leaf' } } } }
    const seen = []
    for await (const row of api.paginate({ model, where, sort: 'title', pagination: { mode: 'page', limit: 1 } }, { actor }))
      seen.push(row.id)
    expect(seen).toEqual([first.id, second.id])
    expect(await api.count({ model, where: { children: { some: where } } }, { actor })).toBe(1)
  })
})

test('negating a mixed group retains missing translations selected by a shared field', () => {
  const name = 'localizedExhibit'
  const localized = Model({ name, localization: 'field', schema: {
    title: text({ localized: true }), weight: number({ localized: false }),
  } })
  return withModel(localized, async (api, actor) => {
    const create = weight => api.create({ model: name, locale: 'en', data: { title: 'Source', weight } }, { actor })
    await create(0)
    const selected = await create(1)
    const query = { model: name, locale: 'pl', where: {
      not: { and: [{ $translation: { eq: 'missing' } }, { weight: { eq: 0 } }] },
    } }
    expect((await api.find(query, { actor })).results.map(row => row.id)).toEqual([selected.id])
    expect(await api.count(query, { actor })).toBe(1)
  })
})

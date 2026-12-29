import { expect, test } from 'vite-plus/test'
import { whereFor } from '../src/application/document-api.js'
import { Model, boolean, number, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'exhibit'
const exhibit = Model({ name: model, localization: 'none', schema: {
  title: text({ required: true }), weight: number({ required: false }), retired: boolean(),
} })

test('nested predicates agree for list and count and preserve SQL unknown under NOT', () =>
  customScenario([exhibit], async ({ services: { api } }) => {
    const ids = []
    for (const [title, weight, retired] of [['A', 0, false], ['B', 5, true], ['C', 9, false], ['D', undefined, false]]) {
      const row = await api.create({ model, data: { title, ...(weight !== undefined && { weight }), retired } })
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
      const page = await api.find({ model, where, sort: 'title' })
      expect(page.results.map(row => row.id)).toEqual([ids[0]])
      expect(await api.count({ model, where })).toBe(1)
    }
    expect(await api.count({ model, where: { not: { weight: { eq: 0 } } } })).toBe(2)
    expect(await api.count({ model, where: { weight: { isNull: true } } })).toBe(1)
  }))

test('negating a mixed group retains missing translations selected by a shared field', () => {
  const name = 'localizedExhibit'
  const localized = Model({ name, localization: 'field', schema: {
    title: text({ localized: true }), weight: number({ localized: false }),
  } })
  return customScenario([localized], async ({ services: { api } }) => {
    const create = weight => api.create({ model: name, locale: 'en', data: { title: 'Source', weight } })
    await create(0)
    const selected = await create(1)
    const query = { model: name, locale: 'pl', where: {
      not: { and: [{ $translation: { eq: 'missing' } }, { weight: { eq: 0 } }] },
    } }
    expect((await api.find(query)).results.map(row => row.id)).toEqual([selected.id])
    expect(await api.count(query)).toBe(1)
  })
})

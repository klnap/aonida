import { expect, test } from 'vite-plus/test'
import { Model, text, array } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('advisory findings retain stable row IDs and never prevent writes', () => {
  const name = 'advisory'
  const seen = []
  const schema = Model({ name, localization: 'none', schema: {
    parts: array({ required: false, fields: {
      title: text({ required: false, validate: ({ actor, schema, warning, info }) => schema.superRefine(value => {
        seen.push(actor.id)
        if (value.length > 3) warning('Long title', { key: 'modules.catalog.longTitle', params: { limit: 3 } })
        info('Consider adding a subtitle')
      }) }),
    } }),
  } })
  return customScenario([schema], async ({ services: { api } }) => {
    const saved = await api.create({ model: name, data: { parts: [{ title: 'Book' }] }, context: { actor: { type: 'system', id: 'editor' } } })
    expect(seen).toEqual(['editor'])
    const field = 'parts[' + saved.parts[0].id + '].title'
    const result = await api.inspectQuality({ model: name, id: saved.id, stage: 'draft' })
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ field, severity: 'warning', presentation: { key: 'modules.catalog.longTitle', params: { limit: 3 } } }),
      expect.objectContaining({ field, severity: 'info', message: 'Consider adding a subtitle' }),
    ]))
  })
}, 60000)

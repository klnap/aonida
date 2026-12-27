import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text, computed, reference } from '../src/models/declarations.js'

const content = { public: true }
const field = (path) => ({ op: 'field', path })
const label = (...values) =>
  computed({ content, resultType: 'string', expression: { op: 'concat', values } })
const writer = Model({
  name: 'contributor',
  localization: 'none',
  content,
  schema: {
    first: text({ required: false, content }),
    last: text({ required: false, content }),
    privateNote: text({ required: false }),
    full: label(field('first'), { op: 'literal', value: ' ', valueType: 'string' }, field('last')),
    display: label({ required: false, op: 'literal', value: 'By ', valueType: 'string' }, field('full')),
  },
})
const post = Model({
  name: 'column',
  localization: 'none',
  content,
  schema: {
    lead: reference('contributor', { required: false, content }),
    team: reference('contributor', { required: false, many: true, content }),
  },
})
test(
  'nested computed projections resolve each contributor without exposing inputs or private notes',
  () =>
    customScenario([writer, post], async ({ services: { api, content } }) => {
      const add = (first, last) =>
        api.create({ model: 'contributor', data: { first, last, privateNote: 'internal' } })
      const ada = await add('Ada', 'Lovelace'),
        grace = await add('Grace', 'Hopper')
      const item = await api.create({
        model: 'column',
        data: { lead: ada.id, team: [grace.id, ada.id] },
      })
      const select = { display: true }
      const query = (model, id, select) =>
        content.query({ operation: 'findById', model, id, select })
      expect(await query('contributor', ada.id, select)).toEqual({ display: 'By Ada Lovelace' })
      expect(await query('column', item.id, { lead: select, team: select })).toEqual({
        lead: { display: 'By Ada Lovelace' },
        team: [{ display: 'By Grace Hopper' }, { display: 'By Ada Lovelace' }],
      })
      const grant = (model, paths) => ({
        model,
        locales: '*',
        operations: ['findById'],
        fields: paths.map((path) => ({
          path,
          read: true,
          filter: false,
          sort: false,
          search: false,
        })),
      })
      const scoped = (paths) =>
        content.query(
          { operation: 'findById', model: 'column', id: item.id, select: { lead: select } },
          {
            publishableGrants: [grant('column', ['lead']), grant('contributor', paths)],
          },
        )
      await expect(scoped(['display', 'full', 'first'])).rejects.toMatchObject({
        code: 'INVALID_SELECTION',
      })
      expect(await scoped(['display', 'full', 'first', 'last'])).toEqual({
        lead: { display: 'By Ada Lovelace' },
      })
      await expect(query('column', item.id, { lead: { privateNote: true } })).rejects.toMatchObject(
        { code: 'INVALID_SELECTION' },
      )
    }),
  30000,
)

import { expect, test } from 'vite-plus/test'
import { Model, table } from '../src/models/declarations.js'
import { createTableColumnId, createTableRowId } from '../src/models/identity.js'
import { customScenario } from './testing/management.mjs'

const model = 'comparisons'
const comparisons = Model({
  name: model,
  localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  schema: { grid: table({ required: false, allowedColumnTypes: ['text', 'number'] }) },
})
test(
  'dynamic tables retain stable identities through reorder, failed schema edits, publication and revision restore',
  () =>
    customScenario([comparisons], async ({ services: { api } }) => {
      const title = createTableColumnId(),
        score = createTableColumnId()
      const columns = [
        { id: title, type: 'text', label: 'Name', required: true },
        { id: score, type: 'number', label: 'Points', min: 0, max: 10 },
      ]
      const rows = ['North', 'South'].map((name, index) => ({
        id: createTableRowId(),
        cells: { [title]: name, [score]: index },
      }))
      const original = { columns, rows }
      const created = await api.create({ model, data: { grid: original } })
      const key = { model, id: created.id }
      const revisions = async () =>
        (await api.findRevisions({ ...key, scope: 'document' })).results.map((r) => r.id)
      const initial = await revisions()
      expect(initial).toHaveLength(1)
      const publish = await api.publish({ ...key, expectedVersion: created.version })
      const changed = {
        columns: [columns[1], columns[0]],
        rows: [rows[1], { ...rows[0], cells: { ...rows[0].cells, [score]: 7 } }],
      }
      const edited = await api.update({
        ...key,
        expectedVersion: publish.version,
        data: { grid: changed },
      })
      expect(edited.grid).toEqual(changed)
      const history = await revisions()
      const save = (grid) => api.update({ ...key, expectedVersion: edited.version, data: { grid } })
      for (const grid of [
        { ...changed, columns: [columns[0]] },
        { ...changed, columns: [columns[0], { ...columns[1], max: 5 }] },
        { ...changed, rows: [rows[0], rows[0]] },
        { ...changed, columns: [columns[0], { ...columns[1], type: 'date' }] },
      ])
        await expect(save(grid)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(await revisions()).toEqual(history)
      expect((await api.findById(key)).grid).toEqual(changed)
      const live = () => api.findById({ ...key, stage: 'published' })
      expect((await live()).grid).toEqual(original)
      const restored = await api.restoreRevision({
        ...key,
        revisionId: initial[0],
        expectedVersion: edited.version,
      })
      expect(restored.grid).toEqual(original)
      expect((await api.findById(key)).grid).toEqual(original)
      expect((await live()).grid).toEqual(original)
    }),
  60000,
)

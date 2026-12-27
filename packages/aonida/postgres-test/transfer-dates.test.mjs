import { expect, test } from 'vite-plus/test'
import { Model, date, datetime, boolean, number, json } from '../src/models/declarations.js'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { customScenario } from './testing/management.mjs'

const model = 'appointments'
const appointments = Model({
  name: model,
  localization: 'none',
  schema: { day: date({ required: false }), starts: datetime({ required: false }), amount: number({ required: false }), enabled: boolean({ required: false }), meta: json({ required: false }) },
})
const csv = (day, starts) =>
  new File(['day,starts\n' + day + ',' + starts], 'entries.csv', { type: 'text/csv' })
const config = {
  mode: 'create',
  mapping: ['day', 'starts'].map((field) => ({ field, column: field })),
}
test(
  'tabular transfers reject calendar rollover and ambiguous local timestamps before draft writes',
  () =>
    customScenario(
      [appointments],
      async ({ dashboard, services: { api } }) => {
        const client = await dashboard()
        const day = '2024-02-29'
        const instant = day + 'T01:15:00+02:00'
        for (const file of [
          csv(day, '2025-02-29T10:00:00Z'),
          csv(day, '2024-02-29T10:00:00'),
          csv(day, '2024-02-29T24:00:00Z'),
          csv('02/03/2024', instant),
          csv('2025-02-29T10:00:00Z', instant),
        ]) {
          await expect(client.validateContentTransfer(model, file, config)).rejects.toMatchObject({
            status: 400,
          })
          await expect(client.importContentTransfer(model, file, config)).rejects.toMatchObject({
            status: 400,
          })
        }
        for (const [field, invalid] of [
          ['amount', 'Infinity'],
          ['enabled', 'yes'],
          ['meta', '{invalid'],
        ]) {
          const input = new File([field + '\n' + invalid], 'input.csv', { type: 'text/csv' })
          await expect(
            client.importContentTransfer(model, input, {
              mode: 'create',
              mapping: [{ field, column: field }],
            }),
          ).rejects.toMatchObject({ status: 400, code: 'INVALID_OPERATION' })
        }
        expect((await api.find({ model })).results).toEqual([])
        const file = csv(day, instant)
        expect(await client.validateContentTransfer(model, file, config)).toMatchObject({
          valid: 1,
          creates: 1,
        })
        expect(await client.importContentTransfer(model, file, config)).toMatchObject({
          created: 1,
          failed: 0,
        })
        const { results: docs } = await api.find({ model })
        expect(docs).toMatchObject([{ day }])
        expect(Date.parse(docs[0].starts)).toBe(Date.parse(instant))
      },
      [importExportModule],
    ),
  30000,
)

import { expect, test } from 'vite-plus/test'
import { Model, group, text, number, generated } from '../src/models/declarations.js'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { customScenario } from './testing/management.mjs'

const model = 'brochures'
const brochures = Model({
  name: model,
  localization: 'field',
  schema: {
    info: group({
      required: false,
      fields: {
        code: text({ required: false, localized: false }),
        label: text({ required: false, localized: true }),
        pages: number({ required: false, localized: false }),
        count: generated({
          resultType: 'number',
          expression: { op: 'field', path: 'info.pages' },
          localized: false,
        }),
      },
    }),
  },
})

test(
  'JSON and XLSX keep translated group children separate from common fields in the same group',
  () =>
    customScenario(
      [brochures],
      async ({ dashboard, services: { api } }) => {
        const client = await dashboard()
        const { id, version } = await api.create({
          model,
          locale: 'en',
          data: { info: { code: 'F1', label: 'Guide', pages: 12 } },
        })
        await api.createLocale({ model, expectedVersion: version, id, locale: 'pl', data: { info: { label: 'Poradnik' } } })
        const selection = { scope: 'selected', ids: [id], locales: ['en', 'pl'] }
        const download = (format, fields) =>
          client.exportContentTransfer(model, { ...selection, format, fields })
        const json = await download('json')
        expect(json.count).toBe(1)
        expect(JSON.parse(await json.blob.text()).documents).toEqual([
          {
            model,
            id,
            state: 'draft',
            shared: { info: { code: 'F1', pages: 12 } },
            locales: { en: { info: { label: 'Guide' } }, pl: { info: { label: 'Poradnik' } } },
          },
        ])
        const payload = JSON.parse(await json.blob.text())
        delete payload.documents[0].id
        const archive = new File([JSON.stringify(payload)], 'archive.json', {
          type: 'application/json',
        })
        const config = { mode: 'create' }
        expect(await client.validateContentTransfer(model, archive, config)).toMatchObject({
          valid: 1,
          creates: 1,
        })
        expect(await client.importContentTransfer(model, archive, config)).toMatchObject({
          created: 1,
          failed: 0,
        })
        const copy = (await api.find({ pagination: { total: true }, model, locale: 'pl' })).results.find((doc) => doc.id !== id)
        expect(copy.info).toEqual({ code: 'F1', pages: 12, label: 'Poradnik', count: 12 })
        const xlsx = await download('xlsx', ['info.code', 'info.label'])
        const file = new File([xlsx.blob], xlsx.filename, { type: xlsx.blob.type })
        const inspected = await client.inspectContentTransfer(model, file)
        expect(inspected.items).toBe(2)
        expect(inspected.preview).toEqual(
          expect.arrayContaining([
            { id, locale: 'en', 'info.code': 'F1', 'info.label': 'Guide' },
            { id, locale: 'pl', 'info.code': 'F1', 'info.label': 'Poradnik' },
          ]),
        )
        const workbook = await download('xlsx')
        const upload = new File([workbook.blob], workbook.filename, { type: workbook.blob.type })
        const preview = await client.inspectContentTransfer(model, upload)
        const pl = preview.preview.find((row) => row.locale === 'pl')
        expect(JSON.parse(pl.info)).toEqual({ code: 'F1', pages: 12, label: 'Poradnik' })
        await api.update({ model, atomic: true, id, locale: 'pl', data: { info: { pages: 20, label: 'Nowy' } } })
        const options = { mode: 'update', idColumn: 'id', localeColumn: 'locale' }
        const result = await client.importContentTransfer(model, upload, options)
        expect(result).toMatchObject({ updated: 1, failed: 0 })
        expect((await api.findById({ model, id, locale: 'pl' })).info).toEqual({
          code: 'F1',
          pages: 12,
          label: 'Poradnik',
          count: 12,
        })
        expect((await api.findById({ model, id, locale: 'en' })).info.label).toBe('Guide')
      },
      [importExportModule],
    ),
  120000,
)

test(
  'mapping a whole group rejects unknown or generated children before creating any documents',
  () =>
    customScenario(
      [brochures],
      async ({ dashboard, services: { api } }) => {
        const client = await dashboard()
        const csv = (info) => '"' + JSON.stringify(info).replaceAll('"', '""') + '"'
        const valid = { code: 'A', label: 'News', pages: 8 }
        const options = { mode: 'create', localeColumn: 'locale' }
        for (const extra of [{ count: 999 }, { unregistered: 'ignored' }]) {
          const file = new File(
            ['locale,info\nen,' + csv(valid) + '\npl,' + csv({ ...valid, ...extra })],
            'changes.csv',
            { type: 'text/csv' },
          )
          await expect(client.validateContentTransfer(model, file, options)).rejects.toMatchObject({
            status: 400,
          })
          await expect(client.importContentTransfer(model, file, options)).rejects.toMatchObject({
            status: 400,
          })
          expect((await api.find({ pagination: { total: true }, model, locale: 'en' })).pagination.total.items).toBe(0)
        }
      },
      [importExportModule],
    ),
  120000,
)

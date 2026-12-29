import { expect, test } from 'vite-plus/test'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { scenario } from './testing/management.mjs'

test(
  'CSV rows for a shared identity create one draft and preserve all locale writes in order',
  () =>
    scenario(
      async ({ dashboard, services }) => {
        const client = await dashboard()
        await client.registerLocale({ code: 'nl', label: 'Dutch' })
        const model = 'categories'
        const id = 'doc_01ar8z5nr9rdqag8m75zcdr001'
        const file = (rows) =>
          new File(
            [
              'id,language,identifier,name,slug\n' +
                rows
                  .map(([locale, name, code = 'travel']) =>
                    [id, locale, code, name, name.toLowerCase()].join(','),
                  )
                  .join('\n'),
            ],
            'categories.csv',
            { type: 'text/csv' },
          )
        const config = {
          mode: 'create',
          idColumn: 'id',
          localeColumn: 'language',
          mapping: ['identifier', 'name', 'slug'].map((field) => ({ field, column: field })),
        }
        const rows = [
          ['en', 'Travel'],
          ['pl', 'Podroze'],
          ['nl', 'Reizen'],
        ]
        const read = (locale) => services.api.findById({ model, id, locale, stage: 'draft' })
        for (const invalid of [
          [rows[0], rows[0]],
          [rows[0], ['pl', 'Podroze', 'other']],
        ]) {
          await expect(
            client.importContentTransfer(model, file(invalid), config),
          ).rejects.toMatchObject({ status: 400 })
          expect(await read('en')).toBeNull()
        }
        const result = await client.importContentTransfer(model, file(rows), config)
        expect(result, JSON.stringify(result)).toMatchObject({ created: 1, failed: 0, unknown: 0 })
        for (const [locale, name] of rows)
          expect(await read(locale)).toMatchObject({ id, name, identifier: 'travel' })
        const pending = file([['en', 'Stale', 'replacement'], ['pl', 'Old', 'replacement']])
        const settings = { ...config, mode: 'update' }
        const baseline = await client.validateContentTransfer(model, pending, settings)
        expect(baseline).toMatchObject({ updates: 1, invalid: 0, reviewId: expect.any(String) })
        await client.registerLocale({ code: 'sv', label: 'Swedish' })
        const update = await client.importContentTransfer(
          model,
          file([
            ['sv', 'Resor'],
            ['en', 'Trips'],
          ]),
          { ...config, mode: 'update' },
        )
        expect(update, JSON.stringify(update)).toMatchObject({ updated: 1, failed: 0, unknown: 0 })
        const saved = await read('en')
        const stale = await client.importContentTransfer(model, pending, settings, undefined, undefined, baseline.reviewId)
        expect(stale).toMatchObject({ updated: 0, failed: 1, items: [{ sourceRows: [2, 3], issues: [{ code: 'IMPORT_REVIEW_CONFLICT' }] }] })
        expect(await read('en')).toEqual(saved)
        expect(await read('pl')).toMatchObject({ identifier: 'travel' })
        expect(await read('sv')).toMatchObject({ name: 'Resor' })
        expect(await read('en')).toMatchObject({ name: 'Trips' })
        expect(await read('pl')).toMatchObject({ name: 'Podroze' })
        expect(
          await services.api.findById({ model, id, locale: 'en', stage: 'published' }),
        ).toBeNull()
      },
      [importExportModule],
    ),
  30000,
)

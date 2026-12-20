import { createAppServices } from 'aonida/internal'
import { SQL } from 'bun'
import { createTableColumnId, localStorage, OperationError } from 'aonida'
import { diffContent, equalContent as equalValue } from 'aonida/browser'
import type { JsonValue } from 'aonida'
import { postgres } from 'aonida/database/postgres'
import { config } from '../app.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

/**
 * Focused persistence check against a disposable database: migration readiness, expected-version conflicts under
 * concurrency, and atomic document, revision and outbox persistence. Run with `bun run persistence:check`.
 */
await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const invalidDefaultConfig = {
    ...config,
    models: config.models.map(model => model.id !== 'products' ? model : {
      ...model,
      fields: model.fields.map(field => {
        if (field.type !== 'table' || field.name !== 'materialComposition' || !('columns' in field) || !Array.isArray(field.columns)) return field
        return { ...field, columns: field.columns.map(column => column.name === 'percentage' ? { ...column, defaultValue: 101 } : column) }
      }),
    }),
  }
  try {
    const invalidRuntime = await createAppServices({ ...invalidDefaultConfig, database: postgres({ url, maxConnections: 2 }) })
    await invalidRuntime.close()
    throw new Error('Invalid fixed table default unexpectedly compiled.')
  } catch (error) {
    assert(error instanceof OperationError && error.code === 'INVALID_FIELD', 'fixed table defaults are validated against native constraints during schema registration')
  }

  const tableDiff = diffContent({ fields: [{ name: 'table', type: 'table', localized: false }] },
    { table: { columns: [{ id: 'col_00000000000000000000000000', label: 'A', type: 'text' }, { id: 'col_00000000000000000000000001', label: 'B', type: 'number' }],
      rows: [{ id: 'row_00000000000000000000000000', cells: { col_00000000000000000000000000: 'Cotton', col_00000000000000000000000001: 80 } },
        { id: 'row_00000000000000000000000001', cells: { col_00000000000000000000000000: 'Wool', col_00000000000000000000000001: 20 } }] } },
    { table: { columns: [{ id: 'col_00000000000000000000000001', label: 'B', type: 'number' }, { id: 'col_00000000000000000000000000', label: 'A', type: 'text' }],
      rows: [{ id: 'row_00000000000000000000000001', cells: { col_00000000000000000000000000: 'Wool', col_00000000000000000000000001: 20 } },
        { id: 'row_00000000000000000000000000', cells: { col_00000000000000000000000000: 'Cotton', col_00000000000000000000000001: 80 } }] } }, { stage: 'draft' })
  assert(tableDiff.changes.length === 2 && tableDiff.changes.every(change => change.kind === 'moved'),
    'stable identities classify row and column reordering as moves rather than replacement')
  const folder = new URL('../migrations', import.meta.url).pathname
  const cms = await createAppServices({
    ...config,
    providers: { ...config.providers, storage: { ...config.providers?.storage, media: localStorage({ directory: storageDirectory }) } },
    database: postgres({ url, maxConnections: 6, migrations: { folder } }),
  })
  const sql = new SQL(url, { max: 1 })
  let cmsClosed = false
  try {
    const diagnostics = await cms.diagnostics()
    assert(JSON.stringify(diagnostics).includes('up-to-date'), `migrations are up to date and the CMS reports ready (${JSON.stringify((await cms.ready()))})`)

    const suffix = Date.now().toString(36)
    const created = await cms.api.create({ model: 'articles', locale: 'pl', data: {
      title: `Concurrent ${suffix}`, slug: `concurrent-${suffix}`,
      moduleTable: { rows: [{ cells: { amount: 25 } }] },
    } })
    const moduleTableDocument = await cms.api.findById({ model: 'articles', id: created.id, locale: 'pl' })
    const moduleTable = moduleTableDocument?.moduleTable as unknown as { rows: { id: string; cells: Record<string, unknown> }[] }
    assert(moduleTable.rows[0]?.id.startsWith('row_') && moduleTable.rows[0]?.cells.amount === 25,
      'an independent consumer module can compose, persist, and validate a native table field')
    const version = created.version as number
    const write = (index: number) => cms.api.update({ model: 'articles', id: created.id, locale: 'pl', expectedVersion: version, data: { title: `Writer ${index}` } })
    const attempts = await Promise.allSettled([1, 2, 3, 4, 5].map(write))
    assert(attempts.filter(result => result.status === 'fulfilled').length === 1, 'one writer commits before any retry')
    // A fail-fast reference lock can reject an edit before the version check.
    // Retry that exact stale request after the winner commits and verify the version conflict.
    for (const [index, attempt] of attempts.entries()) {
      if (attempt.status === 'rejected' && attempt.reason instanceof Error && (attempt.reason as OperationError).code === 'REFERENCE_BUSY') {
        attempts[index] = (await Promise.allSettled([write(index + 1)]))[0]!
      }
    }
    const won = attempts.filter(attempt => attempt.status === 'fulfilled')
    const lost = attempts.filter((attempt): attempt is PromiseRejectedResult => attempt.status === 'rejected')
    assert(won.length === 1, `exactly one concurrent writer wins (got ${won.length})`)
    assert(lost.every(attempt => attempt.reason instanceof Error && (attempt.reason as OperationError).code === 'CONCURRENCY_CONFLICT'),
      `every other writer receives CONCURRENCY_CONFLICT (${lost.map(attempt => attempt.reason instanceof Error ? `${attempt.reason.name} (${String((attempt.reason as OperationError).code)}): ${attempt.reason.message}` : String(attempt.reason)).join('; ')})`)
    const stored = await cms.api.findById({ model: 'articles', id: created.id, locale: 'pl' })
    assert(stored !== null && stored.version === version + 1, 'the document version advanced exactly once')

    const published = await cms.api.publish({ model: 'articles', id: created.id, locale: 'pl', expectedVersion: stored!.version as number })
    const revisions = await cms.api.findRevisions({ model: 'articles', id: created.id, locale: 'pl', pagination: { limit: 10, total: true } })
    assert(exactItems(revisions) >= 1 && published !== null, 'publication wrote a revision')
    const rows = await sql.unsafe(`SELECT count(*)::int AS n FROM articles WHERE published_at IS NOT NULL AND id = $1`, [created.id]) as { n: number }[]
    assert(rows[0]!.n === 1, 'publication wrote the published snapshot')

    const tableSuffix = Date.now().toString(36)
    const specificationColumnIds = Array.from({ length: 8 }, () => createTableColumnId())
    const tableDocument = await cms.api.create({ model: 'products', locale: 'pl', data: {
      title: `Table fixture ${tableSuffix}`, slug: `table-fixture-${tableSuffix}`, price: 12.5,
      sizeChart: { rows: [{ cells: { size: 'M', width: 42 } }] },
      materialComposition: { rows: [{ cells: { material: 'Cotton', percentage: 80 } }] },
      specifications: {
        columns: [
          { id: specificationColumnIds[0]!, label: 'Material', type: 'text' },
          { id: specificationColumnIds[1]!, label: 'Notes', type: 'textarea' },
          { id: specificationColumnIds[2]!, label: 'Percentage', type: 'number', min: 0, max: 100 },
          { id: specificationColumnIds[3]!, label: 'Certified', type: 'checkbox' },
          { id: specificationColumnIds[4]!, label: 'Origin', type: 'select', options: [{ value: 'pl', label: 'Poland' }, { value: 'it', label: 'Italy' }] },
          { id: specificationColumnIds[5]!, label: 'Verified', type: 'date' },
          { id: specificationColumnIds[6]!, label: 'Last checked', type: 'datetime' },
          { id: specificationColumnIds[7]!, label: 'Source', type: 'link' },
        ],
        rows: [{ cells: {
          [specificationColumnIds[0]!]: 'Cotton', [specificationColumnIds[1]!]: 'Natural fiber', [specificationColumnIds[2]!]: 80,
          [specificationColumnIds[3]!]: true, [specificationColumnIds[4]!]: 'pl', [specificationColumnIds[5]!]: '2026-12-01',
          [specificationColumnIds[6]!]: '2026-12-01T10:30:00.000Z', [specificationColumnIds[7]!]: 'https://example.test/materials/cotton',
        } }],
      },
    } })
    await cms.api.createLocale({ model: 'products', id: tableDocument.id, locale: 'en', expectedVersion: tableDocument.version!,
      data: { title: `Table fixture EN ${tableSuffix}`, slug: `table-fixture-en-${tableSuffix}` } })
    let tableValue = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
    const chart = tableValue?.sizeChart as unknown as { rows: { id: string; cells: Record<string, unknown> }[] }
    const composition = tableValue?.materialComposition as unknown as { rows: { id: string; cells: Record<string, unknown> }[] }
    const specifications = tableValue?.specifications as unknown as { columns: { id: string; label: string; type: string }[]; rows: { id: string; cells: Record<string, unknown> }[] }
    assert(chart.rows[0]?.id.startsWith('row_') && chart.rows[0]?.cells.size === 'M' && chart.rows[0]?.cells.width === 42,
      'localized fixed typed table values and stable row identities survive document persistence')
    assert(composition.rows[0]?.cells.material === 'Cotton' && composition.rows[0]?.cells.percentage === 80 && composition.rows[0]?.cells.origin === 'Unknown',
      'shared fixed table values apply native typed column defaults during document creation')
    assert(specifications.columns.length === 8 && specifications.columns[0]?.id.startsWith('col_') && specifications.columns[0]?.label === 'Material' && specifications.rows[0]?.id.startsWith('row_') &&
      specifications.rows[0]?.cells[specificationColumnIds[0]!] === 'Cotton' && specifications.rows[0]?.cells[specificationColumnIds[1]!] === 'Natural fiber' &&
      specifications.rows[0]?.cells[specificationColumnIds[2]!] === 80 && specifications.rows[0]?.cells[specificationColumnIds[3]!] === true &&
      specifications.rows[0]?.cells[specificationColumnIds[4]!] === 'pl' && specifications.rows[0]?.cells[specificationColumnIds[5]!] === '2026-12-01' &&
      specifications.rows[0]?.cells[specificationColumnIds[6]!] === '2026-12-01T10:30:00.000Z' && specifications.rows[0]?.cells[specificationColumnIds[7]!] === 'https://example.test/materials/cotton',
      'dynamic native column and row identities preserve all supported typed values in PostgreSQL')
    const englishTableDocument = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'en' })
    const englishSpecifications = englishTableDocument?.specifications as unknown as { columns: { id: string }[]; rows: { id: string }[] }
    assert(englishSpecifications.columns[0]?.id === specifications.columns[0]?.id && englishTableDocument?.sizeChart == null,
      'shared dynamic table schema and rows carry across locales while localized fixed table values remain locale-owned')
    const persistedTables = await sql.unsafe(`SELECT snapshot->'specifications' AS specifications, snapshot->'sizeChart' AS size_chart FROM products_revisions WHERE document_id = $1 AND locale = 'pl' AND status = 'draft'`, [tableDocument.id]) as { size_chart: unknown; specifications: unknown }[]
    assert((persistedTables[0]?.size_chart as { rows: unknown[] }).rows.length === 1 && (persistedTables[0]?.specifications as { columns: unknown[] }).columns.length === 8,
      'PostgreSQL stores the shared dynamic table and localized fixed table in their native JSONB scopes')
    const importExport = cms.importExport
    if (!importExport) throw new Error('Import/export did not register in the Playground.')
    const authorization = { assertModel() {}, assertDocument() {}, assertFields() {} }
    for (const format of ['json', 'csv', 'xlsx'] as const) {
      const file = await importExport.exportFile({ model: 'products', locale: 'pl', format, ids: [tableDocument.id],
        fields: ['specifications', 'sizeChart'], authorization })
      const before = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
      const result = await importExport.importFile({ bytes: file.bytes, filename: file.filename, model: 'products', mode: 'update',
        ...(format === 'json' ? {} : { mapping: [{ column: 'specifications', field: 'specifications' }, { column: 'sizeChart', field: 'sizeChart' }],
          idColumn: 'id', localeColumn: 'locale' }), authorization })
      const after = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
      assert(result.updated === 1 && equalValue(before?.sizeChart, after?.sizeChart) && equalValue(before?.specifications, after?.specifications),
        `native fixed and dynamic table values and stable identities round-trip through ${format}`)
    }
    tableValue = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
    await expectRejected(() => cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: tableValue!.version!,
      data: { specifications: {
        ...specifications,
        columns: specifications.columns.map((column, index) => index === 0 ? { ...column, type: 'number' } : column),
        rows: [{ id: specifications.rows[0]!.id, cells: { [specifications.columns[0]!.id]: 'Cotton' } }, ...specifications.rows.slice(1)],
      } as unknown as JsonValue } }), 'dynamic table rejects incompatible cell data without coercion')
    await expectRejected(() => cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: tableValue!.version!,
      data: { specifications: { ...specifications, columns: specifications.columns.map((column, index) => index === 0 ? { ...column, type: 'richText' } : column) } as unknown as JsonValue } }),
    'dynamic tables reject unsupported non-native column types')
    await rejectTableCell(cms, tableDocument.id, tableValue!.version!, specifications, 2, 101, 'dynamic numeric constraints reject an out-of-range value')
    await rejectTableCell(cms, tableDocument.id, tableValue!.version!, specifications, 3, 'yes', 'checkbox columns reject non-boolean values')
    await rejectTableCell(cms, tableDocument.id, tableValue!.version!, specifications, 4, 'de', 'select columns reject values outside their configured options')
    await rejectTableCell(cms, tableDocument.id, tableValue!.version!, specifications, 5, '2026-02-30', 'date columns reject invalid calendar dates')
    await rejectTableCell(cms, tableDocument.id, tableValue!.version!, specifications, 6, '2026-12-01T10:30:00', 'datetime columns require a valid timezone-qualified value')
    await rejectTableCell(cms, tableDocument.id, tableValue!.version!, specifications, 7, 'javascript:alert(1)', 'link columns reject unsafe URL schemes')
    await expectRejected(() => cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: tableValue!.version!,
      data: { sizeChart: { rows: [{ id: chart.rows[0]!.id, cells: { width: 42, length: 60 } }] } } }),
    'required fixed table cells cannot be omitted')
    const nullableTable = await cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: tableValue!.version!,
      data: { sizeChart: { rows: [{ id: chart.rows[0]!.id, cells: { size: 'M', width: null, length: 60 } }] } } })
    assert((nullableTable.sizeChart as { rows: { cells: Record<string, unknown> }[] }).rows[0]?.cells.width === null,
      'optional typed cells preserve explicit null values')
    tableValue = await cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: nullableTable.version!,
      data: { sizeChart: { rows: [{ id: chart.rows[0]!.id, cells: { size: 'M', width: 42, length: 60 } }] } } })
    await cms.api.publish({ model: 'products', id: tableDocument.id, locale: 'pl', includeShared: true, expectedVersion: tableValue!.version as number })
    const publicRuntime = await createAppServices({ ...config, database: postgres({ url, maxConnections: 2 }) })
    try {
      const publicResult = await publicRuntime.content.query({ operation: 'findById', model: 'products', id: tableDocument.id,
        locale: 'pl', select: { specifications: true } }) as { specifications?: { columns: { id: string }[]; rows: { cells: Record<string, unknown> }[] } }
      const publicTable = publicResult.specifications
      assert(publicTable?.columns.length === 8 && publicTable.rows[0]?.cells[publicTable.columns[2]!.id] === 80 && publicTable.rows[0]?.cells[publicTable.columns[3]!.id] === true,
        'Content API serializes all supported dynamic cell types without coercion')
      const fixedResult = await publicRuntime.content.query({ operation: 'findById', model: 'products', id: tableDocument.id,
        locale: 'pl', select: { sizeChart: true } }) as { sizeChart?: { columns: { name: string; type: string }[]; rows: { cells: Record<string, unknown> }[] } }
      assert(fixedResult.sizeChart?.columns[0]?.name === 'size' && fixedResult.sizeChart.rows[0]?.cells.width === 42,
        'Content API includes fixed column contracts and preserves typed cells')
      await expectRejected(() => publicRuntime.content.query({ operation: 'findById', model: 'products', id: tableDocument.id,
        locale: 'pl', select: { specifications: { columns: true } } } as never), 'Content API rejects unsupported nested table projection')
    } finally { await publicRuntime.close() }
    const publishedDraft = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
    const tableHistory = await cms.api.findRevisions({ model: 'products', id: tableDocument.id, locale: 'pl', pagination: { limit: 10, total: true } })
    const publishedRevision = tableHistory.results[0]
    const nextVersion = await cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: publishedDraft!.version as number,
      data: { specifications: { ...specifications, columns: [...specifications.columns, { id: createTableColumnId(), label: 'Origin', type: 'text' }] } as unknown as JsonValue } })
    const tableActivity = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'products', resourceId: tableDocument.id, pagination: { limit: 10, total: true } })
    assert(JSON.stringify(tableActivity.results).includes('tableColumn'), 'schema-aware activity diff identifies dynamic column changes')
    const publishedTable = await sql.unsafe(`SELECT specifications FROM products WHERE published_at IS NOT NULL AND id = $1`, [tableDocument.id]) as { specifications: unknown }[]
    assert((publishedTable[0]?.specifications as { columns: unknown[] }).columns.length === 8,
      'publishing preserves the published dynamic table representation')
    assert(nextVersion.version === publishedDraft!.version! + 1, 'draft table changes advance the ordinary document lifecycle version')
    assert(publishedRevision, 'publishing records a complete table revision')
    const restoredTable = await cms.api.restoreRevision({ model: 'products', id: tableDocument.id, revisionId: publishedRevision.id,
      locale: 'pl', includeShared: true, expectedVersion: nextVersion.version! })
    assert((restoredTable.specifications as unknown as { columns: unknown[] }).columns.length === 8,
      'revision restore revalidates and restores the historical dynamic table schema')
    await expectRejected(() => cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: restoredTable.version!,
      data: { sizeChart: { rows: [{ id: 'row_00000000000000000000000000', cells: { size: 'L', width: 'wide' } }] } } }), 'invalid fixed table cell types are rejected')

    const nestedIds = Array.from({ length: 2 }, () => createTableColumnId())
    const nestedDocument = await cms.api.create({ model: 'products', locale: 'pl', data: {
      title: `Nested tables ${tableSuffix}`, slug: `nested-tables-${tableSuffix}`, price: 5,
      tableGroup: { contents: { rows: [{ cells: { label: 'Shared', quantity: 2 } }] } },
      tableRows: [{ label: 'Polski', contents: { rows: [{ cells: { label: 'Polish item', quantity: 3 } }] } }],
      tableBlocks: [{ type: 'table-content', contents: {
        columns: [{ id: nestedIds[0]!, label: 'Label', type: 'text' }, { id: nestedIds[1]!, label: 'Quantity', type: 'number', min: 0 }],
        rows: [{ cells: { [nestedIds[0]!]: 'Polish block', [nestedIds[1]!]: 4 } }],
      } }],
    } })
    await cms.api.createLocale({ model: 'products', id: nestedDocument.id, locale: 'en', expectedVersion: nestedDocument.version!, data: {
      title: `Nested tables EN ${tableSuffix}`, slug: `nested-tables-en-${tableSuffix}`,
      tableRows: [{ label: 'English', contents: { rows: [{ cells: { label: 'English item', quantity: 7 } }] } }],
      tableBlocks: [{ type: 'table-content', contents: {
        columns: [{ id: nestedIds[0]!, label: 'Label', type: 'text' }, { id: nestedIds[1]!, label: 'Quantity', type: 'number', min: 0 }],
        rows: [{ cells: { [nestedIds[0]!]: 'English block', [nestedIds[1]!]: 8 } }],
      } }],
    } })
    const nestedPolish = await cms.api.findById({ model: 'products', id: nestedDocument.id, locale: 'pl' })
    const nestedEnglish = await cms.api.findById({ model: 'products', id: nestedDocument.id, locale: 'en' })
    const groupTable = nestedPolish?.tableGroup as unknown as { contents: { rows: { id: string; cells: Record<string, unknown> }[] } }
    const polishArray = nestedPolish?.tableRows as unknown as { id: string; label: string; contents: { rows: { id: string; cells: Record<string, unknown> }[] } }[]
    const polishBlocks = nestedPolish?.tableBlocks as unknown as { id: string; type: string; contents: { columns: { id: string }[]; rows: { id: string; cells: Record<string, unknown> }[] } }[]
    const englishArray = nestedEnglish?.tableRows as unknown as { label: string; contents: { rows: { cells: Record<string, unknown> }[] } }[]
    const englishBlocks = nestedEnglish?.tableBlocks as unknown as { type: string; contents: { rows: { cells: Record<string, unknown> }[] } }[]
    assert(groupTable.contents.rows[0]?.id.startsWith('row_') && groupTable.contents.rows[0]?.cells.quantity === 2 &&
      polishArray[0]?.id.startsWith('itm_') && polishArray[0].contents.rows[0]?.id.startsWith('row_') && polishArray[0].contents.rows[0]?.cells.quantity === 3 &&
      polishBlocks[0]?.id.startsWith('blk_') && polishBlocks[0].contents.rows[0]?.id.startsWith('row_') && polishBlocks[0].contents.rows[0]?.cells[nestedIds[1]!] === 4,
      'nested fixed and dynamic tables persist with stable group, array, block, row and column identities')
    assert(englishArray[0]?.label === 'English' && englishArray[0].contents.rows[0]?.cells.label === 'English item' &&
      englishBlocks[0]?.contents.rows[0]?.cells[nestedIds[0]!] === 'English block' &&
      (nestedEnglish?.tableGroup as typeof groupTable).contents.rows[0]?.cells.label === 'Shared',
      'localized array and block table values remain independent while shared group table values carry across locales')
    await expectRejected(() => cms.api.update({ model: 'products', id: nestedDocument.id, locale: 'pl', expectedVersion: nestedEnglish!.version!,
      data: { tableRows: [{ id: polishArray[0]!.id, label: 'Polski', contents: { rows: [{ id: polishArray[0]!.contents.rows[0]!.id, cells: { label: 'Bad', quantity: -1 } }] } }] } }),
    'native constraints reject invalid table cells inside array items')

    const prePublishVersion = (await cms.api.findById({ model: 'products', id: nestedDocument.id, locale: 'en' }))!.version as number
    const publishedPolish = await cms.api.publish({ model: 'products', id: nestedDocument.id, locale: 'pl', includeShared: true, expectedVersion: prePublishVersion })
    const publishedEnglish = await cms.api.publish({ model: 'products', id: nestedDocument.id, locale: 'en', expectedVersion: publishedPolish!.version as number })
    assert(publishedEnglish !== null, 'nested table values publish independently for each locale')
    const nestedPublishedRows = await sql.unsafe(`SELECT p.table_group_contents, l.table_rows, l.table_blocks FROM products p JOIN products_locales l ON l.parent_id = p.id WHERE p.published_at IS NOT NULL AND l.published_at IS NOT NULL AND p.id = $1 AND l.locale = 'pl'`, [nestedDocument.id]) as { table_group_contents: unknown; table_rows: unknown; table_blocks: unknown }[]
    assert((nestedPublishedRows[0]?.table_group_contents as { rows: unknown[] }).rows.length === 1 &&
      (nestedPublishedRows[0]?.table_rows as unknown[]).length === 1 && (nestedPublishedRows[0]?.table_blocks as unknown[]).length === 1,
      'publication stores nested table containers in their shared and localized JSONB scopes')
    const nestedLocaleHistory = await cms.api.findRevisions({ model: 'products', id: nestedDocument.id, locale: 'pl', pagination: { limit: 10, total: true } })
    const nestedLocaleRevision = nestedLocaleHistory.results[0]
    if (!nestedLocaleRevision) throw new Error('Nested table publication did not create a complete revision.')
    const nestedPublicRuntime = await createAppServices({ ...config, database: postgres({ url, maxConnections: 2 }) })
    try {
      const nestedPublic = await nestedPublicRuntime.content.query({ operation: 'findById', model: 'products', id: nestedDocument.id, locale: 'pl', select: {
        tableGroup: { contents: true }, tableRows: { label: true, contents: true }, tableBlocks: { $on: { 'table-content': { contents: true } } },
      } }) as { tableGroup?: typeof groupTable; tableRows?: typeof polishArray; tableBlocks?: typeof polishBlocks }
      assert(nestedPublic.tableGroup?.contents.rows[0]?.cells.quantity === 2 && nestedPublic.tableRows?.[0]?.contents.rows[0]?.cells.label === 'Polish item' &&
        nestedPublic.tableBlocks?.[0]?.contents.rows[0]?.cells[nestedIds[1]!] === 4,
        'Content API projects complete nested table values through groups, arrays and block selections')
    } finally { await nestedPublicRuntime.close() }
    const changedNested = await cms.api.update({ model: 'products', id: nestedDocument.id, locale: 'pl', expectedVersion: publishedEnglish!.version as number,
      data: { tableRows: [{ id: polishArray[0]!.id, label: 'Changed', contents: polishArray[0]!.contents }],
        tableBlocks: [{ id: polishBlocks[0]!.id, type: 'table-content', contents: { ...polishBlocks[0]!.contents, rows: [{ ...polishBlocks[0]!.contents.rows[0]!, cells: { ...polishBlocks[0]!.contents.rows[0]!.cells, [nestedIds[1]!]: 99 } }] } }] } as unknown as Record<string, JsonValue> })
    assert(changedNested.version !== publishedEnglish!.version, 'draft nested table edits advance the containing document version')
    const restoredNested = await cms.api.restoreRevision({ model: 'products', id: nestedDocument.id, revisionId: nestedLocaleRevision.id,
      locale: 'pl', expectedVersion: changedNested.version as number })
    const restoredNestedLocale = restoredNested as unknown as { tableRows: typeof polishArray; tableBlocks: typeof polishBlocks }
    assert(restoredNestedLocale.tableRows[0]?.contents.rows[0]?.cells.quantity === 3 && restoredNestedLocale.tableBlocks[0]?.contents.rows[0]?.cells[nestedIds[1]!] === 4,
      'localized revision restore revalidates nested table values')
    const currentNested = await cms.api.findById({ model: 'products', id: nestedDocument.id, locale: 'pl' })
    const changedShared = await cms.api.update({ model: 'products', id: nestedDocument.id, locale: 'pl', expectedVersion: currentNested!.version as number,
      data: { tableGroup: { contents: { rows: [{ id: groupTable.contents.rows[0]!.id, cells: { label: 'Changed shared', quantity: 10 } }] } } } as unknown as Record<string, JsonValue> })
    const restoredShared = await cms.api.restoreRevision({ model: 'products', id: nestedDocument.id, revisionId: nestedLocaleRevision.id,
      locale: 'pl', includeShared: true, expectedVersion: changedShared.version as number })
    const restoredGroup = restoredShared as unknown as { tableGroup: typeof groupTable }
    assert(restoredGroup.tableGroup.contents.rows[0]?.cells.quantity === 2, 'shared revision restore revalidates nested group table values')

    const smallTableValue = { rows: [{ cells: { size: 'M', width: 42, length: 60 } }] }
    const smallStarted = performance.now()
    const small = await cms.api.create({ model: 'products', locale: 'pl', data: {
      title: `Small table ${tableSuffix}`, slug: `small-table-${tableSuffix}`, price: 4.5, sizeChart: smallTableValue,
    } })
    await cms.api.findById({ model: 'products', id: small.id, locale: 'pl' })
    const smallElapsed = performance.now() - smallStarted
    console.log(`Small table measurement: 1 row × 3 columns, ${Buffer.byteLength(JSON.stringify(smallTableValue), 'utf8')} serialized bytes, ${smallElapsed.toFixed(1)} ms create-and-read.`)

    const largeColumns = Array.from({ length: 12 }, (_, index) => ({ id: createTableColumnId(), label: `Property ${index + 1}`, type: 'text' }))
    const largeRows = Array.from({ length: 100 }, (_, row) => ({ cells: Object.fromEntries(largeColumns.map((column, index) => [column.id, `Value ${row + 1}-${index + 1}`])) }))
    const started = performance.now()
    const large = await cms.api.create({ model: 'products', locale: 'pl', data: {
      title: `Large table ${tableSuffix}`, slug: `large-table-${tableSuffix}`, price: 9.5,
      specifications: { columns: largeColumns, rows: largeRows },
    } })
    const elapsed = performance.now() - started
    const largeTable = large.specifications as unknown as { rows: { cells: Record<string, unknown> }[] }
    const persistedCellCount = largeTable.rows.reduce((count, row) => count + Object.keys(row.cells).length, 0)
    const payloadBytes = Buffer.byteLength(JSON.stringify(large.specifications), 'utf8')
    assert(persistedCellCount === 1_200, 'a representative 100 × 12 table persists all 1,200 typed cells')
    console.log(`Table fixture measurement: ${persistedCellCount} cells, ${payloadBytes} serialized bytes, ${elapsed.toFixed(1)} ms create-and-read.`)

    const operations = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: created.id, pagination: { limit: 20, total: true } })
    assert(exactItems(operations) >= 3, 'the operation ledger recorded create, update and publish')
    await cms.close()
    cmsClosed = true
    const restartedCMS = await createAppServices({ ...config, database: postgres({ url }), providers: { ...config.providers, storage: { ...config.providers?.storage, media: localStorage({ directory: storageDirectory }) } } })
    try {
      const restoredAfterRestart = await restartedCMS.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
      const tableAfterRestart = restoredAfterRestart?.specifications as unknown as { columns: { id: string }[]; rows: { id: string }[] }
      assert(tableAfterRestart.columns.length === 8 && tableAfterRestart.rows.every(row => row.id.startsWith('row_')),
        'persisted dynamic table values and stable identities survive an application restart')
    } finally { await restartedCMS.close() }
    console.log('Persistence check passed.')
  } finally {
    await sql.close()
    if (!cmsClosed) await cms.close()
  }
})

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Persistence check failed: ${message}`)
  console.log(`ok - ${message}`)
}

async function expectRejected(operation: () => Promise<unknown>, message: string): Promise<void> {
  try { await operation() }
  catch { console.log(`ok - ${message}`); return }
  throw new Error(`Persistence check failed: ${message}`)
}

async function rejectTableCell(
  cms: Awaited<ReturnType<typeof createAppServices>>,
  id: string,
  version: number,
  table: { columns: { id: string }[]; rows: { id: string; cells: Record<string, unknown> }[] },
  columnIndex: number,
  value: unknown,
  message: string,
): Promise<void> {
  const column = table.columns[columnIndex]
  const row = table.rows[0]
  if (!column || !row) throw new Error('Invalid table acceptance fixture.')
  await expectRejected(() => cms.api.update({ model: 'products', id, locale: 'pl', expectedVersion: version,
    data: { specifications: { ...table, rows: table.rows.map((item, index) => index === 0 ? { ...item, cells: { ...item.cells, [column.id]: value } } : item) } as unknown as JsonValue } }), message)
}

function exactItems(page: { pagination: false | { total?: { items: number } } }): number {
  if (!page.pagination || !page.pagination.total) throw new Error('Expected an exact total.')
  return page.pagination.total.items
}

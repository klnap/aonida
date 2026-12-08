import { SQL } from 'bun'
import { createCMS, createRuntime, createTableColumnId, localStorage, OperationError } from '@aonida/cms'
import { diffContent } from '@aonida/cms/browser'
import type { JsonValue } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../aonida.config.js'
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
    const invalidRuntime = await createRuntime({ ...invalidDefaultConfig, database: postgres({ url, maxConnections: 2 }) })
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
  const cms = await createCMS({
    ...config,
    storage: [localStorage({ directory: storageDirectory })],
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
    const attempts = await Promise.allSettled([1, 2, 3, 4, 5].map(index => cms.api.update({ model: 'articles', id: created.id, locale: 'pl', expectedVersion: version, data: { title: `Writer ${index}` } })))
    const won = attempts.filter(attempt => attempt.status === 'fulfilled')
    const lost = attempts.filter((attempt): attempt is PromiseRejectedResult => attempt.status === 'rejected')
    assert(won.length === 1, `exactly one concurrent writer wins (got ${won.length})`)
    assert(lost.every(attempt => attempt.reason instanceof OperationError && attempt.reason.code === 'CONCURRENCY_CONFLICT'), 'every other writer receives CONCURRENCY_CONFLICT')
    const stored = await cms.api.findById({ model: 'articles', id: created.id, locale: 'pl' })
    assert(stored !== null && stored.version === version + 1, 'the document version advanced exactly once')

    const published = await cms.api.publish({ model: 'articles', id: created.id, locale: 'pl', expectedVersion: stored!.version as number })
    const revisions = await cms.api.findRevisions({ model: 'articles', id: created.id, locale: 'pl', limit: 10 })
    assert(revisions.totalDocs >= 1 && published !== null, 'publication wrote a revision')
    const rows = await sql.unsafe(`SELECT count(*)::int AS n FROM articles_published WHERE id = $1`, [created.id]) as { n: number }[]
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
    assert(specifications.columns.length === 8 && specifications.columns[0]?.id.startsWith('col_') && specifications.rows[0]?.id.startsWith('row_') &&
      specifications.rows[0]?.cells[specificationColumnIds[0]!] === 'Cotton' && specifications.rows[0]?.cells[specificationColumnIds[1]!] === 'Natural fiber' &&
      specifications.rows[0]?.cells[specificationColumnIds[2]!] === 80 && specifications.rows[0]?.cells[specificationColumnIds[3]!] === true &&
      specifications.rows[0]?.cells[specificationColumnIds[4]!] === 'pl' && specifications.rows[0]?.cells[specificationColumnIds[5]!] === '2026-12-01' &&
      specifications.rows[0]?.cells[specificationColumnIds[6]!] === '2026-12-01T10:30:00.000Z' && specifications.rows[0]?.cells[specificationColumnIds[7]!] === 'https://example.test/materials/cotton',
      'dynamic native column and row identities preserve all supported typed values in PostgreSQL')
    const englishTableDocument = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'en' })
    const englishSpecifications = englishTableDocument?.specifications as unknown as { columns: { id: string }[]; rows: { id: string }[] }
    assert(englishSpecifications.columns[0]?.id === specifications.columns[0]?.id && englishTableDocument?.sizeChart == null,
      'shared dynamic table schema and rows carry across locales while localized fixed table values remain locale-owned')
    const persistedTables = await sql.unsafe(`SELECT p.specifications, l.size_chart FROM products p JOIN products_locales l ON l.parent_id = p.id WHERE p.id = $1 AND l.locale = 'pl'`, [tableDocument.id]) as { size_chart: unknown; specifications: unknown }[]
    assert((persistedTables[0]?.size_chart as { rows: unknown[] }).rows.length === 1 && (persistedTables[0]?.specifications as { columns: unknown[] }).columns.length === 8,
      'PostgreSQL stores the shared dynamic table and localized fixed table in their native JSONB scopes')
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
    const publicRuntime = await createRuntime({ ...config, database: postgres({ url, maxConnections: 2 }) })
    try {
      const publicResult = await publicRuntime.content.query({ operation: 'findById', collection: 'products', id: tableDocument.id,
        locale: 'pl', select: { specifications: true } }) as { specifications?: { columns: { id: string }[]; rows: { cells: Record<string, unknown> }[] } }
      const publicTable = publicResult.specifications
      assert(publicTable?.columns.length === 8 && publicTable.rows[0]?.cells[publicTable.columns[2]!.id] === 80 && publicTable.rows[0]?.cells[publicTable.columns[3]!.id] === true,
        'Content API serializes all supported dynamic cell types without coercion')
      const fixedResult = await publicRuntime.content.query({ operation: 'findById', collection: 'products', id: tableDocument.id,
        locale: 'pl', select: { sizeChart: true } }) as { sizeChart?: { columns: { name: string; type: string }[]; rows: { cells: Record<string, unknown> }[] } }
      assert(fixedResult.sizeChart?.columns[0]?.name === 'size' && fixedResult.sizeChart.rows[0]?.cells.width === 42,
        'Content API includes fixed column contracts and preserves typed cells')
      await expectRejected(() => publicRuntime.content.query({ operation: 'findById', collection: 'products', id: tableDocument.id,
        locale: 'pl', select: { specifications: { columns: true } } } as never), 'Content API rejects unsupported nested table projection')
    } finally { await publicRuntime.close() }
    const publishedDraft = await cms.api.findById({ model: 'products', id: tableDocument.id, locale: 'pl' })
    const sharedHistory = await cms.api.findRevisions({ model: 'products', id: tableDocument.id, scope: 'shared', limit: 10 })
    const publishedSharedRevision = sharedHistory.docs[0]
    const nextVersion = await cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: publishedDraft!.version as number,
      data: { specifications: { ...specifications, columns: [...specifications.columns, { id: createTableColumnId(), label: 'Origin', type: 'text' }] } as unknown as JsonValue } })
    const tableActivity = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'products', resourceId: tableDocument.id, limit: 10 })
    assert(JSON.stringify(tableActivity.docs).includes('tableColumn'), 'schema-aware activity diff identifies dynamic column changes')
    const publishedTable = await sql.unsafe(`SELECT specifications FROM products_published WHERE id = $1`, [tableDocument.id]) as { specifications: unknown }[]
    assert((publishedTable[0]?.specifications as { columns: unknown[] }).columns.length === 8,
      'publishing preserves the published dynamic table representation')
    assert(nextVersion.version === publishedDraft!.version! + 1, 'draft table changes advance the ordinary document lifecycle version')
    assert(publishedSharedRevision, 'publishing records a shared table revision')
    const restoredTable = await cms.api.restoreRevision({ model: 'products', id: tableDocument.id, revisionId: publishedSharedRevision.id,
      includeShared: true, expectedVersion: nextVersion.version! })
    assert((restoredTable.specifications as unknown as { columns: unknown[] }).columns.length === 8,
      'revision restore revalidates and restores the historical dynamic table schema')
    await expectRejected(() => cms.api.update({ model: 'products', id: tableDocument.id, locale: 'pl', expectedVersion: restoredTable.version!,
      data: { sizeChart: { rows: [{ id: 'row_00000000000000000000000000', cells: { size: 'L', width: 'wide' } }] } } }), 'invalid fixed table cell types are rejected')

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

    const operations = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: created.id, limit: 20 })
    assert(operations.totalDocs >= 3, 'the operation ledger recorded create, update and publish')
    await cms.close()
    cmsClosed = true
    const restartedCMS = await createCMS({ ...config, database: postgres({ url }), storage: [localStorage({ directory: storageDirectory })] })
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
  cms: Awaited<ReturnType<typeof createCMS>>,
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

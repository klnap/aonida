import { compileLifecycle } from 'aonida/models/lifecycle'
import { describe, expect, test } from 'vite-plus/test'
import { executeImport, exportContent, parseImportExportJson, parseImportExportCsv, serializeImportExportJson, serializeImportExportCsv } from './content-transfer.js'
import { createImportExportAPI } from './content-transfer.js'
import { splitAndValidateDocument } from '../content/validation.js'
import { RichTextFeatureRegistry } from '../content/rich-text/features.js'
import { writeXlsx } from 'openjsxl'
import { readFile } from 'node:fs/promises'

describe('content transfer formats', () => {
  test('preserves canonical JSON null, empty, zero, false and exact numeric strings', () => {
    const file = parseImportExportJson('{"format":"aonida-content","version":1,"documents":[{"model":"article","id":"doc_123","data":{"nil":null,"empty":"","list":[],"zero":0,"false":false,"large":"900719925474099312345"}}]}')
    expect(parseImportExportJson(serializeImportExportJson(file))).toEqual(file)
  })

  test('rejects unsupported versions, duplicate identities and excessive input', () => {
    expect(() => parseImportExportJson('{"format":"aonida-content","version":2,"documents":[]}')).toThrow('Unsupported')
    expect(() => parseImportExportJson('{"format":"aonida-content","version":1,"documents":[{"model":"m","id":"x"},{"model":"m","id":"x"}]}')).toThrow('Duplicate')
    expect(() => parseImportExportJson('{"format":"aonida-content","version":1,"documents":[]}', { maxBytes: 10 })).toThrow('byte limit')
  })

  test('parses BOM, quotes, delimiters, multiline text and Unicode', () => {
    const rows = parseImportExportCsv('\uFEFFtitle,body\r\nHello,"line 1,\nline 2 ""quoted"" ☃"\r\n')
    expect(rows).toEqual([{ title: 'Hello', body: 'line 1,\nline 2 "quoted" ☃' }])
  })

  test('rejects malformed rows and protects spreadsheet formula cells', () => {
    expect(() => parseImportExportCsv('a,b\n1,2,3')).toThrow('more cells')
    expect(() => parseImportExportCsv('a\n"unterminated')).toThrow('unterminated')
    expect(serializeImportExportCsv(['value'], [{ value: '=1+1' }], { spreadsheetSafe: true })).toBe("value\r\n'=1+1\r\n")
  })

  test('enforces the same CSV record budget with or without a terminal line break', async () => {
    const source = 'title,body\r\nOne,"multiple\nlines"\r\n\r\nTwo,"last"'
    const transfer = createImportExportAPI({} as never, { models: [] } as never)
    for (const ending of ['\r\n', '\n', '\r', '']) {
      const text = source + ending
      expect(parseImportExportCsv(text, { maxRows: 2 })).toEqual([
        { title: 'One', body: 'multiple\nlines' }, { title: 'Two', body: 'last' },
      ])
      expect(() => parseImportExportCsv(text, { maxRows: 1 })).toThrow(/row count/)
      await expect(transfer.inspect({
        filename: 'articles.csv', bytes: new TextEncoder().encode(text), limits: { maxDocuments: 1 },
      })).rejects.toThrow(/row count/)
    }
  })

  test('rejects a missing middle worksheet header even without data rows', async () => {
    const transfer = createImportExportAPI({} as never, { models: [] } as never)
    const bytes = await writeXlsx({ sheets: [{ name: 'Data', rows: [['name', null, 'amount']] }] })
    await expect(transfer.inspect({ bytes, filename: 'sparse.xlsx' })).rejects.toThrow(/headers/)
  })

  test('inspects XLSX worksheet values without rounding exact numbers', async () => {
    const bytes = await writeXlsx({ sheets: [{ name: 'Data', rows: [
      ['title', 'exact', 'active'],
      ['line one\nline two ☃', '9007199254740993123456789', false],
    ] }] })
    const transfer = createImportExportAPI({} as never, { models: [] } as never)
    const inspected = await transfer.inspect({ bytes, filename: 'sample.xlsx' })
    expect(inspected.format).toBe('xlsx')
    expect(inspected.worksheets).toEqual(['Data'])
    expect(inspected.preview[0]).toEqual({ title: 'line one\nline two ☃', exact: '9007199254740993123456789', active: false })
  })

  test('reads a separately generated OOXML workbook with shared strings, date cells and multiple sheets', async () => {
    const bytes = new Uint8Array(await readFile(new URL('./testing/content-transfer-independent.xlsx', import.meta.url)))
    const transfer = createImportExportAPI({} as never, { models: [] } as never)
    const inspected = await transfer.inspect({ bytes, filename: 'independent.xlsx', worksheet: 'Data' })
    expect(inspected.worksheets).toEqual(['Data', 'Calc'])
    expect(inspected.headers).toEqual(['title', 'exact', 'date', 'empty'])
    expect(inspected.preview[0]).toEqual({ title: 'line 1\nline 2, "quoted" 雪', exact: '9007199254740993123456789', date: '2024-02-29T00:00:00.000Z', empty: '' })
    await expect(transfer.inspect({ bytes, filename: 'independent.xlsx', worksheet: 'Calc' })).rejects.toThrow('Formula cells are unsupported')
  })

  test('XLSX preserves UTC calendar days and rejects numeric cells for exact fields before writes', async () => {
    const fields = ['date', 'bigInteger', 'number'].map(type => ({ name: type, path: type, type, dataType: type, localized: false }))
    const captured: unknown[] = []
    const api = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      create: async ({ data }: { data: unknown }) => { captured.push(data); return { id: 'doc_' + '0'.repeat(26) } },
    }) }
    const transfer = createImportExportAPI(api as never, { models: [{ id: 'entry', fields, localization: 'none', lifecycle: compileLifecycle() }] } as never)
    const input = { filename: 'data.xlsx', model: 'entry', mode: 'create' as const, authorization: { assertModel() {}, assertDocument() {}, assertFields() {} } }
    const sheet = async (field: string) => writeXlsx({ sheets: [{ name: 'Data', rows: [[field], [42]] }] })
    await expect(transfer.importFile({ ...input, bytes: await sheet('bigInteger') })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(captured).toEqual([])
    await transfer.importFile({ ...input, bytes: await sheet('number') })
    const bytes = new Uint8Array(await readFile(new URL('./testing/content-transfer-independent.xlsx', import.meta.url)))
    await transfer.importFile({ ...input, bytes, worksheet: 'Data', mapping: [{ column: 'date', field: 'date' }] })
    expect(captured).toEqual([{ number: 42 }, { date: '2024-02-29' }])
  })

  test('rejects malformed CSV quoting and accepts semicolon tables', () => {
    expect(() => parseImportExportCsv('a,b\n"quoted"tail,1')).toThrow('after a closing quote')
    expect(parseImportExportCsv('name;value\n"a;b";0')).toEqual([{ name: 'a;b', value: '0' }])
  })

  test('maps CSV exact numbers, false, zero and explicit empty-cell behavior without coercion', async () => {
    const id = `doc_${'0'.repeat(26)}`
    const captured: Record<string, unknown>[] = []
    const api = {
      findById: async () => null,
      transaction: async (run: (tx: { create: (input: { data: Record<string, unknown> }) => Promise<{ id: string }> }) => Promise<unknown>) => run({ create: async input => { captured.push(input.data); return { id } } }),
    }
    const fields = [
      { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false },
      { name: 'exact', path: 'exact', type: 'bigInteger', dataType: 'bigInteger', localized: false },
      { name: 'zero', path: 'zero', type: 'number', dataType: 'number', localized: false },
      { name: 'enabled', path: 'enabled', type: 'checkbox', dataType: 'boolean', localized: false },
      { name: 'note', path: 'note', type: 'text', dataType: 'string', localized: false },
    ]
    const model = { lifecycle: compileLifecycle(), id: 'article', singleton: false, localization: 'none', fields }
    const transfer = createImportExportAPI(api as never, { models: [model] } as never)
    const bytes = new TextEncoder().encode(`id,title,exact,zero,enabled,note\n${id},"line 1\n雪",'9007199254740993123456789,0,false,\n`)
    const mapping = ['title', 'exact', 'zero', 'enabled', 'note'].map(field => ({ column: field, field }))
    const common = { bytes, filename: 'source.csv', model: 'article', mode: 'create' as const, idColumn: 'id', mapping, authorization: { assertModel() {}, assertDocument() {}, assertFields() {} } }
    await transfer.importFile({ ...common, emptyCell: 'omit' })
    await transfer.importFile({ ...common, emptyCell: 'empty-string' })
    expect(captured).toEqual([
      { title: 'line 1\n雪', exact: '9007199254740993123456789', zero: 0, enabled: false },
      { title: 'line 1\n雪', exact: '9007199254740993123456789', zero: 0, enabled: false, note: '' },
    ])
  })

  test('canonical export groups localized representations by logical document and omits generated fields', () => {
    const model = { lifecycle: compileLifecycle(), id: 'article', localization: 'document', fields: [
      { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false },
      { name: 'computedTitle', path: 'computedTitle', type: 'computed', dataType: 'string', localized: false },
    ] } as never
    const documents = [
      { id: 'doc_123', locale: 'en', title: 'Hello', computedTitle: 'Hello!' },
      { id: 'doc_123', locale: 'fr', title: 'Bonjour', computedTitle: 'Bonjour!' },
    ] as never
    const exported = exportContent(model, documents)
    expect(exported.documents).toEqual([{ model: 'article', id: 'doc_123', state: 'draft', locales: { en: { title: 'Hello' }, fr: { title: 'Bonjour' } } }])
  })

  test('field-localized export keeps shared values separate from each locale', () => {
    const model = { lifecycle: compileLifecycle(), id: 'article', localization: 'field', fields: [
      { name: 'siteName', path: 'siteName', type: 'text', dataType: 'string', localized: false },
      { name: 'headline', path: 'headline', type: 'text', dataType: 'string', localized: true },
    ] } as never
    const id = `doc_${'0'.repeat(26)}`
    const exported = exportContent(model, [
      { id, locale: 'en', siteName: 'Aonida', headline: 'Hello' },
      { id, locale: 'fr', siteName: 'Aonida', headline: 'Bonjour' },
    ] as never)
    expect(exported.documents).toEqual([{ model: 'article', id, state: 'draft', shared: { siteName: 'Aonida' }, locales: { en: { headline: 'Hello' }, fr: { headline: 'Bonjour' } } }])
  })

  test('imports persisted array and block identities as structural metadata', async () => {
    const itemId = `itm_${'1'.repeat(26)}`, blockId = `blk_${'2'.repeat(26)}`, documentId = `doc_${'3'.repeat(26)}`
    const model = { lifecycle: compileLifecycle(), id: 'article', localization: 'none', fields: [
      { name: 'links', path: 'links', type: 'array', dataType: 'array', fields: [{ name: 'label', path: 'links.label', type: 'text', dataType: 'string' }] },
      { name: 'layout', path: 'layout', type: 'blocks', dataType: 'blocks', blocks: [{ id: 'copy', fields: [{ name: 'label', path: 'layout.label', type: 'text', dataType: 'string' }] }] },
    ] }
    const file = { format: 'aonida-content', version: 1, documents: [{ model: 'article', id: documentId, data: {
      links: [{ id: itemId, label: 'Editorial source' }], layout: [{ id: blockId, type: 'copy', label: 'A stable block' }],
    } }] } as const
    let created: Readonly<Record<string, unknown>> | undefined
    const api = {
      findById: async () => null,
      transaction: async (run: (tx: { create(input: { data: Readonly<Record<string, unknown>> }): Promise<{ id: string }> }) => Promise<unknown>) => run({
        create: async input => { created = input.data; return { id: documentId } },
      }),
    }
    const result = await executeImport(api as never, { models: [model] } as never, file, {
      mode: 'create', authorization: { assertModel() {}, assertDocument() {}, assertFields() {} },
    })
    expect(result.created).toBe(1)
    expect(result.failed).toBe(0)
    expect(created?.links).toEqual([{ id: itemId, label: 'Editorial source' }])
    expect(created?.layout).toEqual([{ id: blockId, type: 'copy', label: 'A stable block' }])
  })

  test('selected export batches IDs and preserves requested order without including unrelated documents', async () => {
    const first = `doc_${'1'.repeat(26)}`, second = `doc_${'2'.repeat(26)}`, other = `doc_${'3'.repeat(26)}`
    let queries = 0
    const api = { find: async (input: { where?: { id?: { in?: readonly string[] } } }) => {
      queries++
      const requested = new Set(input.where?.id?.in ?? [])
      return { docs: [first, second, other].filter(id => requested.has(id)).map(id => ({ id, title: id })), totalDocs: requested.size, page: 1, limit: 100, totalPages: 1 }
    } }
    const model = { lifecycle: compileLifecycle(), id: 'article', singleton: false, localization: 'none', fields: [{ name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false }] }
    const authorization = { assertModel() {}, assertDocument() {}, assertFields() {} }
    const transfer = createImportExportAPI(api as never, { models: [model] } as never)
    const response = await transfer.exportFile({ model: 'article', format: 'json', ids: [second, first], fields: ['title'], authorization })
    const file = parseImportExportJson(new TextDecoder().decode(response.bytes))
    expect(queries).toBe(1)
    expect(file.documents.map(document => document.id)).toEqual([second, first])
    expect(file.documents.some(document => document.id === other)).toBe(false)
  })

  test('updates an existing localized document when the target locale is not yet present', async () => {
    const calls: string[] = []
    const document = { id: 'doc_123', version: 3, title: 'Hello' }
    const transaction = {
      findById: async ({ locale }: { locale?: string }) => locale === 'fr' ? null : document,
      createLocale: async () => { calls.push('createLocale'); return { ...document, version: 4 } },
    }
    const api = {
      findById: async ({ locale }: { locale?: string }) => locale === 'en' ? document : null,
      getTranslations: async () => ({ id: 'doc_123', translations: [{ locale: 'en', localeId: 'locale_en' }] }),
      transaction: async (run: (tx: typeof transaction) => Promise<unknown>) => run(transaction),
    }
    const model = { lifecycle: compileLifecycle(), id: 'article', localization: 'document', fields: [{ name: 'title', path: 'title', type: 'text', dataType: 'string' }] }
    const file = { format: 'aonida-content', version: 1, documents: [{ model: 'article', id: 'doc_123', locales: { fr: { title: 'Bonjour' } } }] } as const
    const authorization = { assertModel() {}, assertDocument() {}, assertFields() {} }
    const result = await executeImport(api as never, { models: [model] } as never, file, { mode: 'update', authorization })
    expect(result.updated).toBe(1)
    expect(result.failed).toBe(0)
    expect(calls).toEqual(['createLocale'])
  })

  test('stops after an unconfirmed post-commit result and never counts it as a failure', async () => {
    let writes = 0
    const tx = { create: async ({ id }: { id: string }) => { writes++; return { id } } }
    const api = {
      findById: async () => null,
      transaction: async (run: (transaction: typeof tx) => Promise<unknown>) => { const result = await run(tx); throw Object.assign(new Error('post-commit hook failed'), { committedResult: result }) },
    }
    const model = { lifecycle: compileLifecycle(), id: 'article', localization: 'none', fields: [{ name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false }] }
    const file = { format: 'aonida-content', version: 1, documents: [
      { model: 'article', id: 'doc_123', data: { title: 'first' } }, { model: 'article', id: 'doc_456', data: { title: 'second' } },
    ] } as const
    const authorization = { assertModel() {}, assertDocument() {}, assertFields() {} }
    const result = await executeImport(api as never, { models: [model] } as never, file, { mode: 'create', authorization })
    expect(writes).toBe(1)
    expect(result.unknown).toBe(1)
    expect(result.failed).toBe(0)
    expect(result.items.map(item => item.outcome)).toEqual(['unknown', 'not-processed'])
  })

  test('round trips independently specified native field values through validation and canonical JSON', () => {
    const itemId = `itm_${'0'.repeat(26)}`, blockId = `blk_${'0'.repeat(26)}`, documentId = `doc_${'0'.repeat(26)}`
    const rawFields = [
      { name: 'text', type: 'text', dataType: 'string' },
      { name: 'zero', type: 'number', dataType: 'number' },
      { name: 'falseValue', type: 'checkbox', dataType: 'boolean' },
      { name: 'big', type: 'bigInteger', dataType: 'bigInteger' },
      { name: 'decimal', type: 'decimal', dataType: 'decimal' },
      { name: 'money', type: 'money', dataType: 'json', scale: 2, currencies: ['EUR'] },
      { name: 'date', type: 'date', dataType: 'date' },
      { name: 'datetime', type: 'datetime', dataType: 'datetime' },
      { name: 'time', type: 'time', dataType: 'string' },
      { name: 'duration', type: 'duration', dataType: 'number' },
      { name: 'numberRange', type: 'numberRange', dataType: 'json' },
      { name: 'decimalRange', type: 'decimalRange', dataType: 'json' },
      { name: 'dateRange', type: 'dateRange', dataType: 'json' },
      { name: 'dateTimeRange', type: 'dateTimeRange', dataType: 'json' },
      { name: 'timeRange', type: 'timeRange', dataType: 'json' },
      { name: 'multiSelect', type: 'multiSelect', dataType: 'json', options: [{ value: 'a', label: 'A' }] },
      { name: 'checkboxGroup', type: 'checkboxGroup', dataType: 'json', options: [{ value: 'a', label: 'A' }] },
      { name: 'primitiveList', type: 'primitiveList', dataType: 'json', itemType: 'boolean' },
      { name: 'tags', type: 'tags', dataType: 'json' },
      { name: 'dictionary', type: 'dictionary', dataType: 'json', valueType: 'string' },
      { name: 'address', type: 'address', dataType: 'json' },
      { name: 'geolocation', type: 'geolocation', dataType: 'json' },
      { name: 'json', type: 'json', dataType: 'json' },
      { name: 'relationship', type: 'relationship', dataType: 'relationship', relationTo: 'article' },
      { name: 'manyRelationship', type: 'relationship', dataType: 'relationship', relationTo: 'article', hasMany: true },
      { name: 'userReference', type: 'userReference', dataType: 'relationship', relationTo: 'user' },
      { name: 'poly', type: 'polymorphicRelationship', dataType: 'json', targets: ['article'] },
      { name: 'asset', type: 'assetUsage', dataType: 'json', relationTo: 'media' },
      { name: 'mediaFraming', type: 'mediaFraming', dataType: 'json' },
      { name: 'group', type: 'group', dataType: 'group', fields: [{ name: 'label', type: 'text', dataType: 'string' }] },
      { name: 'array', type: 'array', dataType: 'array', fields: [{ name: 'label', type: 'text', dataType: 'string' }] },
      { name: 'blocks', type: 'blocks', dataType: 'blocks', blocks: [{ id: 'copy', fields: [{ name: 'label', type: 'text', dataType: 'string' }] }] },
      { name: 'union', type: 'union', dataType: 'json', variants: [{ id: 'text', valueType: 'string' }, { id: 'count', valueType: 'number' }] },
      { name: 'richText', type: 'richText', dataType: 'richText' },
      { name: 'customText', type: 'customText', dataType: 'string' },
      { name: 'generated', type: 'generated', dataType: 'string' },
      { name: 'computed', type: 'computed', dataType: 'string' },
    ] as any[]
    const withScope = (field: any): any => ({ ...field, localized: false,
      ...(field.fields ? { fields: field.fields.map(withScope) } : {}),
      ...(field.blocks ? { blocks: field.blocks.map((block: any) => ({ ...block, fields: block.fields.map(withScope) })) } : {}),
    })
    const fields = rawFields.map(withScope) as never
    const independentlyExpected = {
      text: 'line 1\n雪', zero: 0, falseValue: false, big: '9007199254740993123456789',
      decimal: '12345678901234567890.123456789012345678', money: { amount: '9876543210.12', currency: 'EUR' },
      date: '2024-02-29', datetime: '2024-02-29T10:11:12+02:00', time: '10:11:12', duration: 0, numberRange: { start: 0, end: 1 },
      decimalRange: { start: '-0.000000000000000001', end: '12345678901234567890.1' },
      dateRange: { start: '2024-02-28', end: '2024-02-29' }, dateTimeRange: { start: '2024-02-28T00:00:00Z', end: '2024-02-29T00:00:00Z' }, timeRange: { start: '00:00', end: '23:59:59' },
      multiSelect: ['a'], checkboxGroup: ['a'], primitiveList: [false, true], tags: ['tag'], dictionary: { empty: '', falseText: 'false' },
      address: { line1: '12 Main St', country: 'PL' }, geolocation: { latitude: 0, longitude: 0 },
      json: { nil: null, empty: [], zero: 0, flag: false }, relationship: documentId, manyRelationship: [documentId], userReference: documentId,
      poly: { model: 'article', id: documentId },
      asset: { model: 'media', assetId: documentId, alt: 'cover' },
      mediaFraming: { aspectRatio: null },
      group: { label: '' }, array: [{ id: itemId, label: 'row' }], blocks: [{ id: blockId, type: 'copy', label: 'block' }],
      union: { type: 'text', value: '' },
      richText: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'stable-paragraph-id' }, content: [{ type: 'text', text: 'Hi' }] }] },
      customText: 'custom',
    }
    const normalized = splitAndValidateDocument(fields, independentlyExpected, {
      complete: true, defaults: false, richText: new RichTextFeatureRegistry([]), validateCustomField: () => undefined,
    }).document
    const model = { lifecycle: compileLifecycle(), id: 'article', localization: 'none', fields } as never
    const exported = exportContent(model, [{ id: documentId, ...normalized } as never])
    const actual = parseImportExportJson(serializeImportExportJson(exported))
    expect(actual.documents[0]?.data).toEqual({ ...independentlyExpected,
      money: { amount: '9876543210.12', currency: 'EUR' },
      decimalRange: { start: '-0.000000000000000001', end: '12345678901234567890.100000000000000000' },
    })
    expect(actual.documents[0]?.data).not.toHaveProperty('generated')
  })
})

test('CSV converts dates, offset timestamps and structured cells before persistence', async () => {
  const fields = ['date', 'datetime', 'json', 'richText', 'group', 'array', 'blocks', 'relationship'].map(type => ({ name: type, path: type, type, dataType: type, localized: false }))
  const captured: unknown[] = []
  const api = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
    create: async ({ data }: { data: unknown }) => { captured.push(data); return { id: 'doc_' + '0'.repeat(26) } },
  }) }
  const transfer = createImportExportAPI(api as never, { models: [{ id: 'entry', fields, localization: 'none', lifecycle: compileLifecycle() }] } as never)
  const load = (row: string) => transfer.importFile({
    bytes: new TextEncoder().encode('date,datetime\n' + row), filename: 'data.csv', model: 'entry', mode: 'create',
    authorization: { assertModel() {}, assertDocument() {}, assertFields() {} },
  })
  const offset = '2024-03-01T00:01:02.321+02:00'
  await expect(load('2024-02-30,' + offset)).rejects.toMatchObject({ code: 'INVALID_OPERATION', message: expect.stringContaining('Expected an ISO date value') })
  await expect(load('2024-02-29,2024-03-01T00:01:02')).rejects.toMatchObject({ code: 'INVALID_OPERATION', message: expect.stringContaining('Expected an ISO date-time value with a timezone') })
  expect(captured).toEqual([])
  await load('2024-03-01,' + offset)
  await load(offset + ',' + offset)
  expect(captured).toEqual([
    { date: '2024-03-01', datetime: '2024-02-29T22:01:02.321Z' },
    { date: '2024-02-29', datetime: '2024-02-29T22:01:02.321Z' },
  ])

  const values = {
    json: { count: 2 }, richText: { type: 'doc', content: [] }, group: {},
    array: [{ name: 'one' }], blocks: [{ type: 'quote', text: 'Quoted' }], relationship: ['doc_' + '0'.repeat(26)],
  }
  const csv = serializeImportExportCsv(Object.keys(values), [Object.fromEntries(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]))])
  const result = await transfer.importFile({
    bytes: new TextEncoder().encode(csv), filename: 'data.csv', model: 'entry', mode: 'create',
    authorization: { assertModel() {}, assertDocument() {}, assertFields() {} },
  })
  expect(captured[2], JSON.stringify(result)).toEqual(values)
})

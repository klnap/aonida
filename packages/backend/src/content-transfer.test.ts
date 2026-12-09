import { describe, expect, test } from 'bun:test'
import { executeContentImport, exportContentTransfer, parseContentTransferJson, parseTransferCsv, serializeContentTransferJson, serializeTransferCsv } from './content-transfer.js'
import { createContentTransferAPI } from './content-transfer.js'
import { writeXlsx } from 'openjsxl'

describe('content transfer formats', () => {
  test('preserves canonical JSON null, empty, zero, false and exact numeric strings', () => {
    const file = parseContentTransferJson('{"format":"aonida-content","version":1,"documents":[{"model":"article","id":"doc_123","data":{"nil":null,"empty":"","list":[],"zero":0,"false":false,"large":"900719925474099312345"}}]}')
    expect(parseContentTransferJson(serializeContentTransferJson(file))).toEqual(file)
  })

  test('rejects unsupported versions, duplicate identities and excessive input', () => {
    expect(() => parseContentTransferJson('{"format":"aonida-content","version":2,"documents":[]}')).toThrow('Unsupported')
    expect(() => parseContentTransferJson('{"format":"aonida-content","version":1,"documents":[{"model":"m","id":"x"},{"model":"m","id":"x"}]}')).toThrow('Duplicate')
    expect(() => parseContentTransferJson('{"format":"aonida-content","version":1,"documents":[]}', { maxBytes: 10 })).toThrow('byte limit')
  })

  test('parses BOM, quotes, delimiters, multiline text and Unicode', () => {
    const rows = parseTransferCsv('\uFEFFtitle,body\r\nHello,"line 1,\nline 2 ""quoted"" ☃"\r\n')
    expect(rows).toEqual([{ title: 'Hello', body: 'line 1,\nline 2 "quoted" ☃' }])
  })

  test('rejects malformed rows and protects spreadsheet formula cells', () => {
    expect(() => parseTransferCsv('a,b\n1,2,3')).toThrow('more cells')
    expect(() => parseTransferCsv('a\n"unterminated')).toThrow('unterminated')
    expect(serializeTransferCsv(['value'], [{ value: '=1+1' }], { spreadsheetSafe: true })).toBe("value\r\n'=1+1\r\n")
  })

  test('inspects XLSX worksheet values without rounding exact numbers', async () => {
    const bytes = await writeXlsx({ sheets: [{ name: 'Data', rows: [
      ['title', 'exact', 'active'],
      ['line one\nline two ☃', '9007199254740993123456789', false],
    ] }] })
    const transfer = createContentTransferAPI({} as never, { models: [] } as never)
    const inspected = await transfer.inspect({ bytes, filename: 'sample.xlsx' })
    expect(inspected.format).toBe('xlsx')
    expect(inspected.worksheets).toEqual(['Data'])
    expect(inspected.preview[0]).toEqual({ title: 'line one\nline two ☃', exact: '9007199254740993123456789', active: false })
  })

  test('rejects malformed CSV quoting and accepts semicolon tables', () => {
    expect(() => parseTransferCsv('a,b\n"quoted"tail,1')).toThrow('after a closing quote')
    expect(parseTransferCsv('name;value\n"a;b";0')).toEqual([{ name: 'a;b', value: '0' }])
  })

  test('canonical export groups localized representations by logical document and omits generated fields', () => {
    const model = { id: 'article', localization: 'document', fields: [
      { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false },
      { name: 'computedTitle', path: 'computedTitle', type: 'computed', dataType: 'string', localized: false },
    ] } as never
    const documents = [
      { id: 'doc_123', locale: 'en', title: 'Hello', computedTitle: 'Hello!' },
      { id: 'doc_123', locale: 'fr', title: 'Bonjour', computedTitle: 'Bonjour!' },
    ] as never
    const exported = exportContentTransfer(model, documents)
    expect(exported.documents).toEqual([{ model: 'article', id: 'doc_123', state: 'draft', shared: {}, locales: { en: { title: 'Hello' }, fr: { title: 'Bonjour' } } }])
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
    const model = { id: 'article', localization: 'document', fields: [{ name: 'title', path: 'title', type: 'text', dataType: 'string' }] }
    const file = { format: 'aonida-content', version: 1, documents: [{ model: 'article', id: 'doc_123', locales: { fr: { title: 'Bonjour' } } }] } as const
    const authorization = { assertModel() {}, assertDocument() {}, assertFields() {} }
    const result = await executeContentImport(api as never, { models: [model] } as never, file, { mode: 'update', authorization })
    expect(result.updated).toBe(1)
    expect(result.failed).toBe(0)
    expect(calls).toEqual(['createLocale'])
  })
})

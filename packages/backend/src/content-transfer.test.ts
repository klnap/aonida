import { describe, expect, test } from 'bun:test'
import { parseContentTransferJson, parseTransferCsv, serializeContentTransferJson, serializeTransferCsv } from './content-transfer.js'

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
})

import { describe, expect, test } from 'vite-plus/test'
import { formatJsonEditorText, parseJsonEditorText } from './json-editor-utils.js'

describe('JSON field editor utilities', () => {
  test('accepts JSON values of every supported top-level shape', () => {
    for (const source of [
      '{"nested":{"items":[1,true,null,"雪"]}}',
      '["\uD83D\uDE80",-1.25,false]',
      JSON.stringify('escaped " quote'),
      '0',
      'null',
    ]) {
      expect(parseJsonEditorText(source).ok).toBe(true)
    }
  })

  test('keeps an empty editor distinct from the JSON null value', () => {
    expect(parseJsonEditorText('').ok).toBe(false)
    expect(parseJsonEditorText('   ').ok).toBe(false)
    expect(parseJsonEditorText('null')).toEqual({ ok: true, value: null })
  })

  test('reports a useful location for incomplete nested JSON', () => {
    const source = '{\n  "label": "雪",\n  "items": ]\n}'
    const parsed = parseJsonEditorText(source)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.diagnostic.line).toBeGreaterThan(0)
    expect(parsed.diagnostic.column).toBeGreaterThan(0)
    expect(parsed.diagnostic.position).toBeLessThanOrEqual(source.length)
  })

  test('formatting and minification preserve parsed semantics', () => {
    const source = '{"text":"a\\n雪","values":[1,{"ok":true}],"empty":null}'
    const formatted = formatJsonEditorText(source, 2)
    const minified = formatJsonEditorText(source, null)
    expect(formatted).toContain('\n  "text"')
    expect(minified).not.toContain('\n')
    expect(JSON.parse(formatted!)).toEqual(JSON.parse(source))
    expect(JSON.parse(minified!)).toEqual(JSON.parse(source))
    expect(formatJsonEditorText('{', 2)).toBeUndefined()
  })
})

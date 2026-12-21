import { expect, test } from 'vite-plus/test'
import { validateValue } from './validation.js'

test('checks tuples after projection, retaining incomplete rows and reporting the duplicate row', () => {
  const field = {
    type: 'array', uniqueBy: [['code'], ['active']],
    fields: [
      { name: 'code', localized: false, type: 'text', dataType: 'string' },
      { name: 'active', localized: false, type: 'checkbox', dataType: 'boolean' },
    ],
  }
  const parse = rows => validateValue(field, rows, 'document.items', { complete: false, defaults: false })
  const row = { code: 'A', active: false }
  expect(parse([{}, {}, row, { ...row, active: true }, { ...row, active: null }])).toHaveLength(5)
  expect(() => parse([row, row])).toThrow(expect.objectContaining({
    validation: expect.objectContaining({ path: 'document.items[1]', reason: 'duplicateItem' }),
  }))
})

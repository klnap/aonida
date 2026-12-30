import { expect, test } from 'vite-plus/test'
import { splitAndValidateDocument } from './validation.js'

const options = { complete: true, defaults: false, requireRowIds: true }

for (const type of ['array', 'blocks']) {
  test(`restore cannot manufacture ${type} identities from row order`, () => {
    const fields = [{ name: 'items', type, localized: false, fields: [], blocks: [{ id: 'hero', fields: [] }] }]
    const input = { items: [type === 'blocks' ? { type: 'hero' } : {}] }
    const validate = (data, settings) => splitAndValidateDocument(fields, data, settings).document
    const saved = validate(input, { complete: true, defaults: false })
    expect(validate(saved, options)).toEqual(saved)
    expect(() => validate(input, options)).toThrow(/items\[0\]\.id/)
    expect(input.items[0]).not.toHaveProperty('id')
  })
}

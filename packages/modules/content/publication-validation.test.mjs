import { RichTextFeatureRegistry } from './rich-text/features.js'

import { createDocumentId } from 'aonida/models/identity'
import { expect, test } from 'vite-plus/test'
import fc from 'fast-check'
import { splitAndValidateDocument } from './validation.js'

function validate(
  value,
  { publication = true, complete = true, required = true, type = 'text' } = {},
) {
  const field = {
    name: 'value',
    path: 'value',
    localized: true,
    type,
    required,
    dataType: type === 'text' ? 'string' : type === 'polymorphicRelationship' ? 'json' : type,
    hasMany: true,
  }
  return splitAndValidateDocument(
    [field],
    { value },
    { publication, complete, defaults: false, richText: new RichTextFeatureRegistry([]) },
  ).locale.value
}
test('publication checks required text without trimming authored values or changing draft validation', () => {
  const whitespace = fc
    .array(fc.constantFrom(' ', '\t', '\n', '\r', '\u00a0', '\u2003'), { maxLength: 30 })
    .map((chars) => chars.join(''))
  fc.assert(
    fc.property(whitespace, whitespace, (prefix, suffix) => {
      const authored = prefix + 'Ż' + suffix
      expect(validate(authored)).toBe(authored)
      expect(() => validate(prefix)).toThrow(/required/)
      for (const option of [{ required: false }, { publication: false }, { complete: false }])
        expect(validate(prefix, option)).toBe(prefix)
    }),
    { seed: 1532047, numRuns: 60 },
  )
})
test('multiple relationships distinguish missing assignments from valid empty draft lists', () => {
  const type = 'relationship'
  expect(() => validate([], { type })).toThrow(/required relationship/)
  for (const option of [{ required: false }, { publication: false }, { complete: false }])
    expect(validate([], { type, ...option })).toEqual([])
  expect(() => validate('abc', { type })).toThrow(/array of document IDs/)
})

test('publication returns the editable path and required reason for each empty representation', () => {
  for (const [type, value] of [
    ['relationship', []],
    ['text', ''],
    ['richText', { type: 'doc', content: [{ type: 'paragraph' }] }],
  ]) {
    expect(() => validate(value, { type })).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(/required/),
        validation: expect.objectContaining({ path: 'document.value', reason: 'required' }),
      }),
    )
  }
})
test('a populated relationship and an empty optional rich text document survive validation', () => {
  const ids = [createDocumentId()]
  expect(validate(ids, { type: 'relationship' })).toEqual(ids)
  const value = { type: 'doc', content: [{ type: 'paragraph' }] }
  for (const option of [{ required: false }, { complete: false }])
    expect(validate(value, { type: 'richText', ...option })).toMatchObject({ type: 'doc' })
})

test('required polymorphic relationships also need a target at publication', () => {
  const type = 'polymorphicRelationship'
  expect(validate([], { type, complete: false })).toEqual([])
  expect(() => validate([], { type })).toThrow(/required relationship/)
})
test('an empty JSON list and false are data rather than missing relationship targets', () => {
  expect(validate([], { type: 'json' })).toEqual([])
  expect(validate('', { type: 'json' })).toBe('')
  expect(validate(false, { type: 'boolean' })).toBe(false)
})

test('wrong text types retain the structured field error during publication', () => {
  expect(() => validate(42)).toThrow(
    expect.objectContaining({
      validation: expect.objectContaining({ path: 'document.value', reason: 'expectedText' }),
    }),
  )
})
